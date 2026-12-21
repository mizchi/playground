//! Intel AMX (TMUL, INT8) through inline assembly.
//!
//! The `core::arch` AMX intrinsics are still unstable (`x86_amx_intrinsics`),
//! but stable `asm!` accepts the instructions, so the micro-kernel is one asm
//! block that keeps all 8 tile registers to itself.
//!
//! Tile layouts used everywhere in this crate (all tiles 16 rows x 64 bytes):
//! - A tile: 16 rows x 64 k, row-major (`r*64 + kk`).
//! - B tile ("VNNI"): 16 groups of 4 k x 16 columns: (k, j) at `(k/4)*64 + j*4 + k%4`.
//! - Packed panels interleave the two tiles of a 32-row (32-column) pair per
//!   k-step: `[pair][kt][half][1024 bytes]`, so one k-step is 2 KiB contiguous.

use std::arch::asm;
use std::sync::OnceLock;

pub const TILE_BYTES: usize = 1024;

/// Zero-initialized, 64-byte aligned buffer. Tile loads/stores that are not
/// 64-byte aligned split every 64-byte row over two cache lines and were
/// measured ~6.7x slower here (4 x TILELOADD from L1: 64 ns vs 9.6 ns).
const HUGE: usize = 2 << 20;
const MADV_HUGEPAGE: i32 = 14;

unsafe extern "C" {
    fn madvise(addr: *mut std::ffi::c_void, len: usize, advice: i32) -> i32;
}

/// Element types for which all-zero bytes are a valid value.
///
/// # Safety
/// Implement only for types whose all-zero bit pattern is a valid value.
pub unsafe trait Zeroable: Copy {}
macro_rules! zeroable {
    ($($t:ty),*) => { $(unsafe impl Zeroable for $t {})* };
}
zeroable!(i8, u8, i16, u16, i32, u32, i64, u64, f32, f64);

pub struct Aligned<T: Zeroable> {
    ptr: *mut T,
    len: usize,
}

unsafe impl<T: Zeroable + Send> Send for Aligned<T> {}
unsafe impl<T: Zeroable + Sync> Sync for Aligned<T> {}

impl<T: Zeroable> Aligned<T> {
    fn layout(len: usize) -> std::alloc::Layout {
        let bytes = len.checked_mul(size_of::<T>()).expect("buffer size overflows").max(64);
        let align = if bytes >= HUGE { HUGE } else { 64 }.max(align_of::<T>());
        let size = bytes.checked_next_multiple_of(align).expect("buffer size overflows");
        std::alloc::Layout::from_size_align(size, align).expect("buffer size overflows")
    }
    /// `T: Zeroable` makes the all-zero contents valid.
    /// Buffers of 2 MiB or more are 2 MiB aligned and marked MADV_HUGEPAGE before
    /// they are first touched (the packed residues of all moduli reach hundreds of MiB).
    pub fn zeroed(len: usize) -> Self {
        let layout = Self::layout(len);
        let ptr = unsafe { std::alloc::alloc(layout) };
        assert!(!ptr.is_null(), "allocation failed");
        if layout.align() == HUGE {
            unsafe { madvise(ptr as *mut _, layout.size(), MADV_HUGEPAGE) };
        }
        unsafe { ptr.write_bytes(0, layout.size()) };
        Self { ptr: ptr as *mut T, len }
    }
    /// Grows (re-zeroing) if `len` exceeds the current length.
    pub fn ensure(&mut self, len: usize) {
        if len > self.len {
            *self = Self::zeroed(len);
        }
    }
}

impl<T: Zeroable> Drop for Aligned<T> {
    fn drop(&mut self) {
        unsafe { std::alloc::dealloc(self.ptr as *mut u8, Self::layout(self.len)) };
    }
}

impl<T: Zeroable> std::ops::Deref for Aligned<T> {
    type Target = [T];
    fn deref(&self) -> &[T] {
        unsafe { std::slice::from_raw_parts(self.ptr, self.len) }
    }
}

impl<T: Zeroable> std::ops::DerefMut for Aligned<T> {
    fn deref_mut(&mut self) -> &mut [T] {
        unsafe { std::slice::from_raw_parts_mut(self.ptr, self.len) }
    }
}

impl<T: Zeroable> Default for Aligned<T> {
    fn default() -> Self {
        Self::zeroed(0)
    }
}

/// True if the CPU has AMX-TILE + AMX-INT8 and Linux granted this process the
/// tile-data state (`arch_prctl(ARCH_REQ_XCOMP_PERM, XFEATURE_XTILEDATA)`).
pub fn available() -> bool {
    static OK: OnceLock<bool> = OnceLock::new();
    *OK.get_or_init(|| {
        let leaf7 = std::arch::x86_64::__cpuid_count(7, 0);
        let (tile, int8) = (leaf7.edx & (1 << 24) != 0, leaf7.edx & (1 << 25) != 0);
        if !(tile && int8) {
            return false;
        }
        const ARCH_REQ_XCOMP_PERM: i64 = 0x1023;
        const XFEATURE_XTILEDATA: i64 = 18;
        let ret: i64;
        unsafe {
            asm!("syscall", inlateout("rax") 158i64 => ret, in("rdi") ARCH_REQ_XCOMP_PERM, in("rsi") XFEATURE_XTILEDATA,
                 lateout("rcx") _, lateout("r11") _, options(nostack));
        }
        ret == 0
    })
}

#[repr(C, align(64))]
struct TileCfg([u8; 64]);

/// Palette 1, tmm0..tmm7 all 16 rows x 64 bytes.
static CFG: TileCfg = {
    let mut c = [0u8; 64];
    c[0] = 1;
    let mut t = 0;
    while t < 8 {
        c[16 + 2 * t] = 64;
        c[48 + t] = 16;
        t += 1;
    }
    TileCfg(c)
};

/// Loads the tile configuration on the current thread. Call before `kernel`.
pub fn configure() {
    assert!(available(), "AMX not available");
    unsafe { asm!("ldtilecfg [{}]", in(reg) CFG.0.as_ptr(), options(nostack, readonly)) };
}

/// Releases the tile state of the current thread (smaller context switches).
pub fn release() {
    unsafe { asm!("tilerelease", options(nostack, nomem)) };
}

/// 32x32 int32 micro-kernel: C (+)= A_pair * B_pair over `kt` k-steps of 64.
///
/// `a`, `b`: packed pair panels (2 KiB per k-step). `c`: int32 tile with row
/// stride `ldc_bytes`. With `accumulate`, C is loaded first, else zeroed.
///
/// # Safety
/// `configure()` must have been called on this thread; pointers must cover
/// `kt * 2048` bytes (a, b) and 32 rows of 128 bytes at stride `ldc_bytes` (c).
#[inline]
pub unsafe fn kernel(a: *const i8, b: *const i8, kt: usize, c: *mut i32, ldc_bytes: usize, accumulate: bool) {
    debug_assert!(kt > 0);
    unsafe {
        let c1 = c.add(16);
        let c2 = c.byte_add(16 * ldc_bytes);
        let c3 = c2.add(16);
        if accumulate {
            asm!(
                "tileloadd tmm0, [{c0} + {cs}*1]",
                "tileloadd tmm1, [{c1} + {cs}*1]",
                "tileloadd tmm2, [{c2} + {cs}*1]",
                "tileloadd tmm3, [{c3} + {cs}*1]",
                c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
                options(nostack, readonly),
            );
        } else {
            asm!("tilezero tmm0", "tilezero tmm1", "tilezero tmm2", "tilezero tmm3", options(nostack, nomem));
        }
        asm!(
            "2:",
            "tileloadd tmm4, [{a} + {s}*1]",
            "tileloadd tmm6, [{b} + {s}*1]",
            "tdpbssd tmm0, tmm4, tmm6",
            "tileloadd tmm7, [{b} + {s}*1 + 1024]",
            "tdpbssd tmm1, tmm4, tmm7",
            "tileloadd tmm5, [{a} + {s}*1 + 1024]",
            "tdpbssd tmm2, tmm5, tmm6",
            "tdpbssd tmm3, tmm5, tmm7",
            "add {a}, 2048",
            "add {b}, 2048",
            "dec {n}",
            "jnz 2b",
            "tilestored [{c0} + {cs}*1], tmm0",
            "tilestored [{c1} + {cs}*1], tmm1",
            "tilestored [{c2} + {cs}*1], tmm2",
            "tilestored [{c3} + {cs}*1], tmm3",
            a = inout(reg) a => _, b = inout(reg) b => _, n = inout(reg) kt => _, s = in(reg) 64usize,
            c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
            options(nostack),
        );
    }
}

/// 32x32 fp32 micro-kernel on BF16 (`TDPBF16PS`): C (+)= A_pair * B_pair over
/// `kt` k-steps of 32. A pair: 32 rows x 32 bf16 (row-major); B pair: two
/// 16 x 32 tiles of bf16 pairs (VNNI layout: row k/2, entry 2 j + k % 2).
/// The hardware rounds to nearest even, treats denormal inputs as zero and
/// flushes denormal results.
///
/// `a`, `b`: packed pair panels (2 KiB per k-step). `c`: fp32 tile with row
/// stride `ldc_bytes`. With `accumulate`, C is loaded first, else zeroed.
///
/// # Safety
/// `configure()` must have been called on this thread; pointers must cover
/// `kt * 2048` bytes (a, b) and 32 rows of 128 bytes at stride `ldc_bytes` (c).
#[inline]
pub unsafe fn kernel_bf16(a: *const u16, b: *const u16, kt: usize, c: *mut f32, ldc_bytes: usize, accumulate: bool) {
    debug_assert!(kt > 0);
    unsafe {
        let c1 = c.add(16);
        let c2 = c.byte_add(16 * ldc_bytes);
        let c3 = c2.add(16);
        if accumulate {
            asm!(
                "tileloadd tmm0, [{c0} + {cs}*1]",
                "tileloadd tmm1, [{c1} + {cs}*1]",
                "tileloadd tmm2, [{c2} + {cs}*1]",
                "tileloadd tmm3, [{c3} + {cs}*1]",
                c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
                options(nostack, readonly),
            );
        } else {
            asm!("tilezero tmm0", "tilezero tmm1", "tilezero tmm2", "tilezero tmm3", options(nostack, nomem));
        }
        asm!(
            "2:",
            "tileloadd tmm4, [{a} + {s}*1]",
            "tileloadd tmm6, [{b} + {s}*1]",
            "tdpbf16ps tmm0, tmm4, tmm6",
            "tileloadd tmm7, [{b} + {s}*1 + 1024]",
            "tdpbf16ps tmm1, tmm4, tmm7",
            "tileloadd tmm5, [{a} + {s}*1 + 1024]",
            "tdpbf16ps tmm2, tmm5, tmm6",
            "tdpbf16ps tmm3, tmm5, tmm7",
            "add {a}, 2048",
            "add {b}, 2048",
            "dec {n}",
            "jnz 2b",
            "tilestored [{c0} + {cs}*1], tmm0",
            "tilestored [{c1} + {cs}*1], tmm1",
            "tilestored [{c2} + {cs}*1], tmm2",
            "tilestored [{c3} + {cs}*1], tmm3",
            a = inout(reg) a => _, b = inout(reg) b => _, n = inout(reg) kt => _, s = in(reg) 64usize,
            c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
            options(nostack),
        );
    }
}

/// `kernel` with 4 `prefetcht1` (into L2) per k-step, one after each TDPBSSD,
/// walking `pf` forward by 256 bytes per k-step (`kt * 256` bytes in all).
/// Spreading the prefetches over the compute keeps the L1 fill buffers from
/// filling up: issued in bursts of 32 or more lines between calls, they stalled
/// the AMX pipeline (`bench mem-lab`).
///
/// # Safety
/// As for `kernel`; `pf` may point anywhere (prefetches never fault).
#[inline]
pub unsafe fn kernel_pf(a: *const i8, b: *const i8, kt: usize, c: *mut i32, ldc_bytes: usize, accumulate: bool, pf: *const i8) {
    debug_assert!(kt > 0);
    unsafe {
        let c1 = c.add(16);
        let c2 = c.byte_add(16 * ldc_bytes);
        let c3 = c2.add(16);
        if accumulate {
            asm!(
                "tileloadd tmm0, [{c0} + {cs}*1]",
                "tileloadd tmm1, [{c1} + {cs}*1]",
                "tileloadd tmm2, [{c2} + {cs}*1]",
                "tileloadd tmm3, [{c3} + {cs}*1]",
                c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
                options(nostack, readonly),
            );
        } else {
            asm!("tilezero tmm0", "tilezero tmm1", "tilezero tmm2", "tilezero tmm3", options(nostack, nomem));
        }
        asm!(
            "2:",
            "tileloadd tmm4, [{a} + {s}*1]",
            "tileloadd tmm6, [{b} + {s}*1]",
            "tdpbssd tmm0, tmm4, tmm6",
            "prefetcht1 [{p}]",
            "tileloadd tmm7, [{b} + {s}*1 + 1024]",
            "tdpbssd tmm1, tmm4, tmm7",
            "prefetcht1 [{p} + 64]",
            "tileloadd tmm5, [{a} + {s}*1 + 1024]",
            "tdpbssd tmm2, tmm5, tmm6",
            "prefetcht1 [{p} + 128]",
            "tdpbssd tmm3, tmm5, tmm7",
            "prefetcht1 [{p} + 192]",
            "add {a}, 2048",
            "add {b}, 2048",
            "add {p}, 256",
            "dec {n}",
            "jnz 2b",
            "tilestored [{c0} + {cs}*1], tmm0",
            "tilestored [{c1} + {cs}*1], tmm1",
            "tilestored [{c2} + {cs}*1], tmm2",
            "tilestored [{c3} + {cs}*1], tmm3",
            a = inout(reg) a => _, b = inout(reg) b => _, p = inout(reg) pf => _, n = inout(reg) kt => _, s = in(reg) 64usize,
            c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
            options(nostack),
        );
    }
}

/// `kernel_pf` in three parts, so that other work can run between k-steps while
/// the accumulators stay in tmm0..tmm3 (nothing else in this crate touches the
/// tiles between the calls). `tiles_begin` loads (or zeroes) C, `tiles_steps`
/// runs `kt` k-steps with the same prefetches as `kernel_pf`, `tiles_end` stores C.
///
/// # Safety
/// As for `kernel_pf`; the three must be called in order on one thread, with no
/// other tile code in between.
#[inline]
pub unsafe fn tiles_begin(c: *const i32, ldc_bytes: usize, accumulate: bool) {
    unsafe {
        if accumulate {
            let c1 = c.add(16);
            let c2 = c.byte_add(16 * ldc_bytes);
            let c3 = c2.add(16);
            asm!(
                "tileloadd tmm0, [{c0} + {cs}*1]",
                "tileloadd tmm1, [{c1} + {cs}*1]",
                "tileloadd tmm2, [{c2} + {cs}*1]",
                "tileloadd tmm3, [{c3} + {cs}*1]",
                c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
                options(nostack, readonly),
            );
        } else {
            asm!("tilezero tmm0", "tilezero tmm1", "tilezero tmm2", "tilezero tmm3", options(nostack, nomem));
        }
    }
}

/// See `tiles_begin`.
///
/// # Safety
/// As for `tiles_begin`.
#[inline]
pub unsafe fn tiles_steps(a: *const i8, b: *const i8, kt: usize, pf: *const i8) {
    debug_assert!(kt > 0);
    unsafe {
        asm!(
            "2:",
            "tileloadd tmm4, [{a} + {s}*1]",
            "tileloadd tmm6, [{b} + {s}*1]",
            "tdpbssd tmm0, tmm4, tmm6",
            "prefetcht1 [{p}]",
            "tileloadd tmm7, [{b} + {s}*1 + 1024]",
            "tdpbssd tmm1, tmm4, tmm7",
            "prefetcht1 [{p} + 64]",
            "tileloadd tmm5, [{a} + {s}*1 + 1024]",
            "tdpbssd tmm2, tmm5, tmm6",
            "prefetcht1 [{p} + 128]",
            "tdpbssd tmm3, tmm5, tmm7",
            "prefetcht1 [{p} + 192]",
            "add {a}, 2048",
            "add {b}, 2048",
            "add {p}, 256",
            "dec {n}",
            "jnz 2b",
            a = inout(reg) a => _, b = inout(reg) b => _, p = inout(reg) pf => _, n = inout(reg) kt => _, s = in(reg) 64usize,
            options(nostack, readonly),
        );
    }
}

/// See `tiles_begin`.
///
/// # Safety
/// As for `tiles_begin`.
#[inline]
pub unsafe fn tiles_end(c: *mut i32, ldc_bytes: usize) {
    unsafe {
        let c1 = c.add(16);
        let c2 = c.byte_add(16 * ldc_bytes);
        let c3 = c2.add(16);
        asm!(
            "tilestored [{c0} + {cs}*1], tmm0",
            "tilestored [{c1} + {cs}*1], tmm1",
            "tilestored [{c2} + {cs}*1], tmm2",
            "tilestored [{c3} + {cs}*1], tmm3",
            c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
            options(nostack),
        );
    }
}

/// `kernel` that prefetches the B pair `D` k-steps ahead into L1 (32 lines per
/// k-step, 8 after each TDPBSSD). Experiment: whether the L2 latency of the
/// streamed B tiles is what costs the L2-resident loop a third of the L1 rate.
///
/// # Safety
/// As for `kernel` (prefetches never fault).
#[inline]
pub unsafe fn kernel_pfb<const D: usize>(a: *const i8, b: *const i8, kt: usize, c: *mut i32, ldc_bytes: usize, accumulate: bool) {
    debug_assert!(kt > 0);
    unsafe {
        let c1 = c.add(16);
        let c2 = c.byte_add(16 * ldc_bytes);
        let c3 = c2.add(16);
        if accumulate {
            asm!(
                "tileloadd tmm0, [{c0} + {cs}*1]",
                "tileloadd tmm1, [{c1} + {cs}*1]",
                "tileloadd tmm2, [{c2} + {cs}*1]",
                "tileloadd tmm3, [{c3} + {cs}*1]",
                c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
                options(nostack, readonly),
            );
        } else {
            asm!("tilezero tmm0", "tilezero tmm1", "tilezero tmm2", "tilezero tmm3", options(nostack, nomem));
        }
        asm!(
            "2:",
            "tileloadd tmm4, [{a} + {s}*1]",
            "tileloadd tmm6, [{b} + {s}*1]",
            "tdpbssd tmm0, tmm4, tmm6",
            "prefetcht0 [{b} + {d} + 0]",
            "prefetcht0 [{b} + {d} + 64]",
            "prefetcht0 [{b} + {d} + 128]",
            "prefetcht0 [{b} + {d} + 192]",
            "prefetcht0 [{b} + {d} + 256]",
            "prefetcht0 [{b} + {d} + 320]",
            "prefetcht0 [{b} + {d} + 384]",
            "prefetcht0 [{b} + {d} + 448]",
            "tileloadd tmm7, [{b} + {s}*1 + 1024]",
            "tdpbssd tmm1, tmm4, tmm7",
            "prefetcht0 [{b} + {d} + 512]",
            "prefetcht0 [{b} + {d} + 576]",
            "prefetcht0 [{b} + {d} + 640]",
            "prefetcht0 [{b} + {d} + 704]",
            "prefetcht0 [{b} + {d} + 768]",
            "prefetcht0 [{b} + {d} + 832]",
            "prefetcht0 [{b} + {d} + 896]",
            "prefetcht0 [{b} + {d} + 960]",
            "tileloadd tmm5, [{a} + {s}*1 + 1024]",
            "tdpbssd tmm2, tmm5, tmm6",
            "prefetcht0 [{b} + {d} + 1024]",
            "prefetcht0 [{b} + {d} + 1088]",
            "prefetcht0 [{b} + {d} + 1152]",
            "prefetcht0 [{b} + {d} + 1216]",
            "prefetcht0 [{b} + {d} + 1280]",
            "prefetcht0 [{b} + {d} + 1344]",
            "prefetcht0 [{b} + {d} + 1408]",
            "prefetcht0 [{b} + {d} + 1472]",
            "tdpbssd tmm3, tmm5, tmm7",
            "prefetcht0 [{b} + {d} + 1536]",
            "prefetcht0 [{b} + {d} + 1600]",
            "prefetcht0 [{b} + {d} + 1664]",
            "prefetcht0 [{b} + {d} + 1728]",
            "prefetcht0 [{b} + {d} + 1792]",
            "prefetcht0 [{b} + {d} + 1856]",
            "prefetcht0 [{b} + {d} + 1920]",
            "prefetcht0 [{b} + {d} + 1984]",
            "add {a}, 2048",
            "add {b}, 2048",
            "dec {n}",
            "jnz 2b",
            "tilestored [{c0} + {cs}*1], tmm0",
            "tilestored [{c1} + {cs}*1], tmm1",
            "tilestored [{c2} + {cs}*1], tmm2",
            "tilestored [{c3} + {cs}*1], tmm3",
            a = inout(reg) a => _, b = inout(reg) b => _, n = inout(reg) kt => _, s = in(reg) 64usize, d = const D * 2048,
            c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
            options(nostack),
        );
    }
}

/// `kernel` that prefetches both the A and the B pair `D` k-steps ahead into
/// L1 (64 lines per k-step, 16 after each TDPBSSD): for calls over the whole k,
/// with both panels in L2 and the accumulators kept in the tiles.
///
/// # Safety
/// As for `kernel` (prefetches never fault).
#[inline]
pub unsafe fn kernel_pfab<const D: usize>(a: *const i8, b: *const i8, kt: usize, c: *mut i32, ldc_bytes: usize, accumulate: bool) {
    debug_assert!(kt > 0);
    unsafe {
        let c1 = c.add(16);
        let c2 = c.byte_add(16 * ldc_bytes);
        let c3 = c2.add(16);
        if accumulate {
            asm!(
                "tileloadd tmm0, [{c0} + {cs}*1]",
                "tileloadd tmm1, [{c1} + {cs}*1]",
                "tileloadd tmm2, [{c2} + {cs}*1]",
                "tileloadd tmm3, [{c3} + {cs}*1]",
                c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
                options(nostack, readonly),
            );
        } else {
            asm!("tilezero tmm0", "tilezero tmm1", "tilezero tmm2", "tilezero tmm3", options(nostack, nomem));
        }
        asm!(
            "2:",
            "tileloadd tmm4, [{a} + {s}*1]",
            "tileloadd tmm6, [{b} + {s}*1]",
            "tdpbssd tmm0, tmm4, tmm6",
            "prefetcht0 [{a} + {d} + 0]",
            "prefetcht0 [{b} + {d} + 0]",
            "prefetcht0 [{a} + {d} + 64]",
            "prefetcht0 [{b} + {d} + 64]",
            "prefetcht0 [{a} + {d} + 128]",
            "prefetcht0 [{b} + {d} + 128]",
            "prefetcht0 [{a} + {d} + 192]",
            "prefetcht0 [{b} + {d} + 192]",
            "prefetcht0 [{a} + {d} + 256]",
            "prefetcht0 [{b} + {d} + 256]",
            "prefetcht0 [{a} + {d} + 320]",
            "prefetcht0 [{b} + {d} + 320]",
            "prefetcht0 [{a} + {d} + 384]",
            "prefetcht0 [{b} + {d} + 384]",
            "prefetcht0 [{a} + {d} + 448]",
            "prefetcht0 [{b} + {d} + 448]",
            "tileloadd tmm7, [{b} + {s}*1 + 1024]",
            "tdpbssd tmm1, tmm4, tmm7",
            "prefetcht0 [{a} + {d} + 512]",
            "prefetcht0 [{b} + {d} + 512]",
            "prefetcht0 [{a} + {d} + 576]",
            "prefetcht0 [{b} + {d} + 576]",
            "prefetcht0 [{a} + {d} + 640]",
            "prefetcht0 [{b} + {d} + 640]",
            "prefetcht0 [{a} + {d} + 704]",
            "prefetcht0 [{b} + {d} + 704]",
            "prefetcht0 [{a} + {d} + 768]",
            "prefetcht0 [{b} + {d} + 768]",
            "prefetcht0 [{a} + {d} + 832]",
            "prefetcht0 [{b} + {d} + 832]",
            "prefetcht0 [{a} + {d} + 896]",
            "prefetcht0 [{b} + {d} + 896]",
            "prefetcht0 [{a} + {d} + 960]",
            "prefetcht0 [{b} + {d} + 960]",
            "tileloadd tmm5, [{a} + {s}*1 + 1024]",
            "tdpbssd tmm2, tmm5, tmm6",
            "prefetcht0 [{a} + {d} + 1024]",
            "prefetcht0 [{b} + {d} + 1024]",
            "prefetcht0 [{a} + {d} + 1088]",
            "prefetcht0 [{b} + {d} + 1088]",
            "prefetcht0 [{a} + {d} + 1152]",
            "prefetcht0 [{b} + {d} + 1152]",
            "prefetcht0 [{a} + {d} + 1216]",
            "prefetcht0 [{b} + {d} + 1216]",
            "prefetcht0 [{a} + {d} + 1280]",
            "prefetcht0 [{b} + {d} + 1280]",
            "prefetcht0 [{a} + {d} + 1344]",
            "prefetcht0 [{b} + {d} + 1344]",
            "prefetcht0 [{a} + {d} + 1408]",
            "prefetcht0 [{b} + {d} + 1408]",
            "prefetcht0 [{a} + {d} + 1472]",
            "prefetcht0 [{b} + {d} + 1472]",
            "tdpbssd tmm3, tmm5, tmm7",
            "prefetcht0 [{a} + {d} + 1536]",
            "prefetcht0 [{b} + {d} + 1536]",
            "prefetcht0 [{a} + {d} + 1600]",
            "prefetcht0 [{b} + {d} + 1600]",
            "prefetcht0 [{a} + {d} + 1664]",
            "prefetcht0 [{b} + {d} + 1664]",
            "prefetcht0 [{a} + {d} + 1728]",
            "prefetcht0 [{b} + {d} + 1728]",
            "prefetcht0 [{a} + {d} + 1792]",
            "prefetcht0 [{b} + {d} + 1792]",
            "prefetcht0 [{a} + {d} + 1856]",
            "prefetcht0 [{b} + {d} + 1856]",
            "prefetcht0 [{a} + {d} + 1920]",
            "prefetcht0 [{b} + {d} + 1920]",
            "prefetcht0 [{a} + {d} + 1984]",
            "prefetcht0 [{b} + {d} + 1984]",
            "add {a}, 2048",
            "add {b}, 2048",
            "dec {n}",
            "jnz 2b",
            "tilestored [{c0} + {cs}*1], tmm0",
            "tilestored [{c1} + {cs}*1], tmm1",
            "tilestored [{c2} + {cs}*1], tmm2",
            "tilestored [{c3} + {cs}*1], tmm3",
            a = inout(reg) a => _, b = inout(reg) b => _, n = inout(reg) kt => _, s = in(reg) 64usize, d = const D * 2048,
            c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
            options(nostack),
        );
    }
}

/// Kernel variant (experiment): loads both A tiles first, then B0, so that
/// the second B load overlaps the first two TDPBSSDs, and prefetches the
/// next-but-`PF` k-step of A (from L2) into L1 with 32 `prefetcht0`s.
///
/// # Safety
/// As for `kernel`; prefetches may touch up to `PF * 2048` bytes past `a`
/// (prefetches never fault).
#[inline]
pub unsafe fn kernel_v2<const PF: usize>(a: *const i8, b: *const i8, kt: usize, c: *mut i32, ldc_bytes: usize, accumulate: bool) {
    debug_assert!(kt > 0);
    unsafe {
        let c1 = c.add(16);
        let c2 = c.byte_add(16 * ldc_bytes);
        let c3 = c2.add(16);
        if accumulate {
            asm!(
                "tileloadd tmm0, [{c0} + {cs}*1]",
                "tileloadd tmm1, [{c1} + {cs}*1]",
                "tileloadd tmm2, [{c2} + {cs}*1]",
                "tileloadd tmm3, [{c3} + {cs}*1]",
                c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
                options(nostack, readonly),
            );
        } else {
            asm!("tilezero tmm0", "tilezero tmm1", "tilezero tmm2", "tilezero tmm3", options(nostack, nomem));
        }
        if PF == 0 {
            asm!(
                "2:",
                "tileloadd tmm4, [{a} + {s}*1]",
                "tileloadd tmm5, [{a} + {s}*1 + 1024]",
                "tileloadd tmm6, [{b} + {s}*1]",
                "tdpbssd tmm0, tmm4, tmm6",
                "tdpbssd tmm2, tmm5, tmm6",
                "tileloadd tmm7, [{b} + {s}*1 + 1024]",
                "tdpbssd tmm1, tmm4, tmm7",
                "tdpbssd tmm3, tmm5, tmm7",
                "add {a}, 2048",
                "add {b}, 2048",
                "dec {n}",
                "jnz 2b",
                a = inout(reg) a => _, b = inout(reg) b => _, n = inout(reg) kt => _, s = in(reg) 64usize,
                options(nostack, readonly),
            );
        } else {
            asm!(
                "2:",
                "tileloadd tmm4, [{a} + {s}*1]",
                "tileloadd tmm5, [{a} + {s}*1 + 1024]",
                "tileloadd tmm6, [{b} + {s}*1]",
                "tdpbssd tmm0, tmm4, tmm6",
                "prefetcht0 [{a} + {pf} + 0]", "prefetcht0 [{a} + {pf} + 64]", "prefetcht0 [{a} + {pf} + 128]", "prefetcht0 [{a} + {pf} + 192]",
                "prefetcht0 [{a} + {pf} + 256]", "prefetcht0 [{a} + {pf} + 320]", "prefetcht0 [{a} + {pf} + 384]", "prefetcht0 [{a} + {pf} + 448]",
                "prefetcht0 [{a} + {pf} + 512]", "prefetcht0 [{a} + {pf} + 576]", "prefetcht0 [{a} + {pf} + 640]", "prefetcht0 [{a} + {pf} + 704]",
                "prefetcht0 [{a} + {pf} + 768]", "prefetcht0 [{a} + {pf} + 832]", "prefetcht0 [{a} + {pf} + 896]", "prefetcht0 [{a} + {pf} + 960]",
                "tdpbssd tmm2, tmm5, tmm6",
                "tileloadd tmm7, [{b} + {s}*1 + 1024]",
                "prefetcht0 [{a} + {pf} + 1024]", "prefetcht0 [{a} + {pf} + 1088]", "prefetcht0 [{a} + {pf} + 1152]", "prefetcht0 [{a} + {pf} + 1216]",
                "prefetcht0 [{a} + {pf} + 1280]", "prefetcht0 [{a} + {pf} + 1344]", "prefetcht0 [{a} + {pf} + 1408]", "prefetcht0 [{a} + {pf} + 1472]",
                "prefetcht0 [{a} + {pf} + 1536]", "prefetcht0 [{a} + {pf} + 1600]", "prefetcht0 [{a} + {pf} + 1664]", "prefetcht0 [{a} + {pf} + 1728]",
                "prefetcht0 [{a} + {pf} + 1792]", "prefetcht0 [{a} + {pf} + 1856]", "prefetcht0 [{a} + {pf} + 1920]", "prefetcht0 [{a} + {pf} + 1984]",
                "tdpbssd tmm1, tmm4, tmm7",
                "tdpbssd tmm3, tmm5, tmm7",
                "add {a}, 2048",
                "add {b}, 2048",
                "dec {n}",
                "jnz 2b",
                a = inout(reg) a => _, b = inout(reg) b => _, n = inout(reg) kt => _, s = in(reg) 64usize, pf = in(reg) PF * 2048,
                options(nostack, readonly),
            );
        }
        asm!(
            "tilestored [{c0} + {cs}*1], tmm0",
            "tilestored [{c1} + {cs}*1], tmm1",
            "tilestored [{c2} + {cs}*1], tmm2",
            "tilestored [{c3} + {cs}*1], tmm3",
            c0 = in(reg) c, c1 = in(reg) c1, c2 = in(reg) c2, c3 = in(reg) c3, cs = in(reg) ldc_bytes,
            options(nostack),
        );
    }
}

/// Packs a row-major int8 A (m x k, row stride lda) into pair panels; pads with 0.
pub fn pack_a(m: usize, k: usize, a: &[i8], lda: usize) -> Aligned<i8> {
    let (mp, kt) = (m.div_ceil(32), k.div_ceil(64));
    let mut out = Aligned::<i8>::zeroed(mp * kt * 2 * TILE_BYTES);
    for i in 0..m {
        for p in 0..k {
            let (rp, half, r) = (i / 32, (i % 32) / 16, i % 16);
            let (t, kk) = (p / 64, p % 64);
            out[((rp * kt + t) * 2 + half) * TILE_BYTES + r * 64 + kk] = a[i * lda + p];
        }
    }
    out
}

/// Packs a column-major int8 B (k x n, column stride ldb) into VNNI pair panels.
pub fn pack_b(k: usize, n: usize, b: &[i8], ldb: usize) -> Aligned<i8> {
    let (np, kt) = (n.div_ceil(32), k.div_ceil(64));
    let mut out = Aligned::<i8>::zeroed(np * kt * 2 * TILE_BYTES);
    for j in 0..n {
        for p in 0..k {
            let (cp, half, jj) = (j / 32, (j % 32) / 16, j % 16);
            let (t, kk) = (p / 64, p % 64);
            out[((cp * kt + t) * 2 + half) * TILE_BYTES + (kk / 4) * 64 + jj * 4 + kk % 4] = b[j * ldb + p];
        }
    }
    out
}

/// Plain int8 GEMM on packed operands: C (row-major i32, m x n) = A * B,
/// with the blocking of the Ozaki main loop: a block of B panels (all of k,
/// or an outer k block, at most 1 MiB) stays in L2 while 32-row strips of A
/// stream past; per strip, k chunks of 8 k-steps keep the A piece in L1 and
/// the next piece is prefetched inside the kernels. Parallel over blocks.
pub fn gemm_packed(m: usize, n: usize, k: usize, ap: &[i8], bp: &[i8], c: &mut [i32], threads: usize) {
    let (mp, np, kt) = (m.div_ceil(32), n.div_ceil(32), k.div_ceil(64));
    assert!(ap.len() >= mp * kt * 2048 && bp.len() >= np * kt * 2048 && c.len() >= m * n);
    if m == 0 || n == 0 {
        return;
    }
    if k == 0 {
        c[..m * n].fill(0);
        return;
    }
    const KCT: usize = 8;
    const B_BYTES: usize = 1 << 20;
    let ncp_blk = (B_BYTES / (kt * 2048)).clamp(8, 16).min(np);
    let ko = if ncp_blk * kt * 2048 <= B_BYTES { kt } else { (B_BYTES / (ncp_blk * 2048) / KCT * KCT).max(KCT) };
    let mut mbp = 64.min(mp);
    while threads > 1 && mp.div_ceil(mbp) * np.div_ceil(ncp_blk) < 2 * threads && mbp > 1 {
        mbp /= 2;
    }
    let (nbi, nbj) = (mp.div_ceil(mbp), np.div_ceil(ncp_blk));
    let next = std::sync::atomic::AtomicUsize::new(0);
    let cptr = c.as_mut_ptr() as usize;
    std::thread::scope(|s| {
        let work = || {
            configure();
            let mut tile = Aligned::<i32>::zeroed(32 * 32);
            loop {
                let blk = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                if blk >= nbi * nbj {
                    break;
                }
                let (bi, bj) = (blk % nbi, blk / nbi);
                let (rp0, cp0) = (bi * mbp, bj * ncp_blk);
                let (nrp, ncp) = (mbp.min(mp - rp0), ncp_blk.min(np - cp0));
                for o0 in (0..kt).step_by(ko) {
                    let oe = (o0 + ko).min(kt);
                    for r in 0..nrp {
                        let rp = rp0 + r;
                        let full_rows = (rp + 1) * 32 <= m;
                        let strip = rp * kt;
                        for k0 in (o0..oe).step_by(KCT) {
                            let kc = KCT.min(oe - k0);
                            let aptr = unsafe { ap.as_ptr().add((strip + k0) * 2048) };
                            let nxt = if k0 + KCT < oe {
                                aptr.wrapping_add(KCT * 2048)
                            } else if r + 1 < nrp {
                                unsafe { ap.as_ptr().add((strip + kt + o0) * 2048) }
                            } else {
                                aptr
                            };
                            for cpl in 0..ncp {
                                let cp = cp0 + cpl;
                                let pf = nxt.wrapping_add((cpl * kc * 256) % (kc * 2048));
                                if full_rows && (cp + 1) * 32 <= n {
                                    let dst = unsafe { (cptr as *mut i32).add(rp * 32 * n + cp * 32) };
                                    unsafe { kernel_pf(aptr, bp.as_ptr().add((cp * kt + k0) * 2048), kc, dst, n * 4, k0 > 0, pf) };
                                }
                            }
                        }
                    }
                }
                // Edge tiles (partial rows or columns): all of k at once in scratch.
                for r in 0..nrp {
                    for cpl in 0..ncp {
                        let (rp, cp) = (rp0 + r, cp0 + cpl);
                        if (rp + 1) * 32 <= m && (cp + 1) * 32 <= n {
                            continue;
                        }
                        unsafe { kernel(ap.as_ptr().add(rp * kt * 2048), bp.as_ptr().add(cp * kt * 2048), kt, tile.as_mut_ptr(), 128, false) };
                        for i in 0..32.min(m - rp * 32) {
                            for j in 0..32.min(n - cp * 32) {
                                unsafe { *(cptr as *mut i32).add((rp * 32 + i) * n + cp * 32 + j) = tile[i * 32 + j] };
                            }
                        }
                    }
                }
            }
            release();
        };
        for _ in 1..threads {
            s.spawn(work);
        }
        work();
    });
}

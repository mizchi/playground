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

pub struct Aligned<T: Copy> {
    ptr: *mut T,
    len: usize,
}

unsafe impl<T: Copy + Send> Send for Aligned<T> {}
unsafe impl<T: Copy + Sync> Sync for Aligned<T> {}

impl<T: Copy> Aligned<T> {
    fn layout(len: usize) -> std::alloc::Layout {
        let bytes = (len * size_of::<T>()).max(64);
        let align = if bytes >= HUGE { HUGE } else { 64 };
        std::alloc::Layout::from_size_align(bytes.next_multiple_of(align), align).unwrap()
    }
    /// All-zero bytes must be a valid `T` (true for the integer / float types used here).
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

impl<T: Copy> Drop for Aligned<T> {
    fn drop(&mut self) {
        unsafe { std::alloc::dealloc(self.ptr as *mut u8, Self::layout(self.len)) };
    }
}

impl<T: Copy> std::ops::Deref for Aligned<T> {
    type Target = [T];
    fn deref(&self) -> &[T] {
        unsafe { std::slice::from_raw_parts(self.ptr, self.len) }
    }
}

impl<T: Copy> std::ops::DerefMut for Aligned<T> {
    fn deref_mut(&mut self) -> &mut [T] {
        unsafe { std::slice::from_raw_parts_mut(self.ptr, self.len) }
    }
}

impl<T: Copy> Default for Aligned<T> {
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

/// Plain int8 GEMM on packed operands: C (row-major i32, m x n) = A * B.
/// Blocked for L2 (A rows) and parallel over row blocks with `threads` threads.
pub fn gemm_packed(m: usize, n: usize, k: usize, ap: &[i8], bp: &[i8], c: &mut [i32], threads: usize) {
    let (mp, np, kt) = (m.div_ceil(32), n.div_ceil(32), k.div_ceil(64));
    assert!(ap.len() >= mp * kt * 2048 && bp.len() >= np * kt * 2048 && c.len() >= m * n);
    const KCT: usize = 16; // k-steps per chunk: B micro-panel 32 KiB (L1), A block 8 pairs = 256 KiB (L2)
    const MBP: usize = 8;
    let next = std::sync::atomic::AtomicUsize::new(0);
    let nblocks = mp.div_ceil(MBP);
    let cptr = c.as_mut_ptr() as usize;
    std::thread::scope(|s| {
        let work = || {
            configure();
            let mut tile = Aligned::<i32>::zeroed(32 * 32 * MBP);
            loop {
                let blk = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                if blk >= nblocks {
                    break;
                }
                let rp0 = blk * MBP;
                let nrp = MBP.min(mp - rp0);
                for cp in 0..np {
                    // Interior tiles accumulate straight into C (row stride n*4 bytes);
                    // edge tiles go through the aligned scratch and are copied.
                    let full_cols = (cp + 1) * 32 <= n;
                    for k0 in (0..kt).step_by(KCT) {
                        let kc = KCT.min(kt - k0);
                        for r in 0..nrp {
                            let full = full_cols && (rp0 + r + 1) * 32 <= m;
                            let (dst, ld) = if full {
                                (unsafe { (cptr as *mut i32).add((rp0 + r) * 32 * n + cp * 32) }, n * 4)
                            } else {
                                (unsafe { tile.as_mut_ptr().add(r * 1024) }, 128)
                            };
                            unsafe { kernel(ap.as_ptr().add(((rp0 + r) * kt + k0) * 2048), bp.as_ptr().add((cp * kt + k0) * 2048), kc, dst, ld, k0 > 0) };
                        }
                    }
                    for r in 0..nrp {
                        if full_cols && (rp0 + r + 1) * 32 <= m {
                            continue;
                        }
                        for i in 0..32 {
                            let gi = (rp0 + r) * 32 + i;
                            if gi >= m {
                                break;
                            }
                            for j in 0..32 {
                                let gj = cp * 32 + j;
                                if gj < n {
                                    unsafe { *(cptr as *mut i32).add(gi * n + gj) = tile[r * 1024 + i * 32 + j] };
                                }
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

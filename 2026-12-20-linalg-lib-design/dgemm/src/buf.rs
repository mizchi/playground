//! 64-byte aligned scratch buffer for packed panels (reused across calls).

use std::alloc::{Layout, alloc, dealloc};

const HUGE: usize = 2 << 20;

#[cfg(target_os = "linux")]
unsafe extern "C" {
    fn madvise(addr: *mut std::ffi::c_void, len: usize, advice: i32) -> i32;
}

/// Large packed buffers are 2 MiB aligned and marked MADV_HUGEPAGE so that a
/// packed B (kc*nc*8 bytes, several MiB) is covered by a handful of TLB entries.
/// Can be disabled with DGEMM_NO_THP=1 to measure the effect.
fn align_for(bytes: usize) -> usize {
    static NO_THP: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    if bytes >= HUGE && !*NO_THP.get_or_init(|| std::env::var_os("DGEMM_NO_THP").is_some()) { HUGE } else { 64 }
}

pub(crate) struct AlignedBuf {
    ptr: *mut f64,
    cap: usize,
}

unsafe impl Send for AlignedBuf {}

impl AlignedBuf {
    pub(crate) const fn new() -> Self {
        Self { ptr: std::ptr::null_mut(), cap: 0 }
    }

    /// Returns a pointer to at least `len` (uninitialized) f64s.
    pub(crate) fn get(&mut self, len: usize) -> *mut f64 {
        if len > self.cap {
            self.free();
            let cap = len.checked_next_multiple_of(512).expect("packed buffer size overflows");
            let bytes = cap.checked_mul(8).expect("packed buffer size overflows");
            let align = align_for(bytes);
            let cap = if align == HUGE { bytes.checked_next_multiple_of(HUGE).expect("packed buffer size overflows") / 8 } else { cap };
            let layout = Layout::array::<f64>(cap).and_then(|l| l.align_to(align)).expect("packed buffer size overflows");
            let p = unsafe { alloc(layout) } as *mut f64;
            assert!(!p.is_null(), "allocation failed");
            #[cfg(target_os = "linux")]
            if align == HUGE {
                const MADV_HUGEPAGE: i32 = 14;
                unsafe { madvise(p as *mut _, cap * 8, MADV_HUGEPAGE) };
            }
            self.ptr = p;
            self.cap = cap;
        }
        self.ptr
    }

    fn free(&mut self) {
        if !self.ptr.is_null() {
            unsafe { dealloc(self.ptr as *mut u8, Layout::from_size_align(self.cap * 8, align_for(self.cap * 8)).unwrap()) };
            self.ptr = std::ptr::null_mut();
            self.cap = 0;
        }
    }
}

impl Drop for AlignedBuf {
    fn drop(&mut self) {
        self.free();
    }
}

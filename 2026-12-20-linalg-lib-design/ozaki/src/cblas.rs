//! CBLAS libraries loaded at run time (OpenBLAS, MKL, BLIS), usable as the native
//! FP64 path of `auto::Auto` (see `auto::NativeGemm`) and in the `libs` benchmark.
//!
//! Each library is opened with RTLD_DEEPBIND, so that its CBLAS wrapper calls its
//! own BLAS and not another loaded library's symbols of the same name (`dgemm_`).
//! Libraries are never closed: the function pointers live as long as the process.

// Symbols from dlsym become function pointers whose types the target fields give.
#![allow(clippy::missing_transmute_annotations)]

use crate::auto::NativeGemm;
use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

const RTLD_NOW: c_int = 2;
const RTLD_DEEPBIND: c_int = 8;
unsafe extern "C" {
    fn dlopen(file: *const c_char, flags: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
    fn dlerror() -> *const c_char;
}

type Dgemm32 = unsafe extern "C" fn(c_int, c_int, c_int, i32, i32, i32, f64, *const f64, i32, *const f64, i32, f64, *mut f64, i32);
type Dgemm64 = unsafe extern "C" fn(c_int, c_int, c_int, i64, i64, i64, f64, *const f64, i64, *const f64, i64, f64, *mut f64, i64);

#[derive(Clone, Copy)]
enum Call {
    Lp64(Dgemm32),
    Ilp64(Dgemm64),
}

#[derive(Clone, Copy)]
enum SetThreads {
    Int(unsafe extern "C" fn(c_int)),
    DimT(unsafe extern "C" fn(i64)),
}

/// A CBLAS `dgemm` from a shared library.
pub struct Cblas {
    pub name: String,
    /// Version and kernel the library reports.
    pub info: String,
    call: Call,
    set_threads: SetThreads,
    /// Thread count last set (0: none), to skip redundant calls.
    threads: AtomicUsize,
}

struct Lib(*mut c_void);
impl Lib {
    fn open(path: &str) -> Result<Lib, String> {
        let p = CString::new(path).map_err(|e| e.to_string())?;
        let h = unsafe { dlopen(p.as_ptr(), RTLD_NOW | RTLD_DEEPBIND) };
        if h.is_null() {
            return Err(format!("dlopen {path}: {}", unsafe { CStr::from_ptr(dlerror()) }.to_string_lossy()));
        }
        Ok(Lib(h))
    }
    fn sym(&self, names: &[&str]) -> Option<*mut c_void> {
        names.iter().find_map(|n| {
            let s = CString::new(*n).unwrap();
            let p = unsafe { dlsym(self.0, s.as_ptr()) };
            (!p.is_null()).then_some(p)
        })
    }
    fn need(&self, names: &[&str]) -> Result<*mut c_void, String> {
        self.sym(names).ok_or_else(|| format!("symbol {names:?} not found"))
    }
    fn string(&self, names: &[&str]) -> String {
        match self.sym(names) {
            Some(f) => {
                let f: unsafe extern "C" fn() -> *const c_char = unsafe { std::mem::transmute(f) };
                unsafe { CStr::from_ptr(f()) }.to_string_lossy().trim().to_string()
            }
            None => "?".into(),
        }
    }
}

impl Cblas {
    /// Loads a library of the given kind: openblas, openblas64 (numpy's
    /// scipy-openblas: ILP64, symbols prefixed scipy_ and suffixed 64_), mkl
    /// (libmkl_rt; the threading layer defaults to GNU OpenMP, see below) or blis.
    pub fn load(kind: &str, path: &str) -> Result<Cblas, String> {
        let c = match kind {
            "openblas" | "openblas64" => {
                let (pre, suf) = if kind == "openblas" { ("", "") } else { ("scipy_", "64_") };
                let s = |base: &str| format!("{pre}{base}{suf}");
                let lib = Lib::open(path)?;
                let f = lib.need(&[&s("cblas_dgemm")])?;
                let call = if kind == "openblas" { Call::Lp64(unsafe { std::mem::transmute(f) }) } else { Call::Ilp64(unsafe { std::mem::transmute(f) }) };
                let st = SetThreads::Int(unsafe { std::mem::transmute(lib.need(&[&s("openblas_set_num_threads")])?) });
                let info = format!("{} ({})", lib.string(&[&s("openblas_get_config")]), lib.string(&[&s("openblas_get_corename")]));
                let name = if kind == "openblas" { "OpenBLAS" } else { "OpenBLAS (numpy)" };
                Cblas { name: name.into(), info, call, set_threads: st, threads: AtomicUsize::new(0) }
            }
            "mkl" => {
                // GNU OpenMP: Intel's libiomp5 is not installed here. libmkl_rt reads the
                // variable when it picks its threading layer, so it is set before dlopen.
                if std::env::var_os("MKL_THREADING_LAYER").is_none() {
                    unsafe { std::env::set_var("MKL_THREADING_LAYER", "GNU") };
                }
                let lib = Lib::open(path)?;
                let call = Call::Lp64(unsafe { std::mem::transmute(lib.need(&["cblas_dgemm"])?) });
                let st = SetThreads::Int(unsafe { std::mem::transmute(lib.need(&["MKL_Set_Num_Threads"])?) });
                let ver: unsafe extern "C" fn(*mut c_char, c_int) = unsafe { std::mem::transmute(lib.need(&["mkl_get_version_string"])?) };
                // MKL pads the buffer with spaces up to the length given, without a NUL:
                // the last byte is kept out of its reach as the terminator.
                let mut buf = [0 as c_char; 256];
                unsafe { ver(buf.as_mut_ptr(), buf.len() as c_int - 1) };
                let v = unsafe { CStr::from_ptr(buf.as_ptr()) }.to_string_lossy().trim().to_string();
                let layer = std::env::var("MKL_THREADING_LAYER").unwrap_or_default();
                Cblas { name: "MKL".into(), info: format!("{v}, threading {layer}"), call, set_threads: st, threads: AtomicUsize::new(0) }
            }
            "blis" => {
                let lib = Lib::open(path)?;
                let call = Call::Lp64(unsafe { std::mem::transmute(lib.need(&["cblas_dgemm"])?) });
                let st = SetThreads::DimT(unsafe { std::mem::transmute(lib.need(&["bli_thread_set_num_threads"])?) });
                let arch = match (lib.sym(&["bli_arch_query_id"]), lib.sym(&["bli_arch_string"])) {
                    (Some(q), Some(s)) => {
                        let q: unsafe extern "C" fn() -> c_int = unsafe { std::mem::transmute(q) };
                        let s: unsafe extern "C" fn(c_int) -> *const c_char = unsafe { std::mem::transmute(s) };
                        unsafe { CStr::from_ptr(s(q())) }.to_string_lossy().to_string()
                    }
                    _ => "?".into(),
                };
                // The version goes into the name: two BLIS builds side by side are common
                // (a distribution's generic one and one configured for the CPU).
                let ver = lib.string(&["bli_info_get_version_str"]);
                let info = format!("{ver} (arch {arch})");
                Cblas { name: format!("BLIS {ver}"), info, call, set_threads: st, threads: AtomicUsize::new(0) }
            }
            _ => return Err(format!("unknown library kind {kind} (openblas, openblas64, mkl, blis)")),
        };
        Ok(c)
    }

    /// Loads every `kind:path` of a comma-separated list (the LIBS variable of `libs`).
    pub fn load_list(spec: &str) -> Result<Vec<Cblas>, String> {
        spec.split(',')
            .filter(|s| !s.is_empty())
            .map(|s| {
                let (k, p) = s.split_once(':').ok_or_else(|| format!("{s}: expected kind:path"))?;
                Cblas::load(k, p)
            })
            .collect()
    }

    pub fn set_threads(&self, n: usize) {
        if self.threads.swap(n, Relaxed) != n {
            unsafe {
                match self.set_threads {
                    SetThreads::Int(f) => f(n as c_int),
                    SetThreads::DimT(f) => f(n as i64),
                }
            }
        }
    }

    /// C = A * B, column-major with leading dimensions.
    #[allow(clippy::too_many_arguments)]
    pub fn dgemm(&self, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize) {
        if m == 0 || n == 0 {
            return;
        }
        assert!(lda >= m && ldb >= k && ldc >= m);
        assert!(k == 0 || (a.len() >= lda * (k - 1) + m && b.len() >= ldb * (n - 1) + k));
        assert!(c.len() >= ldc * (n - 1) + m);
        unsafe { self.dgemm_raw(m, n, k, 1.0, a.as_ptr(), lda, b.as_ptr(), ldb, 0.0, c.as_mut_ptr(), ldc) }
    }

    /// C = alpha * A * B + beta * C on column-major blocks given by pointers (for
    /// blocks of one buffer, as in an LU factorization).
    ///
    /// # Safety
    /// A (m x k, lda), B (k x n, ldb) and C (m x n, ldc) must be valid, and C must
    /// not overlap A or B.
    #[allow(clippy::too_many_arguments)]
    pub unsafe fn dgemm_raw(&self, m: usize, n: usize, k: usize, alpha: f64, a: *const f64, lda: usize, b: *const f64, ldb: usize, beta: f64, c: *mut f64, ldc: usize) {
        if m == 0 || n == 0 {
            return;
        }
        // 102 = CblasColMajor, 111 = CblasNoTrans. CBLAS needs lda >= 1 also for k = 0.
        let (lda, ldb) = (lda.max(1), ldb.max(1));
        unsafe {
            match self.call {
                Call::Lp64(f) => {
                    let i = |x: usize| i32::try_from(x).expect("dimension exceeds i32");
                    f(102, 111, 111, i(m), i(n), i(k), alpha, a, i(lda), b, i(ldb), beta, c, i(ldc))
                }
                Call::Ilp64(f) => {
                    let i = |x: usize| x as i64;
                    f(102, 111, 111, i(m), i(n), i(k), alpha, a, i(lda), b, i(ldb), beta, c, i(ldc))
                }
            }
        }
    }
}

impl NativeGemm for Cblas {
    fn name(&self) -> String {
        self.name.clone()
    }
    fn gemm(&self, threads: usize, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize) {
        self.set_threads(threads);
        self.dgemm(m, n, k, a, lda, b, ldb, c, ldc);
    }
}

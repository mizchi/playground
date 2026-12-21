//! `dgetrf_` / `dgetrs_` of a LAPACK library (OpenBLAS, MKL) as baselines,
//! opened as `ozaki::cblas` opens it (RTLD_DEEPBIND, never closed). Load the
//! `Cblas` of the same path first: for MKL that sets the threading layer, and its
//! `set_threads` sets the threads of these routines too.

#![allow(clippy::missing_transmute_annotations)]

use std::ffi::{CStr, CString, c_char, c_int, c_void};
use crate::lu::span;

const RTLD_NOW: c_int = 2;
const RTLD_DEEPBIND: c_int = 8;
unsafe extern "C" {
    fn dlopen(file: *const c_char, flags: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
    fn dlerror() -> *const c_char;
}

type Getrf = unsafe extern "C" fn(*const i32, *const i32, *mut f64, *const i32, *mut i32, *mut i32);
// The trailing size_t is gfortran's hidden length of the character argument.
type Getrs = unsafe extern "C" fn(*const c_char, *const i32, *const i32, *const f64, *const i32, *const i32, *mut f64, *const i32, *mut i32, usize);

pub struct Lapack {
    pub name: String,
    getrf: Getrf,
    getrs: Getrs,
}

impl Lapack {
    pub fn load(name: &str, path: &str) -> Result<Lapack, String> {
        let p = CString::new(path).map_err(|e| e.to_string())?;
        let h = unsafe { dlopen(p.as_ptr(), RTLD_NOW | RTLD_DEEPBIND) };
        if h.is_null() {
            return Err(format!("dlopen {path}: {}", unsafe { CStr::from_ptr(dlerror()) }.to_string_lossy()));
        }
        let sym = |s: &str| {
            let c = CString::new(s).unwrap();
            let f = unsafe { dlsym(h, c.as_ptr()) };
            if f.is_null() { Err(format!("{path}: no {s}")) } else { Ok(f) }
        };
        Ok(Lapack { name: name.into(), getrf: unsafe { std::mem::transmute(sym("dgetrf_")?) }, getrs: unsafe { std::mem::transmute(sym("dgetrs_")?) } })
    }

    /// LU of the n x n A in place; ipiv 1-based (LAPACK's). Returns LAPACK's info.
    pub fn getrf(&self, n: usize, a: &mut [f64], lda: usize, ipiv: &mut [i32]) -> i32 {
        assert!(lda >= n.max(1) && ipiv.len() >= n && a.len() >= span(n, n, lda));
        let (n, lda) = (i32::try_from(n).unwrap(), i32::try_from(lda).unwrap());
        let mut info = 0;
        unsafe { (self.getrf)(&n, &n, a.as_mut_ptr(), &lda, ipiv.as_mut_ptr(), &mut info) };
        info
    }

    /// Solves A X = B (no transpose) with the factors of `getrf`.
    #[allow(clippy::too_many_arguments)]
    pub fn getrs(&self, n: usize, nrhs: usize, lu: &[f64], lda: usize, ipiv: &[i32], b: &mut [f64], ldb: usize) -> i32 {
        assert!(lda >= n.max(1) && ldb >= n.max(1) && ipiv.len() >= n);
        assert!(n == 0 || nrhs == 0 || (lu.len() >= span(n, n, lda) && b.len() >= span(n, nrhs, ldb)));
        // LAPACK swaps rows with these indices unchecked.
        assert!(ipiv[..n].iter().all(|&p| p >= 1 && p as usize <= n), "ipiv is not from getrf");
        let i = |x: usize| i32::try_from(x).unwrap();
        let (n, nrhs, lda, ldb) = (i(n), i(nrhs), i(lda), i(ldb));
        let mut info = 0;
        unsafe { (self.getrs)(c"N".as_ptr(), &n, &nrhs, lu.as_ptr(), &lda, ipiv.as_ptr(), b.as_mut_ptr(), &ldb, &mut info, 1) };
        info
    }
}

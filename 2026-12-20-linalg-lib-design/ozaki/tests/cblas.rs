//! The run-time CBLAS loader against the dgemm crate, with the system OpenBLAS
//! (skipped when it is not installed).

use ozaki::auto::{DgemmCrate, NativeGemm};
use ozaki::cblas::Cblas;

const OPENBLAS: &str = "/usr/lib/x86_64-linux-gnu/libopenblas.so.0";

#[test]
fn openblas_matches_dgemm_crate() {
    if !std::path::Path::new(OPENBLAS).exists() {
        return;
    }
    let lib = Cblas::load("openblas", OPENBLAS).unwrap();
    assert_eq!(lib.name(), "OpenBLAS");
    let mut x = 1u64;
    let mut next = || {
        x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (x >> 11) as f64 / (1u64 << 53) as f64 - 0.5
    };
    for (m, n, k, lda, ldb, ldc) in [(1, 1, 1, 1, 1, 1), (37, 29, 41, 40, 45, 39), (130, 70, 300, 130, 301, 133), (5, 4, 0, 5, 1, 5)] {
        let a: Vec<f64> = (0..lda * k.max(1)).map(|_| next()).collect();
        let b: Vec<f64> = (0..ldb * n).map(|_| next()).collect();
        let mut c = vec![f64::NAN; ldc * n];
        let mut r = vec![f64::NAN; ldc * n];
        lib.gemm(2, m, n, k, &a, lda, &b, ldb, &mut c, ldc);
        if k == 0 {
            // The dgemm crate needs k >= 1; C = 0 for an empty product.
            r.iter_mut().enumerate().for_each(|(i, v)| if i % ldc < m { *v = 0.0 });
        } else {
            DgemmCrate.gemm(1, m, n, k, &a, lda, &b, ldb, &mut r, ldc);
        }
        for j in 0..n {
            for i in 0..m {
                let (x, y) = (c[i + j * ldc], r[i + j * ldc]);
                assert!((x - y).abs() <= 1e-13 * (k as f64 + 1.0), "{m}x{n}x{k} ({i},{j}): {x} vs {y}");
            }
            assert!(c[j * ldc + m..(j + 1) * ldc].iter().all(|v| v.is_nan()), "wrote past m rows");
        }
    }
    assert!(Cblas::load("nope", OPENBLAS).is_err());
    assert!(Cblas::load("openblas", "/nonexistent/libfoo.so").is_err());
}

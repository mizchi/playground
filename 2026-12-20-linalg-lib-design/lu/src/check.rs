//! Backward errors of a factorization and of a solve (the survey's "build the
//! check into every path": the solve residual is O(n^2), next to O(n^3) work).

/// Unit roundoff of FP64 (LAPACK's dlamch('E')).
pub const EPS: f64 = f64::EPSILON / 2.0;

/// ||A||_inf (largest row sum of |a_ij|) of an m x n column-major A.
pub fn norm_inf(m: usize, n: usize, a: &[f64], lda: usize) -> f64 {
    let mut rows = vec![0.0f64; m];
    for j in 0..n {
        for (r, x) in rows.iter_mut().zip(&a[j * lda..][..m]) {
            *r += x.abs();
        }
    }
    rows.into_iter().fold(0.0, f64::max)
}

/// ||A||_1 (largest column sum of |a_ij|).
pub fn norm_1(m: usize, n: usize, a: &[f64], lda: usize) -> f64 {
    (0..n).map(|j| a[j * lda..][..m].iter().map(|x| x.abs()).sum::<f64>()).fold(0.0, f64::max)
}

/// HPL's scaled residual ||A x - b||_inf / (eps (||A||_inf ||x||_inf + ||b||_inf) n)
/// (HPL accepts below 16). NaN anywhere gives infinity.
pub fn hpl_residual(n: usize, a: &[f64], lda: usize, x: &[f64], b: &[f64]) -> f64 {
    let mut r: Vec<f64> = b[..n].iter().map(|v| -v).collect();
    for j in 0..n {
        let xj = x[j];
        for (ri, aij) in r.iter_mut().zip(&a[j * lda..][..n]) {
            *ri += aij * xj;
        }
    }
    let rn = r.iter().fold(0.0f64, |m, v| if v.is_nan() { f64::INFINITY } else { m.max(v.abs()) });
    let xn = x[..n].iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let bn = b[..n].iter().fold(0.0f64, |m, v| m.max(v.abs()));
    rn / (EPS * (norm_inf(n, n, a, lda) * xn + bn) * n as f64)
}

/// LAPACK's factorization test (dget01): ||P A - L U||_1 / (n ||A||_1 eps), with
/// L U by the dgemm crate (`threads`). LAPACK's tests accept below 30.
pub fn factor_error(n: usize, a: &[f64], lda: usize, lu: &[f64], ldlu: usize, ipiv: &[usize], threads: usize) -> f64 {
    if n == 0 {
        return 0.0;
    }
    let mut l = vec![0.0; n * n];
    let mut u = vec![0.0; n * n];
    for j in 0..n {
        for i in 0..n {
            let v = lu[i + j * ldlu];
            match i.cmp(&j) {
                std::cmp::Ordering::Greater => l[i + j * n] = v,
                std::cmp::Ordering::Equal => {
                    l[i + j * n] = 1.0;
                    u[i + j * n] = v;
                }
                std::cmp::Ordering::Less => u[i + j * n] = v,
            }
        }
    }
    // D = P A, then D -= L U.
    let mut d = vec![0.0; n * n];
    for j in 0..n {
        d[j * n..][..n].copy_from_slice(&a[j * lda..][..n]);
    }
    for (i, &p) in ipiv[..n].iter().enumerate() {
        if p != i {
            for j in 0..n {
                d.swap(i + j * n, p + j * n);
            }
        }
    }
    let cfg = dgemm::Config::auto().threads(threads);
    dgemm::gemm(&cfg, -1.0, dgemm::MatRef::col_major(&l, n, n, n), dgemm::MatRef::col_major(&u, n, n, n), 1.0, dgemm::MatMut::col_major(&mut d, n, n, n));
    if d.iter().any(|v| v.is_nan()) {
        return f64::INFINITY;
    }
    norm_1(n, n, &d, n) / (n as f64 * norm_1(n, n, a, lda) * EPS)
}

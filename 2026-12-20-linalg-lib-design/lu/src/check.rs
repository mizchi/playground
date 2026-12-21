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

/// `err / den`, where both come from finite data: 0 when both are 0 (an exact
/// result), infinity when only `den` is 0 or `err` overflowed.
fn ratio(err: f64, den: f64) -> f64 {
    if !err.is_finite() {
        f64::INFINITY
    } else if den == 0.0 {
        if err == 0.0 { 0.0 } else { f64::INFINITY }
    } else {
        err / den
    }
}

fn max_abs(v: &[f64]) -> f64 {
    v.iter().fold(0.0f64, |m, x| m.max(x.abs()))
}

/// HPL's scaled residual ||A x - b||_inf / (eps (||A||_inf ||x||_inf + ||b||_inf) n)
/// (HPL accepts below 16). A nonfinite A, x, b or residual gives infinity.
pub fn hpl_residual(n: usize, a: &[f64], lda: usize, x: &[f64], b: &[f64]) -> f64 {
    if n == 0 {
        return 0.0;
    }
    let (x, b) = (&x[..n], &b[..n]);
    let an = norm_inf(n, n, a, lda);
    let (xn, bn) = (max_abs(x), max_abs(b));
    if !(an.is_finite() && xn.is_finite() && bn.is_finite()) {
        return f64::INFINITY;
    }
    let mut r: Vec<f64> = b.iter().map(|v| -v).collect();
    for (j, &xj) in x.iter().enumerate() {
        for (ri, aij) in r.iter_mut().zip(&a[j * lda..][..n]) {
            *ri += aij * xj;
        }
    }
    let rn = r.iter().fold(0.0f64, |m, v| if v.is_nan() { f64::INFINITY } else { m.max(v.abs()) });
    // (f64::max skips NaN, so a NaN in x shows up only here.)
    if !rn.is_finite() {
        return f64::INFINITY;
    }
    // The ratio is homogeneous in ||A||, ||b||, ||r||: rescale them only when the
    // denominator leaves the normal range. Each fallback can only lose a ratio
    // that is negligible (overflow) or turn a pass into a fail (underflow again).
    if rn == 0.0 {
        return 0.0;
    }
    let den = an * xn + bn;
    let q = if den.is_infinite() {
        let s = an.max(bn).max(rn);
        ratio(rn / s, (an / s) * xn + bn / s)
    } else if den < f64::MIN_POSITIVE {
        // ||A|| ||x|| < MIN_POSITIVE: scale the smaller factor (then below 1e-154)
        // so neither the factor nor the product overflows.
        const UP: f64 = f64::from_bits((1023 + 600) << 52); // 2^600, exact
        let ax = if an <= xn { (an * UP) * xn } else { an * (xn * UP) };
        ratio(rn * UP, ax + bn * UP)
    } else {
        rn / den
    };
    q / EPS / n as f64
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
    let an = norm_1(n, n, a, lda);
    if !an.is_finite() || d.iter().any(|v| v.is_nan()) {
        return f64::INFINITY;
    }
    // Divided in stages, so n ||A||_1 eps cannot overflow or underflow; by ||A||_1
    // first, so a subnormal error is not rounded away by the division by n.
    ratio(norm_1(n, n, &d, n), an) / n as f64 / EPS
}

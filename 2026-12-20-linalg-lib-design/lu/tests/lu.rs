use lu::check::{factor_error, hpl_residual};
use lu::lu::{Algo, getrf, getrs};
use lu::update::{DgemmCrate, OzakiAuto, Update};
use ozaki::auto::Policy;
use std::sync::Arc;

struct Rng(u64);
impl Rng {
    fn uniform(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        2.0 * ((self.0 >> 11) as f64 / (1u64 << 53) as f64) - 1.0
    }
}

fn random(len: usize, seed: u64) -> Vec<f64> {
    let mut r = Rng(seed);
    (0..len).map(|_| r.uniform()).collect()
}

/// Factor, check P A = L U, solve two right-hand sides and check the residuals.
fn check(up: &mut dyn Update, algo: Algo, n: usize, lda: usize, seed: u64) {
    let a = random(lda * n, seed);
    let mut lu = a.clone();
    let mut ipiv = vec![0; n];
    let (info, _) = getrf(algo, up, n, &mut lu, lda, &mut ipiv);
    assert_eq!(info, None, "{algo:?} n={n}");
    // Garbage between the rows of the leading dimension must be left alone.
    for j in 0..n {
        assert_eq!(lu[n + j * lda..(j + 1) * lda], a[n + j * lda..(j + 1) * lda], "{algo:?} n={n}: padding changed");
    }
    let e = factor_error(n, &a, lda, &lu, lda, &ipiv, 2);
    assert!(e < 30.0, "{algo:?} n={n}: factor error {e}");
    let (nrhs, ldb) = (2, n + 1);
    let b = random(ldb * nrhs, seed + 1);
    let mut x = b.clone();
    getrs(up, n, nrhs, &lu, lda, &ipiv, &mut x, ldb);
    for r in 0..nrhs {
        let h = hpl_residual(n, &a, lda, &x[r * ldb..], &b[r * ldb..]);
        assert!(h < 16.0, "{algo:?} n={n} rhs {r}: residual {h}");
    }
}

#[test]
fn factor_and_solve() {
    let mut up = DgemmCrate::new(2);
    for (n, seed) in [1, 2, 3, 7, 8, 9, 16, 17, 31, 64, 100, 257].into_iter().zip(1..) {
        for algo in [Algo::Recursive, Algo::Blocked(32), Algo::Blocked(1), Algo::Blocked(1000)] {
            check(&mut up, algo, n, n + 3, seed);
        }
    }
}

/// Pivots agree with an unblocked elimination (the same choices, as LAPACK's
/// dgetf2), so the recursion only reorders the arithmetic.
#[test]
fn pivots_match_unblocked() {
    let n = 90;
    let a = random(n * n, 7);
    let mut up = DgemmCrate::new(1);
    let mut lu = a.clone();
    let mut ipiv = vec![0; n];
    getrf(Algo::Recursive, &mut up, n, &mut lu, n, &mut ipiv);
    // Reference: textbook elimination with partial pivoting.
    let mut r = a.clone();
    let mut rp = vec![0; n];
    for j in 0..n {
        let p = (j..n).fold(j, |p, i| if r[i + j * n].abs() > r[p + j * n].abs() { i } else { p });
        rp[j] = p;
        for c in 0..n {
            r.swap(j + c * n, p + c * n);
        }
        for i in j + 1..n {
            r[i + j * n] /= r[j + j * n];
            for c in j + 1..n {
                r[i + c * n] -= r[i + j * n] * r[j + c * n];
            }
        }
    }
    assert_eq!(ipiv, rp);
    let d = lu.iter().zip(&r).fold(0.0f64, |m, (x, y)| m.max((x - y).abs()));
    assert!(d < 1e-10, "max difference {d}");
}

/// An exactly zero pivot is reported (first column), the rest still factored.
#[test]
fn zero_pivot_is_reported() {
    let n = 40;
    let mut a = random(n * n, 9);
    for i in 0..n {
        a[i + 13 * n] = 0.0;
    }
    for algo in [Algo::Recursive, Algo::Blocked(16)] {
        let mut lu = a.clone();
        let mut ipiv = vec![0; n];
        let (info, _) = getrf(algo, &mut DgemmCrate::new(1), n, &mut lu, n, &mut ipiv);
        assert_eq!(info, Some(13), "{algo:?}");
    }
    // A column that becomes zero only after elimination: column 20 = column 3.
    let mut a = random(n * n, 10);
    for i in 0..n {
        a[i + 20 * n] = a[i + 3 * n];
    }
    let mut lu = a.clone();
    let mut ipiv = vec![0; n];
    let (info, _) = getrf(Algo::Recursive, &mut DgemmCrate::new(1), n, &mut lu, n, &mut ipiv);
    // Rounding may leave a tiny nonzero pivot; it must be tiny.
    match info {
        Some(j) => assert_eq!(j, 20),
        None => assert!(lu[20 + 20 * n].abs() < 1e-12, "pivot {}", lu[20 + 20 * n]),
    }
}

/// Every GEMM through Ozaki (cost model off, tol = the native bound): the
/// factorization stays backward stable.
#[test]
fn ozaki_updates_are_backward_stable() {
    if !ozaki::amx::available() {
        return;
    }
    let policy = Policy { threads: 2, cost_model: false, ..Default::default() };
    let mut up = OzakiAuto::new(Arc::new(ozaki::auto::DgemmCrate), Box::new(DgemmCrate::new(2)), policy);
    for (n, algo) in [(64, Algo::Recursive), (200, Algo::Recursive), (200, Algo::Blocked(64))] {
        up.reset();
        check(&mut up, algo, n, n, 21);
        assert!(up.stats.oz_calls > 0, "{}", up.report());
    }
}

#[test]
fn subnormal_pivots_solve() {
    // 1 / 1e-310 overflows; the solve must divide instead.
    for algo in [Algo::Recursive, Algo::Blocked(1)] {
        let mut up = DgemmCrate::new(1);
        let n = 3;
        let a = vec![1e-310, 0.0, 0.0, 0.0, 1e-310, 0.0, 0.0, 0.0, 2.0];
        let mut lu = a.clone();
        let mut ipiv = vec![0; n];
        assert_eq!(getrf(algo, &mut up, n, &mut lu, n, &mut ipiv).0, None);
        let mut x = vec![1e-310, 2e-310, 6.0];
        getrs(&mut up, n, 1, &lu, n, &ipiv, &mut x, n);
        assert_eq!(x, [1.0, 2.0, 3.0], "{algo:?}");
    }
}

#[test]
fn checks_handle_extreme_scales() {
    // Exact zero solutions and zero matrices: 0, not 0/0.
    assert_eq!(hpl_residual(1, &[1.0], 1, &[0.0], &[0.0]), 0.0);
    assert_eq!(factor_error(1, &[0.0], 1, &[0.0], 1, &[0], 1), 0.0);
    // A zero matrix with nonzero factors fails.
    assert_eq!(factor_error(1, &[0.0], 1, &[1.0], 1, &[0], 1), f64::INFINITY);
    // Nonfinite solutions fail.
    assert_eq!(hpl_residual(1, &[1.0], 1, &[f64::INFINITY], &[0.0]), f64::INFINITY);
    assert_eq!(hpl_residual(2, &[1.0, 0.0, 0.0, 1.0], 2, &[f64::NAN, f64::INFINITY], &[0.0, 0.0]), f64::INFINITY);
    // NaN in x with A = 0: the residual is NaN even though every norm is 0.
    assert_eq!(hpl_residual(1, &[0.0], 1, &[f64::NAN], &[0.0]), f64::INFINITY);
    // Wrong (zero) factors of a subnormal matrix: the error must not round to 0.
    let tiny = f64::from_bits(1);
    let e_tiny = factor_error(2, &[tiny, 0.0, 0.0, tiny], 2, &[0.0; 4], 2, &[0, 1], 1);
    assert!((e_tiny / (0.5 / lu::check::EPS) - 1.0).abs() < 1e-12, "{e_tiny}");
    // An exact zero solution of a huge matrix (the scaled ||A|| would overflow).
    assert_eq!(hpl_residual(1, &[1e308], 1, &[0.0], &[0.0]), 0.0);
    // x = 0 for a subnormal b: the ratio is exactly 1 / eps, through the rescaled path.
    assert_eq!(hpl_residual(1, &[1e308], 1, &[0.0], &[1e-320]), 1.0 / lu::check::EPS);
    // ||A|| ||x|| normal although ||r|| / ||A|| underflows: still a failure.
    let r = hpl_residual(1, &[1e308], 1, &[f64::from_bits(1)], &[4e-16]);
    let expect = (1e308 * f64::from_bits(1) - 4e-16f64).abs() / (lu::check::EPS * (1e308 * f64::from_bits(1) + 4e-16));
    assert!((r / expect - 1.0).abs() < 1e-12, "{r} vs {expect}");
    // Wrong (zero) factors of a huge matrix: the same ratio as at unit scale.
    let big = [1e308, 0.0, 0.0, 1e308];
    let unit = [1.0, 0.0, 0.0, 1.0];
    let e_big = factor_error(2, &big, 2, &[0.0; 4], 2, &[0, 1], 1);
    let e_unit = factor_error(2, &unit, 2, &[0.0; 4], 2, &[0, 1], 1);
    assert!((e_big / e_unit - 1.0).abs() < 1e-12, "{e_big} vs {e_unit}");
    // Tiny data: the denominator must not underflow.
    assert_eq!(hpl_residual(1, &[1e-310], 1, &[1.0], &[1e-310]), 0.0);
    let r = hpl_residual(1, &[1e-310], 1, &[2.0], &[1e-310]);
    let r_unit = hpl_residual(1, &[1.0], 1, &[2.0], &[1.0]);
    assert!((r / r_unit - 1.0).abs() < 1e-12, "{r} vs {r_unit}");
}

#[test]
#[should_panic(expected = "overflows")]
fn huge_leading_dimension_is_rejected() {
    let mut up = DgemmCrate::new(1);
    let mut a = vec![1.0; 3];
    let mut ipiv = vec![0; 3];
    getrf(Algo::Recursive, &mut up, 3, &mut a, 1usize << 63, &mut ipiv);
}

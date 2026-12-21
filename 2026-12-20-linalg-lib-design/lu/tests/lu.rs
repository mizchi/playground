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

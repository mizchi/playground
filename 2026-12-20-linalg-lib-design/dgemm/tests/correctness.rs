use dgemm::{Backend, Config, MatMut, MatRef, gemm, gemm_naive, kernels};

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((self.0 >> 11) as f64 / (1u64 << 53) as f64) * 2.0 - 1.0
    }
    fn vec(&mut self, n: usize) -> Vec<f64> {
        (0..n).map(|_| self.next()).collect()
    }
}

/// Layouts: 0 = col-major, 1 = row-major, 2 = col-major with padded ld.
fn view(data: &[f64], r: usize, c: usize, layout: u8) -> MatRef<'_> {
    match layout {
        0 => MatRef::col_major(data, r, c, r.max(1)),
        1 => MatRef::row_major(data, r, c, c.max(1)),
        _ => MatRef::col_major(data, r, c, r + 3),
    }
}
fn view_mut(data: &mut [f64], r: usize, c: usize, layout: u8) -> MatMut<'_> {
    match layout {
        0 => MatMut::col_major(data, r, c, r.max(1)),
        1 => MatMut::row_major(data, r, c, c.max(1)),
        _ => MatMut::col_major(data, r, c, r + 3),
    }
}
fn len(r: usize, c: usize, layout: u8) -> usize {
    if layout == 2 { (r + 3) * c.max(1) } else { (r * c).max(1) }
}

fn check(cfg: &Config, m: usize, n: usize, k: usize, alpha: f64, beta: f64, la: u8, lb: u8, lc: u8, rng: &mut Rng) {
    let a = rng.vec(len(m, k, la));
    let b = rng.vec(len(k, n, lb));
    let c0 = rng.vec(len(m, n, lc));
    let mut c = c0.clone();
    let mut r = c0.clone();
    gemm(cfg, alpha, view(&a, m, k, la), view(&b, k, n, lb), beta, view_mut(&mut c, m, n, lc));
    gemm_naive(alpha, view(&a, m, k, la), view(&b, k, n, lb), beta, view_mut(&mut r, m, n, lc));
    let (cv, rv) = (view(&c, m, n, lc), view(&r, m, n, lc));
    // |error| <= gamma_k * (|alpha| |A||B| + |beta||C|), entries are in [-1, 1].
    let tol = 4.0 * (k as f64 + 2.0) * f64::EPSILON * (alpha.abs() * k as f64 + beta.abs() + 1.0);
    for j in 0..n {
        for i in 0..m {
            let d = (cv.get(i, j) - rv.get(i, j)).abs();
            assert!(d <= tol, "{} m={m} n={n} k={k} layouts=({la},{lb},{lc}) at ({i},{j}): diff {d} > {tol}", cfg.kernel.name);
        }
    }
    // Padding between columns must be untouched.
    if lc == 2 {
        for j in 0..n {
            for i in m..m + 3 {
                assert_eq!(c[i + j * (m + 3)], c0[i + j * (m + 3)], "padding overwritten");
            }
        }
    }
}

#[test]
fn all_kernels_shapes_and_layouts() {
    let mut rng = Rng(42);
    let sizes = [(1, 1, 1), (7, 5, 3), (16, 14, 9), (33, 29, 17), (64, 64, 64), (100, 37, 300), (5, 130, 70), (257, 31, 513)];
    for kd in kernels::KERNELS.iter().filter(|k| (k.available)()) {
        // Small blocking so that every loop runs several iterations.
        // small_max = 0 forces the packed path; the default also exercises the direct path.
        for small_max in [0, dgemm::DEFAULT_SMALL_MAX] {
            let cfg = Config::new(kd).blocking(2 * kd.mr, 64, 3 * kd.nr).small_max(small_max);
            for &(m, n, k) in &sizes {
                for (la, lb, lc) in [(0, 0, 0), (1, 0, 0), (0, 1, 1), (1, 1, 2), (2, 2, 1), (2, 1, 2), (0, 2, 0)] {
                    for (alpha, beta) in [(1.0, 0.0), (-0.5, 1.0), (2.0, 0.25)] {
                        check(&cfg, m, n, k, alpha, beta, la, lb, lc, &mut rng);
                    }
                }
            }
        }
    }
}

#[test]
fn parallel_matches() {
    let mut rng = Rng(7);
    for backend in [Backend::Pool, Backend::Rayon] {
        for threads in [2, 3, 4, 64] {
            // Small blocking: many (jc, pc) iterations, i.e. many barrier phases.
            let cfg = Config::auto().threads(threads).backend(backend).blocking(48, 64, 96);
            for &(m, n, k) in &[(301, 257, 129), (1000, 77, 513), (3, 900, 40), (200, 200, 1)] {
                check(&cfg, m, n, k, 1.0, 0.5, 0, 0, 0, &mut rng);
                check(&cfg, m, n, k, 1.0, 0.0, 1, 0, 2, &mut rng);
            }
        }
    }
}

#[test]
fn concurrent_callers_share_the_pool() {
    // Only one caller can own the pool; the others must fall back to running alone.
    std::thread::scope(|s| {
        for seed in 0..6 {
            s.spawn(move || {
                let mut rng = Rng(100 + seed);
                let cfg = Config::auto().threads(4);
                for _ in 0..5 {
                    check(&cfg, 257, 300, 270, 1.0, 0.5, 0, 0, 0, &mut rng);
                }
            });
        }
    });
}

#[test]
fn beta_zero_ignores_nan() {
    let a = vec![1.0; 4];
    let b = vec![1.0; 4];
    let mut c = vec![f64::NAN; 4];
    gemm(&Config::auto(), 1.0, MatRef::col_major(&a, 2, 2, 2), MatRef::col_major(&b, 2, 2, 2), 0.0, MatMut::col_major(&mut c, 2, 2, 2));
    assert_eq!(c, vec![2.0; 4]);
}

#[test]
fn k_zero_scales_c() {
    let mut c = vec![2.0; 6];
    gemm(&Config::auto(), 1.0, MatRef::col_major(&[], 2, 0, 2), MatRef::col_major(&[], 0, 3, 1), 3.0, MatMut::col_major(&mut c, 2, 3, 2));
    assert_eq!(c, vec![6.0; 6]);
}

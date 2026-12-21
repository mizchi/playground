use ozaki::amx;
use ozaki::ozaki::{Config, Crt, Ozaki};
use ozaki::reference::sampled_error;

struct Rng(u64);
impl Rng {
    fn u(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
    fn uniform(&mut self) -> f64 {
        2.0 * self.u() - 1.0
    }
}

#[test]
fn crt_constants() {
    for n in 1..=16 {
        let c = Crt::new(n);
        for (i, &mi) in c.m.iter().enumerate() {
            for &mj in &c.m[i + 1..] {
                let (mut a, mut b) = (mi, mj);
                while b != 0 {
                    (a, b) = (b, a % b);
                }
                assert_eq!(a, 1, "moduli not coprime");
            }
            // W_l = 1 mod m_l and 0 mod the others.
            for (j, &mj) in c.m.iter().enumerate() {
                assert_eq!(c.w[i] % mj as u128, if i == j { 1 } else { 0 });
            }
        }
        assert!(2.0 * c.e as f64 <= c.log2_m() - 2.0);
    }
}

#[test]
fn amx_int8_gemm_exact() {
    if !amx::available() {
        eprintln!("skip: no AMX");
        return;
    }
    let mut rng = Rng(1);
    // (40, 300, 4160): k is split into outer blocks (B block over 1 MiB).
    for &(m, n, k) in &[(1, 1, 1), (32, 32, 64), (33, 17, 65), (100, 70, 300), (130, 129, 1000), (40, 300, 4160)] {
        let a: Vec<i8> = (0..m * k).map(|_| (rng.u() * 256.0) as i32 as i8).collect(); // row-major m x k
        let b: Vec<i8> = (0..k * n).map(|_| (rng.u() * 256.0) as i32 as i8).collect(); // col-major k x n
        let (ap, bp) = (amx::pack_a(m, k, &a, k), amx::pack_b(k, n, &b, k));
        for threads in [1, 3] {
            let mut c = vec![0i32; m * n];
            amx::gemm_packed(m, n, k, &ap, &bp, &mut c, threads);
            for i in 0..m {
                for j in 0..n {
                    let r: i32 = (0..k).map(|p| a[i * k + p] as i32 * b[j * k + p] as i32).sum();
                    assert_eq!(c[i * n + j], r, "({m},{n},{k}) at ({i},{j})");
                }
            }
        }
    }
}

fn run(cfg: &Config, m: usize, n: usize, k: usize, a: &[f64], b: &[f64]) -> Vec<f64> {
    let mut c = vec![f64::NAN; m * n];
    Ozaki::new().dgemm(cfg, m, n, k, a, m, b, k, &mut c, m);
    c
}

#[test]
fn integer_inputs_are_exact() {
    if !amx::available() {
        return;
    }
    // Small integers need no truncation, so the emulation must be exact.
    let mut rng = Rng(2);
    for &(m, n, k) in &[(1, 1, 1), (37, 45, 70), (64, 96, 257)] {
        let a: Vec<f64> = (0..m * k).map(|_| (rng.uniform() * 1000.0).trunc()).collect();
        let b: Vec<f64> = (0..k * n).map(|_| (rng.uniform() * 1000.0).trunc()).collect();
        // Configs: small blocks; B blocks too small for the whole k (k split into
        // outer blocks whose residues are added), also with the reduce inside the
        // GEMM loop; the defaults on 3 threads.
        let cfgs = [
            Config { threads: 2, mb: 64, nb: 32, kc: 128, ..Default::default() },
            Config { threads: 2, mb: 64, nb: 256, kc: 64, b_bytes: 4 * 2048, ..Default::default() },
            Config { threads: 2, mb: 64, nb: 256, kc: 64, b_bytes: 4 * 2048, fuse_reduce: true, ..Default::default() },
            Config { threads: 3, ..Default::default() },
        ];
        for (moduli, base) in [8, 12, 16].into_iter().flat_map(|nm| cfgs.iter().map(move |c| (nm, c))) {
            let cfg = Config { moduli, ..*base };
            let c = run(&cfg, m, n, k, &a, &b);
            for i in 0..m {
                for j in 0..n {
                    let r: f64 = (0..k).map(|p| a[i + p * m] * b[p + j * k]).sum(); // exact: < 2^53
                    assert_eq!(c[i + j * m], r, "{cfg:?} ({m},{n},{k}) at ({i},{j})");
                }
            }
        }
    }
}

#[test]
fn accuracy_improves_with_moduli() {
    if !amx::available() {
        return;
    }
    let mut rng = Rng(3);
    let (m, n, k) = (70, 90, 500);
    let a: Vec<f64> = (0..m * k).map(|_| rng.uniform()).collect();
    let b: Vec<f64> = (0..k * n).map(|_| rng.uniform()).collect();
    let mut prev = f64::INFINITY;
    for moduli in [6, 10, 14, 16] {
        let cfg = Config { moduli, threads: 1, ..Default::default() };
        let c = run(&cfg, m, n, k, &a, &b);
        let (cw, _) = sampled_error(m, n, k, &a, &b, &c, 2000, 5);
        // Truncation to ~ (e - log2 sqrt(k)) bits: error ~ 2^-(e-5) relative to |A||B|.
        let e = Crt::new(moduli).e;
        let bound = 2.0f64.powi(-(e - 8));
        assert!(cw <= bound, "moduli={moduli}: error {cw:e} > {bound:e}");
        assert!(cw <= prev * 1.01 || cw < 1e-15, "error did not shrink: {cw:e} vs {prev:e}");
        prev = cw;
    }
    assert!(prev < 1e-15, "16 moduli should beat FP64-level accuracy, got {prev:e}");
}

#[test]
fn edges_and_strides() {
    if !amx::available() {
        return;
    }
    let mut rng = Rng(4);
    let (m, n, k, lda, ldb, ldc) = (5, 3, 2, 9, 4, 7);
    let mut a: Vec<f64> = (0..lda * k).map(|_| rng.uniform()).collect();
    let b: Vec<f64> = (0..ldb * n).map(|_| rng.uniform()).collect();
    for p in 0..k {
        a[2 + p * lda] = 0.0; // a zero row
    }
    let mut c = vec![7.0; ldc * n];
    Ozaki::new().dgemm(&Config { moduli: 16, ..Default::default() }, m, n, k, &a, lda, &b, ldb, &mut c, ldc);
    for j in 0..n {
        for i in 0..ldc {
            if i < m {
                let r: f64 = (0..k).map(|p| a[i + p * lda] * b[p + j * ldb]).sum();
                assert!((c[i + j * ldc] - r).abs() <= 1e-15, "({i},{j})");
            } else {
                assert_eq!(c[i + j * ldc], 7.0, "padding overwritten");
            }
        }
    }
}

/// k = 0: C = 0 without reading A or B (both empty).
#[test]
fn empty_inner_dimension_clears_c() {
    if !amx::available() {
        return;
    }
    let (m, n) = (33, 40);
    let mut c = vec![7.0; m * n];
    Ozaki::new().dgemm(&Config::default(), m, n, 0, &[], m, &[], 1, &mut c, m);
    assert!(c.iter().all(|&x| x == 0.0));
}

/// Lines whose sums of squares underflow (1e-150, 1e-200) or overflow (1e200)
/// are still scaled by their norms, and the inverse scales are applied one at a
/// time (sa * sb alone underflows for 1e-150 x 1e-150). The 40 columns cover the
/// 8-wide CRT and its scalar tail.
#[test]
fn extreme_magnitudes_keep_their_accuracy() {
    if !amx::available() {
        return;
    }
    let mut rng = Rng(5);
    let (m, n, k) = (37, 40, 70);
    let base_a: Vec<f64> = (0..m * k).map(|_| rng.uniform()).collect();
    let base_b: Vec<f64> = (0..k * n).map(|_| rng.uniform()).collect();
    for (sa, sb) in [(1e-150, 1e-150), (1e-200, 1.0), (1e200, 1.0), (1.0, 1e200)] {
        let a: Vec<f64> = base_a.iter().map(|x| x * sa).collect();
        let b: Vec<f64> = base_b.iter().map(|x| x * sb).collect();
        let c = run(&Config { moduli: 14, threads: 1, ..Default::default() }, m, n, k, &a, &b);
        let (cw, _) = sampled_error(m, n, k, &a, &b, &c, m * n, 9);
        let bound = 2.0f64.powi(-(Crt::new(14).e - 8));
        assert!(cw <= bound, "scales ({sa:e}, {sb:e}): error {cw:e} > {bound:e}");
    }
}

/// A NaN entry, or a nonzero entry where the product is exactly zero, is an error.
#[test]
fn sampled_error_rejects_nan_and_nonzero_zeros() {
    assert_eq!(sampled_error(1, 1, 1, &[1.0], &[1.0], &[f64::NAN], 1, 0).0, f64::INFINITY);
    assert_eq!(sampled_error(1, 1, 1, &[0.0], &[1.0], &[1.0], 1, 0).0, f64::INFINITY);
    assert_eq!(sampled_error(1, 1, 1, &[0.0], &[1.0], &[0.0], 1, 0), (0.0, 0.0));
}

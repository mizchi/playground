use ozaki::amx;
use ozaki::auto::{exact_ratio, Auto, Path, Policy, Reason, Tol};
use ozaki::reference::sampled_error;

struct Rng(u64);
impl Rng {
    fn u(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((self.0 >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    }
    fn normal(&mut self) -> f64 {
        (-2.0 * self.u().ln()).sqrt() * (std::f64::consts::TAU * self.u()).cos()
    }
}

/// (u - 0.5) * exp(phi * N(0, 1)): phi sets the exponent range.
fn mat(len: usize, phi: f64, seed: u64) -> Vec<f64> {
    let mut r = Rng(seed);
    (0..len).map(|_| (r.u() - 0.5) * (phi * r.normal()).exp()).collect()
}

fn no_cost() -> Policy {
    Policy { cost_model: false, ..Default::default() }
}

/// The measured componentwise error never exceeds the guaranteed bound, and the
/// guaranteed bound meets the target whenever Ozaki is chosen.
#[test]
fn guaranteed_bound_holds() {
    if !amx::available() {
        return;
    }
    let mut auto = Auto::new();
    let (m, n, k) = (70, 90, 300);
    for (seed, phi) in [0.0, 0.5, 1.0, 2.0, 4.0].into_iter().enumerate() {
        let a = mat(m * k, phi, 10 + seed as u64);
        let b = mat(k * n, phi, 20 + seed as u64);
        for tol in [Tol::NativeBound, Tol::Value(1e-10), Tol::Value(1e-14), Tol::Value(3e-16)] {
            let mut c = vec![0.0; m * n];
            let d = auto.dgemm(&Policy { tol, ..no_cost() }, m, n, k, &a, m, &b, k, &mut c, m);
            let (cw, _) = sampled_error(m, n, k, &a, &b, &c, m * n, 7);
            assert!(cw <= d.guaranteed, "phi={phi} tol={tol:?}: error {cw:e} > guaranteed {:e} ({d:?})", d.guaranteed);
            if let Path::Ozaki { .. } = d.path {
                assert!(d.guaranteed <= d.tol, "{d:?}");
            }
        }
    }
}

/// Gram matrix: B = A^T, so truncation errors of a row and of the matching column
/// have the same sign and do not cancel on the diagonal. The bound must still hold.
#[test]
fn gram_matrix_is_bounded() {
    if !amx::available() {
        return;
    }
    let mut auto = Auto::new();
    let (m, k) = (64, 500);
    for phi in [0.0, 2.0] {
        let a = mat(m * k, phi, 3);
        let mut at = vec![0.0; k * m];
        for i in 0..m {
            for p in 0..k {
                at[p + i * k] = a[i + p * m];
            }
        }
        for tol in [Tol::Value(1e-8), Tol::Value(1e-13)] {
            let policy = Policy { tol, ..no_cost() };
            let mut c = vec![0.0; m * m];
            let d = auto.dgemm(&policy, m, m, k, &a, m, &at, k, &mut c, m);
            let (cw, _) = sampled_error(m, m, k, &a, &at, &c, m * m, 1);
            assert!(cw <= d.guaranteed, "phi={phi}: {cw:e} > {:e} ({d:?})", d.guaranteed);
        }
    }
}

/// Wider exponent ranges need more moduli; very wide ones fall back to native.
#[test]
fn moduli_grow_with_exponent_range() {
    if !amx::available() {
        return;
    }
    let mut auto = Auto::new();
    let (m, n, k) = (96, 96, 256);
    let policy = Policy { tol: Tol::Value(1e-13), ..no_cost() };
    let mut last = 0;
    for phi in [0.0, 1.0, 2.0] {
        let a = mat(m * k, phi, 5);
        let b = mat(k * n, phi, 6);
        let d = auto.decide(&policy, m, n, k, &a, m, &b, k);
        let Path::Ozaki { moduli } = d.path else { panic!("phi={phi}: expected Ozaki, got {d:?}") };
        assert!(moduli >= last, "phi={phi}: {moduli} < {last}");
        last = moduli;
    }
    // One huge entry per row (column 0 of A) dominates the scaling. It also
    // dominates |A||B| unless row 0 of B is zero: then the bound, relative to
    // |A||B|, is out of reach; otherwise sixteen moduli or fewer meet gamma_k.
    for (zero_row, ozaki) in [(false, true), (true, false)] {
        let mut a = mat(m * k, 0.0, 8);
        let mut b = mat(k * n, 0.0, 9);
        for i in 0..m {
            a[i] = 1e20;
        }
        if zero_row {
            for j in 0..n {
                b[j * k] = 0.0;
            }
        }
        let mut c = vec![0.0; m * n];
        let d = auto.dgemm(&Policy { tol: Tol::NativeBound, ..no_cost() }, m, n, k, &a, m, &b, k, &mut c, m);
        if ozaki {
            assert!(matches!(d.path, Path::Ozaki { .. }), "{d:?}");
        } else {
            assert_eq!((d.path, d.reason), (Path::Native, Reason::AccuracyOutOfReach), "{d:?}");
        }
        let (cw, _) = sampled_error(m, n, k, &a, &b, &c, m * n, 7);
        assert!(cw <= d.guaranteed, "zero_row={zero_row}: {cw:e} > {:e}", d.guaranteed);
    }
}

/// Small products go native without computing the bound; zero rows are exact.
#[test]
fn cost_model_and_edges() {
    let mut auto = Auto::new();
    let (m, n, k) = (64, 64, 64);
    let a = mat(m * k, 0.0, 1);
    let b = mat(k * n, 0.0, 2);
    let d = auto.decide(&Policy::default(), m, n, k, &a, m, &b, k);
    assert_eq!(d.path, Path::Native);
    assert!(d.ratio.is_none(), "bound computed for a tiny product: {d:?}");
    if !amx::available() {
        return;
    }
    let mut a = a;
    for p in 0..k {
        a[3 + p * m] = 0.0; // zero row
    }
    let mut c = vec![f64::NAN; m * n];
    let d = auto.dgemm(&no_cost(), m, n, k, &a, m, &b, k, &mut c, m);
    assert!(matches!(d.path, Path::Ozaki { .. }), "{d:?}");
    assert!((0..n).all(|j| c[3 + j * m] == 0.0));
}

/// The packed buffers are kept between calls: a reused `Auto` must give the same
/// ratio as a fresh one after calls with other shapes and exponent ranges.
#[test]
fn reused_buffers_give_the_same_ratio() {
    if !amx::available() {
        return;
    }
    let mut reused = Auto::new();
    for (i, &(m, n, k, phi)) in [(100, 80, 700, 2.0), (33, 47, 129, 0.0), (130, 70, 300, 3.0), (64, 64, 64, 1.0)].iter().enumerate() {
        let a = mat(m * k, phi, 40 + i as u64);
        let b = mat(k * n, phi, 50 + i as u64);
        let d1 = reused.decide(&no_cost(), m, n, k, &a, m, &b, k);
        let d2 = Auto::new().decide(&no_cost(), m, n, k, &a, m, &b, k);
        assert_eq!(d1.ratio, d2.ratio, "case {i}");
        assert!(d1.ratio.is_some());
    }
}

/// The bound never exceeds the exact ratio (a packing or layout error would
/// show up here), and it is close to it: within the 8-bit truncation for the
/// BF16 bound (wide ranges), loosely for the 7-bit INT8 bound (narrow ranges).
/// Edge sizes, k not a multiple of the tile depth, and leading dimensions.
#[test]
fn bound_is_below_and_near_the_exact_ratio() {
    if !amx::available() {
        return;
    }
    let mut auto = Auto::new();
    for (s, &(m, n, k, phi)) in [(96, 64, 256, 0.0), (70, 45, 131, 0.5), (64, 96, 300, 2.0), (33, 70, 77, 3.0), (100, 40, 520, 4.0), (5, 3, 31, 2.0)].iter().enumerate() {
        let (lda, ldb) = (m + 3, k + 5);
        let mut a = vec![f64::NAN; lda * k];
        let mut b = vec![f64::NAN; ldb * n];
        let (av, bv) = (mat(m * k, phi, 60 + s as u64), mat(k * n, phi, 70 + s as u64));
        for p in 0..k {
            a[p * lda..][..m].copy_from_slice(&av[p * m..][..m]);
        }
        for j in 0..n {
            b[j * ldb..][..k].copy_from_slice(&bv[j * k..][..k]);
        }
        let d = auto.decide(&no_cost(), m, n, k, &a, lda, &b, ldb);
        let (r, exact) = (d.ratio.unwrap(), exact_ratio(m, n, k, &a, lda, &b, ldb));
        let lo = if auto.bf16_bound { 0.97 } else { 0.5 };
        assert!(r <= exact * (1.0 + 1e-12) && r >= lo * exact, "case {s} (phi={phi}, bf16={}): r={r:e} exact={exact:e}", auto.bf16_bound);
    }
}

/// A native path that counts its calls and computes with the dgemm crate.
struct Counting(std::sync::atomic::AtomicUsize);
impl ozaki::auto::NativeGemm for Counting {
    fn name(&self) -> String {
        "counting".into()
    }
    fn gemm(&self, threads: usize, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize) {
        self.0.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        ozaki::auto::DgemmCrate.gemm(threads, m, n, k, a, lda, b, ldb, c, ldc);
    }
}

/// `set_native` replaces the native path (with leading dimensions passed through),
/// and `calibrate_native` sets the cost model's native figures from it.
#[test]
fn native_path_can_be_replaced() {
    use ozaki::auto::NativeGemm;
    use std::sync::Arc;
    let f = Arc::new(Counting(Default::default()));
    let mut auto = Auto::new();
    assert_eq!(auto.native_name(), "dgemm crate");
    auto.set_native(f.clone());
    assert_eq!(auto.native_name(), "counting");
    let (m, n, k, lda, ldb, ldc) = (37, 29, 41, 40, 45, 39);
    let a = mat(lda * k, 0.0, 1);
    let b = mat(ldb * n, 0.0, 2);
    let mut c = vec![f64::NAN; ldc * n];
    let d = auto.dgemm(&Policy::default(), m, n, k, &a, lda, &b, ldb, &mut c, ldc);
    assert_eq!(d.path, Path::Native);
    assert_eq!(f.0.load(std::sync::atomic::Ordering::Relaxed), 1);
    let mut r = vec![f64::NAN; ldc * n];
    ozaki::auto::DgemmCrate.gemm(1, m, n, k, &a, lda, &b, ldb, &mut r, ldc);
    for j in 0..n {
        assert_eq!(c[j * ldc..j * ldc + m], r[j * ldc..j * ldc + m]);
        assert!(c[j * ldc + m..(j + 1) * ldc].iter().all(|x| x.is_nan()), "wrote past m rows");
    }
    let (g1, g2) = auto.calibrate_native(2);
    assert!(g1 > 0.0 && g2 > 0.0);
    assert_eq!(auto.model.native_gflops, g1);
    assert!((auto.model.native_parallel_eff - g2 / (2.0 * g1)).abs() < 1e-12);
}

/// A native path that sleeps on the shapes `slow` picks.
struct Sleepy {
    name: &'static str,
    slow: fn(usize, usize, usize) -> bool,
    calls: std::sync::atomic::AtomicUsize,
}
impl ozaki::auto::NativeGemm for Sleepy {
    fn name(&self) -> String {
        self.name.into()
    }
    fn gemm(&self, threads: usize, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize) {
        self.calls.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if (self.slow)(m, n, k) {
            std::thread::sleep(std::time::Duration::from_millis(3));
        }
        ozaki::auto::DgemmCrate.gemm(threads, m, n, k, a, lda, b, ldb, c, ldc);
    }
}

/// With several native libraries, each shape class tries every library
/// `TRIES` times and then keeps the fastest, independently per class; the
/// timings replace the cost model's native prediction.
#[test]
fn native_library_is_chosen_per_shape() {
    use ozaki::auto::{TRIES, NativeGemm};
    use std::sync::Arc;
    use std::sync::atomic::Ordering::Relaxed;
    let small_k = Arc::new(Sleepy { name: "slow on small k", slow: |_, _, k| k < 64, calls: Default::default() });
    let large_k = Arc::new(Sleepy { name: "slow on large k", slow: |_, _, k| k >= 64, calls: Default::default() });
    let mut auto = Auto::new();
    auto.add_native(small_k.clone());
    auto.add_native(large_k.clone());
    assert_eq!(auto.native_name(), "slow on small k / slow on large k");
    let policy = Policy::default();
    for (k, fast) in [(16, "slow on large k"), (128, "slow on small k")] {
        let (m, n) = (24, 20);
        let a = mat(m * k, 0.0, 1);
        let b = mat(k * n, 0.0, 2);
        let mut c = vec![0.0; m * n];
        let before = (small_k.calls.load(Relaxed), large_k.calls.load(Relaxed));
        let model = auto.decide(&policy, m, n, k, &a, m, &b, k).predicted_native;
        assert_eq!(model, auto.model.native(m, n, k, 1));
        let mut order = vec![];
        for _ in 0..2 * TRIES {
            let (lib, trial) = auto.native_pick(1, m, n, k);
            assert!(trial, "still trying");
            assert!(auto.native_choice(1, m, n, k).is_none());
            order.push(lib);
            auto.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c, m);
        }
        // Each library's trials run back to back.
        let expect: Vec<usize> = (0..2).flat_map(|i| std::iter::repeat_n(i, TRIES as usize)).collect();
        assert_eq!(order, expect);
        assert_eq!(small_k.calls.load(Relaxed) - before.0, TRIES as usize);
        assert_eq!(large_k.calls.load(Relaxed) - before.1, TRIES as usize);
        let (name, spf) = auto.native_choice(1, m, n, k).expect("settled");
        assert_eq!(name, fast);
        assert_eq!(auto.native_pick(1, m, n, k), ([("slow on small k", 0), ("slow on large k", 1)].iter().find(|x| x.0 == fast).unwrap().1, false));
        // The prediction is now the measured time, well below the 3 ms sleep.
        let pred = auto.decide(&policy, m, n, k, &a, m, &b, k).predicted_native;
        assert_eq!(pred, spf * 2.0 * (m * n * k) as f64);
        assert!(pred < 2e-3, "{pred}");
        auto.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c, m);
        let mut r = vec![0.0; m * n];
        ozaki::auto::DgemmCrate.gemm(1, m, n, k, &a, m, &b, k, &mut r, m);
        assert_eq!(c, r);
        // Another thread count is another class.
        assert!(auto.native_pick(2, m, n, k).1);
        // The 8th and 9th calls would retime the other library, but it is far
        // slower than `RETIME_WITHIN` allows: no retime, and it is not called.
        let calls = |l: &Sleepy| l.calls.load(Relaxed);
        let before = (calls(&small_k), calls(&large_k));
        while auto.shape_calls(1, m, n, k) < 12 {
            assert_ne!(auto.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c, m).reason, Reason::Retime);
            assert_eq!(c, r);
        }
        let slow_one = if fast == "slow on large k" { calls(&small_k) - before.0 } else { calls(&large_k) - before.1 };
        assert_eq!(slow_one, 0);
        assert_eq!(auto.native_choice(1, m, n, k).unwrap().0, fast);
    }
}

/// Ozaki calls are timed per shape class too: after `TRIES` of them the
/// prediction is the cost model scaled by the measured / predicted ratio.
#[test]
fn ozaki_prediction_follows_its_timings() {
    use ozaki::auto::TRIES;
    if !ozaki::amx::available() {
        return;
    }
    let (m, n, k) = (64, 48, 80);
    let a = mat(m * k, 0.0, 1);
    let b = mat(k * n, 0.0, 2);
    let mut c = vec![0.0; m * n];
    let mut auto = Auto::new();
    let policy = Policy { cost_model: false, ..Policy::default() };
    let model = auto.model.ozaki(14, m, n, k, 1);
    assert_eq!(auto.predicted_ozaki(14, m, n, k, 1), model);
    for i in 0..TRIES {
        assert_eq!(auto.predicted_ozaki(14, m, n, k, 1), model, "after {i} calls");
        let d = auto.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c, m);
        assert!(matches!(d.path, Path::Ozaki { .. }));
    }
    let p = auto.predicted_ozaki(14, m, n, k, 1);
    assert!(p > 0.0 && p.is_finite() && p != model, "{p} {model}");
    // Another shape class keeps the model.
    assert_eq!(auto.predicted_ozaki(14, 2 * m, n, k, 1), auto.model.ozaki(14, 2 * m, n, k, 1));
}

/// A class next to settled ones uses their timings: no trials of its own, and
/// the neighbours' choice. With `isolated_classes`, it tries every library.
#[test]
fn neighbouring_classes_share_their_trials() {
    use ozaki::auto::TRIES;
    use std::sync::Arc;
    use std::sync::atomic::Ordering::Relaxed;
    for isolated in [false, true] {
        let small_k = Arc::new(Sleepy { name: "slow on small k", slow: |_, _, k| k < 64, calls: Default::default() });
        let large_k = Arc::new(Sleepy { name: "slow on large k", slow: |_, _, k| k >= 64, calls: Default::default() });
        let mut auto = Auto::new();
        auto.isolated_classes = isolated;
        auto.add_native(small_k.clone());
        auto.add_native(large_k.clone());
        let policy = Policy::default();
        let (m, n) = (24, 20);
        let run = |auto: &mut Auto, k: usize| {
            let a = mat(m * k, 0.0, 1);
            let b = mat(k * n, 0.0, 2);
            let mut c = vec![0.0; m * n];
            auto.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c, m);
        };
        // k = 16 settles on "slow on large k" (the other sleeps).
        while auto.native_pick(1, m, n, 16).1 {
            run(&mut auto, 16);
        }
        assert_eq!(auto.native_choice(1, m, n, 16).unwrap().0, "slow on large k");
        // k = 20 is one half octave away (k = 64 would be four).
        let before = small_k.calls.load(Relaxed);
        if isolated {
            assert!(auto.native_pick(1, m, n, 20).1, "tries");
        } else {
            assert_eq!(auto.native_pick(1, m, n, 20), (1, false));
            for _ in 0..TRIES {
                run(&mut auto, 20);
            }
            assert_eq!(small_k.calls.load(Relaxed), before, "the slow library is not tried");
            assert_eq!(auto.native_choice(1, m, n, 20).unwrap().0, "slow on large k");
        }
        // A class too far away tries both.
        assert!(auto.native_pick(1, m, n, 64).1);
    }
}

/// A native path that sleeps a fixed time.
struct Fixed(&'static str, u64);
impl ozaki::auto::NativeGemm for Fixed {
    fn name(&self) -> String {
        self.0.into()
    }
    fn gemm(&self, threads: usize, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize) {
        std::thread::sleep(std::time::Duration::from_micros(self.1));
        ozaki::auto::DgemmCrate.gemm(threads, m, n, k, a, lda, b, ldb, c, ldc);
    }
}

/// After the trials, the library of the previous call is kept while it is
/// within `STICKY` of the fastest, and dropped when it is further. The 8th and
/// 9th calls retime the other library only within `RETIME_WITHIN`.
#[test]
fn the_previous_library_is_kept_within_sticky() {
    use std::sync::Arc;
    // 20 ms against 21 ms (5% apart): the last one tried, 21 ms, is kept, and
    // the other is retimed. 20 ms against 40 ms: the faster one, no retime.
    for (second, kept, retimed) in [(21_000, 1, true), (40_000, 0, false)] {
        let mut auto = Auto::new();
        auto.add_native(Arc::new(Fixed("first", 20_000)));
        auto.add_native(Arc::new(Fixed("second", second)));
        let (m, n, k) = (8, 8, 8);
        let a = mat(m * k, 0.0, 1);
        let b = mat(k * n, 0.0, 2);
        let mut c = vec![0.0; m * n];
        // A target Ozaki cannot meet: the sleeping libraries would otherwise make
        // Ozaki look faster on this tiny product.
        let policy = Policy { tol: Tol::Value(1e-30), ..Policy::default() };
        while auto.native_pick(1, m, n, k).1 {
            auto.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c, m);
        }
        assert_eq!(auto.native_pick(1, m, n, k), (kept, false), "second = {second} us");
        while auto.shape_calls(1, m, n, k) < 7 {
            assert_ne!(auto.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c, m).reason, Reason::Retime);
        }
        for _ in 0..2 {
            assert_eq!(auto.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c, m).reason == Reason::Retime, retimed);
        }
    }
}

/// A nonzero line whose sum of squares underflows (or overflows) has no usable
/// norm exponent: the automatic path goes native instead of treating it as zero.
#[test]
fn unusable_line_norms_go_native() {
    if !amx::available() {
        return;
    }
    let mut auto = Auto::new();
    let (m, n, k) = (1, 1, 64);
    for x in [1e-200, 1e200] {
        let (a, b) = (vec![x; m * k], vec![1.0; k * n]);
        let mut c = vec![0.0; m * n];
        let d = auto.dgemm(&no_cost(), m, n, k, &a, m, &b, k, &mut c, m);
        assert!(matches!(d.path, Path::Native), "x={x:e}: {d:?}");
        assert_eq!(d.reason, Reason::AccuracyOutOfReach);
        assert!((c[0] - 64.0 * x).abs() <= 1e-14 * 64.0 * x, "x={x:e}: {}", c[0]);
    }
}

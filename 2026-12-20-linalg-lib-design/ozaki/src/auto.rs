//! Automatic choice between native FP64 GEMM and Ozaki-II, and of the number of
//! moduli N, from a required componentwise accuracy.
//!
//! **Error bound of Ozaki-II** (this implementation). With the row / column
//! exponents c_i, d_j (||A_i||_2 <= 2^{c_i}, ||B_j||_2 <= 2^{d_j}) and e = e(N),
//! the scaled inputs are truncated with absolute error below 2^{c_i - e} and
//! 2^{d_j - e}; the INT8 products and the CRT are exact; the final conversion to
//! f64 adds at most 2^-51 relative. Hence
//!
//!   |fl(C)_ij - (AB)_ij| <= 2^{-e} G_ij + 2^-51 (|A||B|)_ij,
//!   G_ij = 2^{c_i} ||B_j||_1 + 2^{d_j} ||A_i||_1.
//!
//! **Lower bound of |A||B|.** Scale |A| per row and |B| per column by powers of
//! two, round toward zero, and multiply on AMX. Every quantity is nonnegative
//! and the roundings only shrink it, so the product L_ij <= (|A||B|)_ij. Two
//! variants, by the exponent range of the input:
//! - narrow: 7-bit integers (row / column maximum in [64, 128)), INT8 product,
//!   exact in int32 for k < 2^17; about one modulus of the Ozaki GEMM;
//! - wide: BF16 (8 significant bits, FP32 exponent range), FP32 product, with a
//!   factor (1 - k 2^-24) for the FP32 roundings (see `bf16_bound`). Every entry
//!   keeps its leading bits, so the ratio below is within ~1% of the exact one.
//!
//! With r = min_ij L_ij / G_ij, choosing N such that 2^{-e(N)} / r + 2^-51 <= tol
//! guarantees |fl(C) - AB| <= tol (|A||B|) componentwise. Native FP64 guarantees
//! gamma_k = k u / (1 - k u), u = 2^-53, which is the default target. Inputs
//! with a wide exponent range inside a row make L_ij / G_ij small (an entry of
//! |A||B| far below ||A_i|| ||B_j||), require more moduli, and fall back to native
//! when N = 16 is not enough.

use crate::amx;
use crate::ozaki::{self, Config, Crt, Ozaki, MAX_MODULI};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::time::Instant;

/// The native FP64 path: C = A * B, column-major with leading dimensions.
/// `DgemmCrate` by default; `crate::cblas::Cblas` plugs in MKL, OpenBLAS or BLIS.
pub trait NativeGemm: Send + Sync {
    fn name(&self) -> String;
    #[allow(clippy::too_many_arguments)]
    fn gemm(&self, threads: usize, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize);
}

/// The dgemm crate of this experiment.
pub struct DgemmCrate;

impl NativeGemm for DgemmCrate {
    fn name(&self) -> String {
        "dgemm crate".into()
    }
    fn gemm(&self, threads: usize, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize) {
        use dgemm::{Config as DConfig, MatMut, MatRef, gemm};
        if m > 0 && n > 0 {
            gemm(&DConfig::auto().threads(threads), 1.0, MatRef::col_major(a, m, k, lda), MatRef::col_major(b, k, n, ldb), 0.0, MatMut::col_major(c, m, n, ldc));
        }
    }
}

const U: f64 = f64::EPSILON / 2.0; // 2^-53

/// Required componentwise accuracy: |C - AB|_ij <= tol * (|A||B|)_ij.
#[derive(Clone, Copy, Debug)]
pub enum Tol {
    /// The a-priori bound of native FP64 dot products, gamma_k = k u / (1 - k u).
    NativeBound,
    Value(f64),
}

impl Tol {
    pub fn value(self, k: usize) -> f64 {
        match self {
            Tol::NativeBound => {
                let ku = k as f64 * U;
                ku / (1.0 - ku)
            }
            Tol::Value(t) => t,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Policy {
    pub tol: Tol,
    pub threads: usize,
    /// Fall back to native FP64 when the cost model predicts it is faster.
    /// Off: use Ozaki whenever the accuracy allows (for experiments).
    pub cost_model: bool,
}

impl Default for Policy {
    fn default() -> Self {
        Self { tol: Tol::NativeBound, threads: 1, cost_model: true }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Path {
    Native,
    Ozaki { moduli: usize },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    /// Ozaki meets the accuracy and is predicted faster.
    Ozaki,
    /// Predicted slower than native even with the fewest moduli that could work.
    TooSmall,
    /// Needs more than 16 moduli (or some (|A||B|)_ij has no positive lower bound).
    AccuracyOutOfReach,
    /// Meets the accuracy, but the required N is predicted slower than native.
    SlowerAtRequiredN,
    /// k >= 2^17, no AMX, or an empty product.
    Unsupported,
    /// The path `decide` did not choose, run on the 8th, 16th, 32nd, ... call of
    /// the shape class to time it again (see `Auto::dgemm`). An Ozaki retime uses
    /// the N that meets tol.
    Retime,
}

#[derive(Clone, Copy, Debug)]
pub struct Decision {
    pub path: Path,
    pub reason: Reason,
    /// The target tol.
    pub tol: f64,
    /// Guaranteed componentwise bound of the chosen path (gamma_k for native).
    pub guaranteed: f64,
    /// min_ij L_ij / G_ij, if the bound was computed.
    pub ratio: Option<f64>,
    /// The sampled estimate of r from above, if the bound was skipped after it.
    pub ratio_upper: Option<f64>,
    /// Smallest N meeting tol, if any (also when native was chosen for speed).
    pub required_moduli: Option<usize>,
    /// Wall time spent on the bound (seconds), and its parts: line statistics
    /// and packing, AMX products with the min reduction.
    pub t_bound: f64,
    pub t_bound_parts: [f64; 2],
    /// Predicted times (seconds) of native and of Ozaki at the required N (at
    /// N_min for `TooSmall`), the bound excluded.
    pub predicted_native: f64,
    pub predicted_ozaki: Option<f64>,
}

/// Machine-specific time model (seconds), fitted to the measurements in README
/// (Xeon with AMX, shared VM). Per thread; `parallel_eff` for several threads.
/// The native figures are those of the dgemm crate; `Auto::calibrate_native`
/// measures them for another native path.
#[derive(Clone, Copy, Debug)]
pub struct CostModel {
    /// Native FP64 GFLOPS on one thread, and its parallel efficiency.
    pub native_gflops: f64,
    pub native_parallel_eff: f64,
    /// Effective INT8 rate inside the Ozaki main loop (tera ops per second).
    /// With the strip blocking it no longer falls with k (k is split into
    /// outer blocks whose B panels fit L2).
    pub int8_tops: f64,
    /// Prep per input element (m k + k n): fixed + per modulus (ns).
    pub prep_ns: (f64, f64),
    /// Reduce + CRT per output element: fixed + per modulus (ns).
    pub crt_ns: (f64, f64),
    /// Bound: per input element and per output element (ns), plus one INT8 GEMM.
    pub bound_ns: (f64, f64),
    pub parallel_eff: f64,
    /// Ozaki is chosen only if predicted faster than `margin` x native: the
    /// model is good to 10-20%, and on a near tie native is the safer choice.
    pub margin: f64,
}

impl Default for CostModel {
    fn default() -> Self {
        Self { native_gflops: 70.0, native_parallel_eff: 0.9, int8_tops: 2.6, prep_ns: (1.3, 0.15), crt_ns: (0.8, 0.25), bound_ns: (2.3, 1.0), parallel_eff: 0.9, margin: 0.9 }
    }
}

impl CostModel {
    fn par(&self, threads: usize) -> f64 {
        if threads <= 1 { 1.0 } else { threads as f64 * self.parallel_eff }
    }

    pub fn native(&self, m: usize, n: usize, k: usize, threads: usize) -> f64 {
        let par = if threads <= 1 { 1.0 } else { threads as f64 * self.native_parallel_eff };
        2.0 * (m * n * k) as f64 / (self.native_gflops * 1e9) / par
    }

    pub fn ozaki(&self, nm: usize, m: usize, n: usize, k: usize, threads: usize) -> f64 {
        self.ozaki_parts(nm, m, n, k, threads).iter().sum()
    }

    /// The parts of `ozaki`: prep, INT8 GEMM, reduce + CRT.
    pub fn ozaki_parts(&self, nm: usize, m: usize, n: usize, k: usize, threads: usize) -> [f64; 3] {
        let (inp, out, ops) = ((m * k + k * n) as f64, (m * n) as f64, 2.0 * (m * n * k) as f64);
        let nm = nm as f64;
        let p = self.par(threads);
        [inp * (self.prep_ns.0 + self.prep_ns.1 * nm) * 1e-9 / p, nm * ops / (self.int8_tops * 1e12) / p, out * (self.crt_ns.0 + self.crt_ns.1 * nm) * 1e-9 / p]
    }

    pub fn bound(&self, m: usize, n: usize, k: usize, threads: usize) -> f64 {
        let (inp, out, ops) = ((m * k + k * n) as f64, (m * n) as f64, 2.0 * (m * n * k) as f64);
        (inp * self.bound_ns.0 * 1e-9 + out * self.bound_ns.1 * 1e-9 + ops / (self.int8_tops * 1e12)) / self.par(threads)
    }
}

/// e(N) for N = 1..=16 (index N - 1). Computed once: building the 16 CRT
/// tables on every `decide` cost about 14 us, 12% of a 4-thread n = 256 product.
fn exponents() -> [i32; MAX_MODULI] {
    static E: std::sync::OnceLock<[i32; MAX_MODULI]> = std::sync::OnceLock::new();
    *E.get_or_init(|| std::array::from_fn(|i| Crt::new(i + 1).e))
}

/// The exact ratio min_ij (|A||B|)_ij / G_ij (|A||B| by plain FP64 dot products,
/// O(mnk)): what the bounds estimate from below. For tests and diagnostics.
#[allow(clippy::too_many_arguments)]
pub fn exact_ratio(m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize) -> f64 {
    let row: Vec<_> = (0..m)
        .map(|i| {
            let (sq, n1) = (0..k).fold((0.0, 0.0), |(s, t), p| (s + a[i + p * lda] * a[i + p * lda], t + a[i + p * lda].abs()));
            ozaki::norm_exp(sq).map(|c| (ozaki::pow2(c), n1))
        })
        .collect();
    let mut best = f64::INFINITY;
    for j in 0..n {
        let col = &b[j * ldb..][..k];
        let Some(d) = ozaki::norm_exp(col.iter().map(|x| x * x).sum()) else { continue };
        let (z, y) = (ozaki::pow2(d), col.iter().map(|x| x.abs()).sum::<f64>());
        for (i, r) in row.iter().enumerate() {
            let Some((x, w)) = *r else { continue };
            let ab: f64 = (0..k).map(|p| (a[i + p * lda] * col[p]).abs()).sum();
            best = best.min(ab / (x * y + z * w));
        }
    }
    best
}

/// Scaling exponent e(N) of Ozaki with N moduli.
pub fn scale_exponent(nm: usize) -> i32 {
    exponents()[nm - 1]
}

/// Guaranteed componentwise bound of Ozaki with exponent e and ratio r.
fn ozaki_bound(e: i32, r: f64) -> f64 {
    ozaki::pow2(-e) / r + ozaki::pow2(-51)
}

/// Smallest N whose guaranteed bound is <= tol.
fn required_moduli(tol: f64, r: f64) -> Option<usize> {
    if !(r > 0.0) {
        return None;
    }
    exponents().iter().position(|&e| ozaki_bound(e, r) <= tol).map(|i| i + 1)
}

/// Shape class of a native call: the thread count and each of m, n, k rounded
/// to a half octave (factors of sqrt 2).
type Class = (usize, [i32; 3]);

fn class(threads: usize, m: usize, n: usize, k: usize) -> Class {
    let h = |x: usize| (2.0 * (x.max(1) as f64).log2()).round() as i32;
    (threads, [h(m), h(n), h(k)])
}

/// Calls timed in one shape class: per native library, the best seconds per flop
/// and the number of calls; for Ozaki, the best measured / predicted time and the
/// number of calls.
#[derive(Clone, Default)]
struct Seen {
    best: Vec<f64>,
    calls: Vec<u32>,
    oz: f64,
    oz_calls: u32,
    /// Calls of `Auto::dgemm` in the class.
    total: u32,
    /// The path the current retime runs (see `Auto::dgemm`).
    retime: Option<Retime>,
}

/// A class pools the native timings of the classes of the same thread count
/// within this many half octaves in each of m, n, k (see `Auto::evidence`).
pub const NEIGHBOR_RADIUS: i32 = 2;
/// The library of the previous native call is kept while its time per flop is
/// within this factor of the fastest (see `Auto::native_pick`).
pub const STICKY: f64 = 1.1;
/// A retime runs another native library only if its time per flop is within
/// this factor of the fastest.
pub const RETIME_WITHIN: f64 = 1.3;

/// What a retime runs: Ozaki, or one native library.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Retime {
    Ozaki,
    Lib(usize),
}

/// Timed calls per native library (and of Ozaki) in a shape class before the
/// timings are used. One call alone was not enough on the shared VM: the first
/// call after switching libraries also pays for the previous library's threads
/// still spinning, and a cold first call made a class look slow for good.
pub const TRIES: u32 = 2;

#[derive(Default)]
pub struct Auto {
    oz: Ozaki,
    pub model: CostModel,
    /// The native libraries; empty is `DgemmCrate` alone.
    natives: Vec<Arc<dyn NativeGemm>>,
    /// Native calls timed per shape class (see `native_gemm`).
    seen: HashMap<Class, Seen>,
    /// Each shape class uses its own timings only, not its neighbours' (the
    /// behaviour before `NEIGHBOR_RADIUS`; for comparison).
    pub isolated_classes: bool,
    /// The library of the last native call.
    last_lib: Option<usize>,
    /// Calls of `dgemm` so far that tried a native library (`native_pick`) and
    /// that retimed the other path (`Reason::Retime`).
    pub trial_calls: u64,
    pub retime_calls: u64,
    /// Exponents from the last bound, handed to Ozaki.
    exps: Option<(Vec<Option<i32>>, Vec<Option<i32>>)>,
    /// Whether the last bound was the BF16 one (wide exponent range).
    pub bf16_bound: bool,
    /// Packed 7-bit operands of the bound, kept between calls (allocating and
    /// first-touching them costs as much as filling them).
    buf: [Option<amx::Aligned<i8>>; 2],
}

impl Auto {
    pub fn new() -> Self {
        Self::default()
    }

    /// Uses `f` alone for the native path. The cost model keeps its figures: call
    /// `calibrate_native` (or set `model`) so that the choice compares against `f`
    /// until calls of each shape have been timed.
    pub fn set_native(&mut self, f: Arc<dyn NativeGemm>) {
        self.natives = vec![f];
        self.seen.clear();
    }

    /// Adds `f` to the native libraries. With several, each shape class (threads
    /// and m, n, k to a half octave) tries every library `TRIES` times on the
    /// caller's own calls, counting its neighbours' calls (`evidence`), then
    /// keeps the fastest, or the previous call's library if within `STICKY`
    /// (see `native_pick`).
    pub fn add_native(&mut self, f: Arc<dyn NativeGemm>) {
        self.natives.push(f);
        self.seen.clear();
    }

    /// The native libraries' names, joined with " / ".
    pub fn native_name(&self) -> String {
        if self.natives.is_empty() {
            return DgemmCrate.name();
        }
        self.natives.iter().map(|f| f.name()).collect::<Vec<_>>().join(" / ")
    }

    #[allow(clippy::too_many_arguments)]
    fn gemm_with(&self, lib: usize, threads: usize, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize) {
        match self.natives.get(lib) {
            Some(f) => f.gemm(threads, m, n, k, a, lda, b, ldb, c, ldc),
            None => DgemmCrate.gemm(threads, m, n, k, a, lda, b, ldb, c, ldc),
        }
    }

    fn seen_mut(&mut self, threads: usize, m: usize, n: usize, k: usize) -> &mut Seen {
        let libs = self.natives.len().max(1);
        self.seen.entry(class(threads, m, n, k)).or_insert_with(|| Seen { best: vec![f64::INFINITY; libs], calls: vec![0; libs], oz: f64::INFINITY, oz_calls: 0, total: 0, retime: None })
    }

    /// Native timings for a class, per library (best seconds per flop, calls):
    /// the class's own once it has `TRIES` calls of that library, else pooled
    /// with every class of the same thread count within `NEIGHBOR_RADIUS` half
    /// octaves in each dimension (sum of calls, best time). Trials cost most
    /// where shapes drift: the trailing updates of a blocked LU fall into a new
    /// class every few steps, and each class sees a few calls per factorization.
    /// Deciding which libraries a class tries when it is created did not help
    /// there: in the first pass no class had finished its trials when the next
    /// one began.
    fn evidence(&self, key: Class) -> (Vec<f64>, Vec<u32>) {
        let libs = self.natives.len().max(1);
        let own = self.seen.get(&key);
        let mut best = own.map_or_else(|| vec![f64::INFINITY; libs], |s| s.best.clone());
        let mut calls = own.map_or_else(|| vec![0; libs], |s| s.calls.clone());
        if self.isolated_classes {
            return (best, calls);
        }
        let mine: Vec<bool> = calls.iter().map(|&c| c >= TRIES).collect();
        for (c, s) in &self.seen {
            if *c == key || c.0 != key.0 || (0..3).any(|i| (c.1[i] - key.1[i]).abs() > NEIGHBOR_RADIUS) {
                continue;
            }
            for i in (0..libs).filter(|&i| !mine[i]) {
                best[i] = best[i].min(s.best[i]);
                calls[i] = calls[i].saturating_add(s.calls[i]);
            }
        }
        (best, calls)
    }

    /// The library `native_gemm` uses next for this shape, and whether that call
    /// is still a trial: the least-tried library until each has had
    /// `TRIES` timed calls in the shape's class, then the fastest seen.
    pub fn native_pick(&self, threads: usize, m: usize, n: usize, k: usize) -> (usize, bool) {
        let libs = self.natives.len().max(1);
        let (best, calls) = self.evidence(class(threads, m, n, k));
        // Each library's trials run back to back: the first call after a switch
        // also pays for the previous library's threads (OpenBLAS's spin for about
        // 0.1 s after a call), the second one does not.
        if libs > 1 {
            let open = |i: usize| calls[i] < TRIES;
            if let Some(i) = (0..libs).find(|&i| open(i) && calls[i] > 0) {
                return (i, true);
            }
            if let Some(i) = (0..libs).find(|&i| open(i)) {
                return (i, true);
            }
        }
        let fastest = best.iter().enumerate().min_by(|x, y| x.1.total_cmp(y.1)).unwrap().0;
        // Switching costs the same spin on every switch, not only in the trials:
        // in a blocked LU on 4 threads, neighbouring classes that settled on
        // different libraries within noise of each other made consecutive calls
        // alternate, and the factorization ran 1.34x the per-shape best.
        match self.last_lib {
            Some(l) if l < libs && best[l] <= STICKY * best[fastest] => (l, false),
            _ => (fastest, false),
        }
    }

    /// The native library this shape class has settled on, with its best time
    /// per flop, once every library has been tried there.
    pub fn native_choice(&self, threads: usize, m: usize, n: usize, k: usize) -> Option<(String, f64)> {
        let (i, trial) = self.native_pick(threads, m, n, k);
        let (best, calls) = self.evidence(class(threads, m, n, k));
        if trial || calls.iter().any(|&c| c < TRIES) {
            return None;
        }
        let name = self.natives.get(i).map_or_else(|| DgemmCrate.name(), |f| f.name());
        Some((name, best[i]))
    }

    /// Predicted native time: the best time per flop seen in the shape class once
    /// every library has been tried there, else the cost model.
    pub fn predicted_native(&self, m: usize, n: usize, k: usize, threads: usize) -> f64 {
        match self.native_choice(threads, m, n, k) {
            Some((_, spf)) => spf * 2.0 * (m * n * k) as f64,
            None => self.model.native(m, n, k, threads),
        }
    }

    /// Predicted Ozaki time at N moduli (without the bound): the cost model, scaled
    /// by the best measured / predicted ratio of the shape class once Ozaki has run
    /// there `TRIES` times. Timing the native path alone made `decide` one-sided:
    /// on skinny shapes, where the model is optimistic about Ozaki (README), the
    /// measured native time then lost to the predicted Ozaki time, and n = 256 x
    /// 256 x 16384 on 4 threads went to Ozaki at less than half the native rate.
    pub fn predicted_ozaki(&self, nm: usize, m: usize, n: usize, k: usize, threads: usize) -> f64 {
        let t = self.model.ozaki(nm, m, n, k, threads);
        match self.seen.get(&class(threads, m, n, k)) {
            Some(s) if s.oz_calls >= TRIES => t * s.oz,
            _ => t,
        }
    }

    /// Runs the native path with the library `native_pick` gives, timing the call
    /// for its shape class. The cost model's native figures are square-matrix
    /// rates; the timings replace them in `decide` once a class has been tried
    /// by every library (on the skinny shapes in README, MKL ran 30-60% below
    /// its square rate, and the fastest library changed with the shape).
    #[allow(clippy::too_many_arguments)]
    pub fn native_gemm(&mut self, threads: usize, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize) {
        let (lib, _) = self.native_pick(threads, m, n, k);
        self.native_timed(lib, threads, m, n, k, a, lda, b, ldb, c, ldc);
    }

    /// Calls of `dgemm` so far in the shape class of (threads, m, n, k).
    pub fn shape_calls(&self, threads: usize, m: usize, n: usize, k: usize) -> u32 {
        self.seen.get(&class(threads, m, n, k)).map_or(0, |s| s.total)
    }

    #[allow(clippy::too_many_arguments)]
    fn native_timed(&mut self, lib: usize, threads: usize, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize) {
        let t = Instant::now();
        self.gemm_with(lib, threads, m, n, k, a, lda, b, ldb, c, ldc);
        let dt = t.elapsed().as_secs_f64();
        let flops = 2.0 * (m * n * k) as f64;
        if flops == 0.0 {
            return;
        }
        let s = self.seen_mut(threads, m, n, k);
        s.best[lib] = s.best[lib].min(dt / flops);
        s.calls[lib] = s.calls[lib].saturating_add(1);
        self.last_lib = Some(lib);
    }

    /// Measures each native library at n = 1024 on 1 and on `threads` threads
    /// (best time over at least 0.2 s after a warm-up, about 0.5 s per library)
    /// and sets `model.native_gflops` and `model.native_parallel_eff` from the
    /// fastest. Returns the two GFLOPS figures. Three runs (20 ms on 4 threads)
    /// were too few on a shared VM: the 4-thread figure came out anywhere between
    /// 240 and 295 GFLOPS.
    pub fn calibrate_native(&mut self, threads: usize) -> (f64, f64) {
        const N: usize = 1024;
        let mut x = 0x9e3779b97f4a7c15u64;
        let mut next = || {
            x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (x >> 11) as f64 / (1u64 << 53) as f64 - 0.5
        };
        let a: Vec<f64> = (0..N * N).map(|_| next()).collect();
        let b: Vec<f64> = (0..N * N).map(|_| next()).collect();
        let mut c = vec![0.0; N * N];
        let rate = |lib: usize, t: usize, c: &mut [f64]| {
            self.gemm_with(lib, t, N, N, N, &a, N, &b, N, c, N);
            let (start, mut best, mut reps) = (Instant::now(), f64::INFINITY, 0);
            while reps < 3 || start.elapsed().as_secs_f64() < 0.2 {
                let s = Instant::now();
                self.gemm_with(lib, t, N, N, N, &a, N, &b, N, c, N);
                best = best.min(s.elapsed().as_secs_f64());
                reps += 1;
            }
            2.0 * (N * N * N) as f64 / best / 1e9
        };
        let (mut g1, mut gt) = (0.0f64, 0.0f64);
        for lib in 0..self.natives.len().max(1) {
            let r1 = rate(lib, 1, &mut c);
            g1 = g1.max(r1);
            gt = gt.max(if threads > 1 { rate(lib, threads, &mut c) } else { r1 });
        }
        self.model.native_gflops = g1;
        if threads > 1 {
            self.model.native_parallel_eff = gt / (g1 * threads as f64);
        }
        (g1, gt)
    }

    /// Whether `decide` could choose Ozaki for this shape, from the shape alone
    /// (no data read): the first check of `decide` (the fewest moduli that could
    /// meet tol, with the cheaper bound, against `margin` x native). False when
    /// Ozaki cannot run (no AMX, k >= 2^17, empty); true without the cost model.
    /// A caller can skip `dgemm` (and its C = A * B form) for shapes that fail it.
    pub fn ozaki_possible(&self, policy: &Policy, m: usize, n: usize, k: usize) -> bool {
        if m == 0 || n == 0 || k == 0 || k >= (1 << 17) || !amx::available() {
            return false;
        }
        if !policy.cost_model {
            return true;
        }
        let threads = policy.threads.max(1);
        match required_moduli(policy.tol.value(k), 0.5) {
            None => false,
            Some(nmin) => self.predicted_ozaki(nmin, m, n, k, threads) + self.model.bound(m, n, k, threads) < self.model.margin * self.predicted_native(m, n, k, threads),
        }
    }

    /// Chooses the path for C = A * B (column-major) without computing C.
    #[allow(clippy::too_many_arguments)]
    pub fn decide(&mut self, policy: &Policy, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize) -> Decision {
        self.exps = None;
        self.bf16_bound = false;
        let tol = policy.tol.value(k);
        let threads = policy.threads.max(1);
        let native = Decision {
            path: Path::Native,
            reason: Reason::Unsupported,
            tol,
            guaranteed: Tol::NativeBound.value(k),
            ratio: None,
            ratio_upper: None,
            required_moduli: None,
            t_bound: 0.0,
            t_bound_parts: [0.0; 2],
            predicted_native: self.predicted_native(m, n, k, threads),
            predicted_ozaki: None,
        };
        if m == 0 || n == 0 || k == 0 || k >= (1 << 17) || !amx::available() {
            return native;
        }
        // The bound still to be paid: the INT8 one for narrow exponent ranges, the
        // BF16 one (twice as long) for wide ones.
        let t_bound_pred = self.model.bound(m, n, k, threads);
        let t0 = Instant::now();
        if policy.cost_model {
            // 1. r <= 1/2 always (L <= ||A_i||_2 ||B_j||_2 <= G / 2), so r = 1/2 gives
            // the fewest moduli that could possibly meet tol: if even that, with the
            // cheaper bound, is not faster than `margin` x native, go native without
            // reading the data.
            match required_moduli(tol, 0.5) {
                None => return Decision { reason: Reason::AccuracyOutOfReach, ..native },
                Some(nmin) => {
                    let t = self.predicted_ozaki(nmin, m, n, k, threads);
                    if t + t_bound_pred >= self.model.margin * native.predicted_native {
                        return Decision { reason: Reason::TooSmall, required_moduli: None, predicted_ozaki: Some(t), ..native };
                    }
                }
            }
            // 2. A 32 x 32 probe (~0.1 ms) for r from above and the exponent range,
            // before the line statistics. Those read all of A and B (memory-bound: 5 ms
            // of 58 at n = 2048 on 4 threads) and were paid on near ties only to pick
            // native: n = 2048 with phi = 2 against MKL ran at 0.88x that way, or at
            // 0.98x when the optimistic prediction went on to N = 16.
            let p = probe(m, n, k, a, lda, b, ldb);
            let early = Decision { ratio_upper: Some(p.r), t_bound: t0.elapsed().as_secs_f64(), ..native };
            match required_moduli(tol, p.r) {
                None => return Decision { reason: Reason::AccuracyOutOfReach, ..early },
                Some(nlo) => {
                    let t = self.predicted_ozaki(nlo, m, n, k, threads);
                    let tb = if p.wide { 2.0 * t_bound_pred } else { t_bound_pred };
                    if t + tb >= self.model.margin * native.predicted_native {
                        return Decision { reason: Reason::SlowerAtRequiredN, predicted_ozaki: Some(t), ..early };
                    }
                }
            }
        }
        let (ra, rb) = line_stats(m, n, k, a, lda, b, ldb, threads);
        if ra.iter().chain(&rb).any(|l| l.unusable) {
            // A line with 2-norm below 2^-480 (~1e-144) or above ~1e154: the norm
            // exponents (and so the bound) are not known. (Treating an underflowed
            // line as zero would let Ozaki truncate it to zero.)
            return Decision { reason: Reason::AccuracyOutOfReach, t_bound: t0.elapsed().as_secs_f64(), ..native };
        }
        if policy.cost_model && wide_range(&ra, &rb) {
            // Wide exponent range (beyond the probe's lines): the BF16 bound costs
            // twice the INT8 one and r is often small. A sharper estimate of r from
            // above first, from the rows where small ratios tend to be: if that needs
            // too many moduli (or more than 16), skip the bound.
            let r_up = sample_ratio(n, k, a, lda, b, ldb, threads, &ra, &rb);
            let t_bound = t0.elapsed().as_secs_f64();
            let early = Decision { ratio_upper: Some(r_up), t_bound, ..native };
            match required_moduli(tol, r_up) {
                None => return Decision { reason: Reason::AccuracyOutOfReach, ..early },
                Some(nlo) => {
                    // The BF16 bound is still to be paid here.
                    let t = self.predicted_ozaki(nlo, m, n, k, threads);
                    if t + 2.0 * t_bound_pred >= self.model.margin * native.predicted_native {
                        return Decision { reason: Reason::SlowerAtRequiredN, predicted_ozaki: Some(t), ..early };
                    }
                }
            }
        }
        let bound = lower_bound_ratio(m, n, k, a, lda, b, ldb, threads, &mut self.buf, ra, rb, t0);
        let (r, t_bound_parts) = (bound.r, bound.parts);
        self.bf16_bound = bound.bf16;
        self.exps = Some((bound.ea, bound.eb));
        let t_bound = t0.elapsed().as_secs_f64();
        let Some(nm) = required_moduli(tol, r) else {
            return Decision { reason: Reason::AccuracyOutOfReach, ratio: Some(r), t_bound, t_bound_parts, ..native };
        };
        // The bound is spent by now: only Ozaki itself competes with native.
        let t_oz = self.predicted_ozaki(nm, m, n, k, threads);
        let base = Decision { ratio: Some(r), required_moduli: Some(nm), t_bound, t_bound_parts, predicted_ozaki: Some(t_oz), ..native };
        if policy.cost_model && t_oz >= self.model.margin * native.predicted_native {
            return Decision { reason: Reason::SlowerAtRequiredN, ..base };
        }
        let e = Crt::new(nm).e;
        Decision { path: Path::Ozaki { moduli: nm }, reason: Reason::Ozaki, guaranteed: ozaki_bound(e, r), ..base }
    }

    /// C (m x n, column-major, ldc) = A * B with the path chosen by `decide`.
    #[allow(clippy::too_many_arguments)]
    ///
    /// Every call is timed for its shape class (`native_gemm`, `predicted_ozaki`).
    /// A path that lost on its timings would never be timed again, so one noisy
    /// pair of calls could decide a class for good (2048 x 2048 x 8192 on 4
    /// threads settled on native at 0.89x of the best library that way). On the
    /// 8th and 9th, 16th and 17th, 32nd and 33rd, ... calls of a class the other
    /// path runs instead (`Retime`): native when `decide` chose Ozaki; once the
    /// class has tried its libraries, Ozaki when it has been timed in the class
    /// and its prediction plus the bound is within 1.5x of native (computing the
    /// bound if `decide` stopped before it), otherwise the native library nearest
    /// the fastest if within `RETIME_WITHIN` of it. Two calls back to back, as in the trials (`native_pick`): a
    /// single retime after the other path was slowed by that path's threads, and
    /// Ozaki never won its retime. That is at most 2 (log2(calls) - 2) calls on
    /// the slower path.
    pub fn dgemm(&mut self, policy: &Policy, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize) -> Decision {
        let mut d = self.decide(policy, m, n, k, a, lda, b, ldb);
        let threads = policy.threads.max(1);
        let s = self.seen_mut(threads, m, n, k);
        s.total = s.total.saturating_add(1);
        let total = s.total;
        let mut lib = None;
        if policy.cost_model && d.reason != Reason::Unsupported && total >= 8 {
            let target = if total.is_power_of_two() {
                let (best, trial) = self.native_pick(threads, m, n, k);
                let s = &self.seen[&class(threads, m, n, k)];
                // Not while the class is still trying libraries: that split one
                // library's back-to-back trials, and an Ozaki retime there cost 2-4
                // native calls on small shapes. Ozaki only if timed calls made it
                // lose (a loss on the model alone has no noisy timing to correct)
                // and it, with the bound, could come within noise of native (the
                // bound used to be left out: 256 x 256 x 16384 retimed an Ozaki
                // that, bound included, took 2.6x).
                let t_bound = self.model.bound(m, n, k, threads);
                let target = match (d.path, d.predicted_ozaki) {
                    (Path::Ozaki { .. }, _) => Some(Retime::Lib(best)),
                    _ if trial => None,
                    (Path::Native, Some(t)) if s.oz_calls >= TRIES && t + t_bound < 1.5 * d.predicted_native => Some(Retime::Ozaki),
                    // The library nearest the fastest, if within noise of it (a
                    // retime of one 2x slower only paid for two slow calls and two
                    // switches: in a blocked LU, where many classes each see a few
                    // calls, retimes were 4-8 of every 31 calls).
                    _ if self.natives.len() > 1 => {
                        let (spf, _) = self.evidence(class(threads, m, n, k));
                        (0..self.natives.len()).filter(|&i| i != best && spf[i] < RETIME_WITHIN * spf[best]).min_by(|&i, &j| spf[i].total_cmp(&spf[j])).map(Retime::Lib)
                    }
                    _ => None,
                };
                self.seen_mut(threads, m, n, k).retime = target;
                target
            } else if (total - 1).is_power_of_two() {
                self.seen_mut(threads, m, n, k).retime.take()
            } else {
                None
            };
            match (target, d.path) {
                (Some(Retime::Lib(i)), _) => {
                    if matches!(d.path, Path::Ozaki { .. }) {
                        d = Decision { path: Path::Native, guaranteed: Tol::NativeBound.value(k), ..d };
                    }
                    d.reason = Reason::Retime;
                    lib = Some(i);
                }
                (Some(Retime::Ozaki), Path::Native) => match (d.required_moduli, d.ratio) {
                    (Some(nm), Some(r)) if self.exps.is_some() => {
                        d = Decision { path: Path::Ozaki { moduli: nm }, reason: Reason::Retime, guaranteed: ozaki_bound(Crt::new(nm).e, r), ..d };
                    }
                    // Native chosen before the bound (from the timings, the step-1
                    // check already fails): the bound is what an Ozaki call costs anyway.
                    _ => {
                        let d2 = self.decide(&Policy { cost_model: false, ..*policy }, m, n, k, a, lda, b, ldb);
                        if matches!(d2.path, Path::Ozaki { .. }) {
                            d = Decision { reason: Reason::Retime, predicted_native: d.predicted_native, ..d2 };
                        }
                    }
                },
                _ => {}
            }
        }
        self.retime_calls += (d.reason == Reason::Retime) as u64;
        match d.path {
            Path::Ozaki { moduli } => {
                let cfg = Config { moduli, threads, ..Default::default() };
                let exps = self.exps.as_ref().map(|(ea, eb)| (&ea[..], &eb[..]));
                let t = Instant::now();
                self.oz.dgemm_exps(&cfg, m, n, k, a, lda, b, ldb, c, ldc, exps);
                let ratio = t.elapsed().as_secs_f64() / self.model.ozaki(moduli, m, n, k, threads);
                let s = self.seen_mut(threads, m, n, k);
                s.oz = s.oz.min(ratio);
                s.oz_calls = s.oz_calls.saturating_add(1);
            }
            Path::Native => {
                let lib = lib.unwrap_or_else(|| {
                    let (lib, trial) = self.native_pick(threads, m, n, k);
                    self.trial_calls += trial as u64;
                    lib
                });
                self.native_timed(lib, threads, m, n, k, a, lda, b, ldb, c, ldc);
            }
        }
        d
    }
}

#[derive(Clone, Copy)]
struct SendPtr<T>(*mut T);
unsafe impl<T> Send for SendPtr<T> {}
unsafe impl<T> Sync for SendPtr<T> {}
impl<T> SendPtr<T> {
    fn get(self) -> *mut T {
        self.0
    }
}

/// Runs f(task) for task in 0..tasks on `threads` threads.
fn par_for(threads: usize, tasks: usize, f: impl Fn(usize) + Sync) {
    let next = AtomicUsize::new(0);
    let work = || {
        loop {
            let t = next.fetch_add(1, Relaxed);
            if t >= tasks {
                break;
            }
            f(t);
        }
    };
    std::thread::scope(|s| {
        for _ in 1..threads.min(tasks.max(1)) {
            s.spawn(work);
        }
        work();
    });
}

/// floor(log2 x) for a normal positive x.
fn floor_log2(x: f64) -> i32 {
    ((x.to_bits() >> 52) & 0x7ff) as i32 - 1023
}

/// Result of `lower_bound_ratio`: r, the time of its parts, the exponents for
/// the Ozaki scaling, and whether the BF16 bound was used.
struct Bound {
    r: f64,
    parts: [f64; 2],
    ea: Vec<Option<i32>>,
    eb: Vec<Option<i32>>,
    bf16: bool,
}

/// Per row / column data of the bound.
#[derive(Clone, Copy, Default)]
struct Line {
    /// ||.||_2 <= 2^c, None for a zero line (or an unusable one).
    c: Option<i32>,
    /// A nonzero line whose sum of squares under- or overflowed
    /// (`ozaki::sq_usable`): its exponent is unknown, so `decide` goes native.
    unusable: bool,
    /// ||.||_1 (rounded up by a relative margin).
    norm1: f64,
    /// 2^-u of the scalings 2^u of |x|: [0] for the INT8 bound (see `to_i7`),
    /// [1] for the BF16 bound (maximum in [1, 2)).
    unscale: [f64; 2],
    /// floor(log2 max |x|) minus the mean binary exponent: the exponent range.
    spread: i32,
}

/// The BF16 bound is used when some line has a wider exponent spread than this;
/// for narrower ranges the 7-bit INT8 bound already keeps the entries that
/// matter (within a few percent of the exact ratio) at half the AMX cost.
const SPREAD_MAX: i32 = 4;

/// 7-bit lower bound of |x|, scaled so that the line maximum lands in [64, 128),
/// truncated: keeps the dominant entries, drops those below max / 128. Never
/// exceeds |x| 2^u, so the INT8 product is a lower bound of |A||B|.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn to_i7(h: &[f64], out: &mut [i8]) {
    for (o, &x) in out.iter_mut().zip(h) {
        *o = unsafe { x.abs().min(127.0).to_int_unchecked::<i32>() } as i8;
    }
}

/// Per-row accumulators of a column-major A: sums of squares and of |x|, max |x|,
/// sum of biased exponents and count of nonzeros.
struct ColStats {
    sq: Vec<f64>,
    n1: Vec<f64>,
    mx: Vec<f64>,
    esum: Vec<i64>,
    nz: Vec<i64>,
}

impl ColStats {
    fn new(m: usize) -> Self {
        Self { sq: vec![0.0; m], n1: vec![0.0; m], mx: vec![0.0; m], esum: vec![0; m], nz: vec![0; m] }
    }

    /// Adds one column (contiguous), vectorized across rows.
    #[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
    unsafe fn add(&mut self, col: &[f64]) {
        let m = col.len();
        let (sq, n1, mx, es, nz) = (&mut self.sq[..m], &mut self.n1[..m], &mut self.mx[..m], &mut self.esum[..m], &mut self.nz[..m]);
        for i in 0..m {
            let x = col[i];
            sq[i] += x * x;
            let x = x.abs();
            n1[i] += x;
            mx[i] = if x > mx[i] { x } else { mx[i] };
            // Biased exponent (0 for x = 0): integer adds only.
            let e = (x.to_bits() >> 52) as i64;
            es[i] += e;
            nz[i] += (e != 0) as i64;
        }
    }
}

/// The same for one column: two zmm accumulators per quantity (16 independent
/// partial sums), written with intrinsics because LLVM's SLP vectorizer splits the
/// strict FP sums of the autovectorizable version into lanes.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn stats_col(col: &[f64]) -> (f64, f64, f64, i64, i64) {
    unsafe {
        use std::arch::x86_64::*;
        let p = col.as_ptr();
        let z = _mm512_setzero_pd();
        let zi = _mm512_setzero_si512();
        let (mut sq, mut n1, mut mx, mut es, mut nz) = ([z; 2], [z; 2], [z; 2], [zi; 2], [zi; 2]);
        let main = col.len() / 16 * 16;
        let mut i = 0;
        while i < main {
            for h in 0..2 {
                let x = _mm512_loadu_pd(p.add(i + 8 * h));
                sq[h] = _mm512_fmadd_pd(x, x, sq[h]);
                let a = _mm512_abs_pd(x);
                n1[h] = _mm512_add_pd(n1[h], a);
                mx[h] = _mm512_max_pd(mx[h], a);
                let e = _mm512_srli_epi64::<52>(_mm512_castpd_si512(a));
                es[h] = _mm512_add_epi64(es[h], e);
                let k = _mm512_test_epi64_mask(e, e);
                nz[h] = _mm512_mask_sub_epi64(nz[h], k, nz[h], _mm512_set1_epi64(-1));
            }
            i += 16;
        }
        let mut q1 = _mm512_reduce_add_pd(_mm512_add_pd(sq[0], sq[1]));
        let mut s1 = _mm512_reduce_add_pd(_mm512_add_pd(n1[0], n1[1]));
        let mut m1 = _mm512_reduce_max_pd(_mm512_max_pd(mx[0], mx[1]));
        let mut e1 = _mm512_reduce_add_epi64(_mm512_add_epi64(es[0], es[1]));
        let mut z1 = _mm512_reduce_add_epi64(_mm512_add_epi64(nz[0], nz[1]));
        for &x in &col[main..] {
            q1 += x * x;
            let x = x.abs();
            s1 += x;
            m1 = m1.max(x);
            let e = (x.to_bits() >> 52) as i64;
            e1 += e;
            z1 += (e != 0) as i64;
        }
        (q1, s1, m1, e1, z1)
    }
}

/// Line data from its sums: squares, absolute values, max, binary exponents.
fn line_from(k: usize, sq: f64, n1: f64, mx: f64, esum: i64, cnt: i64) -> Line {
    if mx > 0.0 && !ozaki::sq_usable(sq) {
        return Line { unusable: true, ..Line::default() };
    }
    let Some(c) = ozaki::norm_exp(sq) else { return Line::default() };
    // esum: sum of biased exponents of the nonzero entries (subnormals count as 0,
    // which only shifts the spread that selects the bound).
    let mean = (esum as f64 / cnt.max(1) as f64).round() as i32 - 1023;
    let u = [6 - floor_log2(mx), -floor_log2(mx)];
    Line { c: Some(c), unusable: false, norm1: n1 * (1.0 + 2.0 * k as f64 * U), unscale: u.map(|v| ozaki::pow2(-v)), spread: floor_log2(mx) - mean }
}

/// min_ij L_ij / G_ij (see the module doc), rounded down; 0 if some L_ij = 0
/// with G_ij > 0. Zero rows / columns are skipped (their products are exact).
#[allow(clippy::too_many_arguments)]
/// min(best, min_j L_ij / G_ij) over the 32 columns of one INT8 tile row, with
/// row = (2^{c_i}, ||A_i||_1, unscale_i) and column arrays (||B_j||_1, 2^{d_j},
/// unscale_j) from column `j0` on. NaN ratios (zero or padding columns) are
/// skipped: `vminpd` returns its second operand when either is NaN.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn tile_row_min(t: *const i32, row: [f64; 3], col: &[&[f64]; 3], j0: usize, best: f64) -> f64 {
    use std::arch::x86_64::*;
    unsafe {
        let [x, wn, ua] = row.map(|v| _mm512_set1_pd(v));
        let mut acc = _mm512_set1_pd(best);
        for q in 0..4 {
            let at = |c: usize| _mm512_loadu_pd(col[c].as_ptr().add(j0 + 8 * q));
            let p = _mm512_cvtepi32_pd(_mm256_loadu_si256(t.add(8 * q) as *const __m256i));
            let l = _mm512_mul_pd(_mm512_mul_pd(p, ua), at(2));
            let g = _mm512_fmadd_pd(x, at(0), _mm512_mul_pd(at(1), wn));
            acc = _mm512_min_pd(_mm512_div_pd(l, g), acc);
        }
        _mm512_reduce_min_pd(acc)
    }
}

/// Whether some row of A or column of B has an exponent spread above
/// `SPREAD_MAX` (then the BF16 bound is used).
fn wide_range(ra: &[Line], rb: &[Line]) -> bool {
    ra.iter().chain(rb).any(|l| l.c.is_some() && l.spread > SPREAD_MAX)
}

/// Result of `probe`: an estimate of r from above, and whether a probed line has
/// a wide exponent range (then the BF16 bound would be used).
struct Probe {
    r: f64,
    wide: bool,
}

/// Rows and columns of `probe`.
const PROBE: usize = 32;

/// A cheap estimate of r from above and of the exponent range, from 32 rows of A
/// (4 groups of 8 consecutive rows: one cache line per column of A and group)
/// and 32 evenly spaced columns of B, with |A||B| of the 32 x 32 block in plain
/// FP64: 32^2 k multiply-adds, ~0.1 ms at n = 2048 on one thread. The minimum
/// over a subset is at least the true r, up to FP64 rounding. Like
/// `sample_ratio`, it only decides to go native: a wrong estimate costs speed,
/// never accuracy.
fn probe(m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize) -> Probe {
    let rows: Vec<usize> = if m <= PROBE {
        (0..m).collect()
    } else {
        (0..4)
            .flat_map(|g| {
                let s = ((g * m / 4) / 8 * 8).min(m - 8);
                s..s + 8
            })
            .collect()
    };
    let cols: Vec<usize> = if n <= PROBE { (0..n).collect() } else { (0..PROBE).map(|t| t * n / PROBE).collect() };
    let nr = rows.len();
    // |A| of the probed rows, by column of A (k x 32, padded with zero rows):
    // the fixed width keeps the 32 sums below in registers (with a run-time
    // width they went through memory, and the probe took 1 ms at n = 2048).
    let mut ab = vec![[0.0; PROBE]; k];
    let mut st = vec![(0.0, 0.0, 0.0f64, 0i64, 0i64); nr];
    // Each column of A is a new page and DRAM miss; without prefetching 16 columns
    // ahead, these misses hardly overlapped (1-1.6 ms at n = 2048).
    const AHEAD: usize = 16;
    for p in 0..k {
        if p + AHEAD < k {
            for g in rows.chunks(8) {
                unsafe { std::arch::x86_64::_mm_prefetch::<{ std::arch::x86_64::_MM_HINT_T0 }>(a.as_ptr().add((p + AHEAD) * lda + g[0]) as *const i8) };
            }
        }
        let col = &a[p * lda..];
        for (s, &i) in rows.iter().enumerate() {
            let x = col[i];
            let e = (x.abs().to_bits() >> 52) as i64;
            let t = &mut st[s];
            t.0 += x * x;
            t.1 += x.abs();
            t.2 = t.2.max(x.abs());
            t.3 += e;
            t.4 += (e != 0) as i64;
            ab[p][s] = x.abs();
        }
    }
    let ra: Vec<Line> = st.iter().map(|&(sq, n1, mx, es, c)| line_from(k, sq, n1, mx, es, c)).collect();
    let mut r = f64::INFINITY;
    let mut wide = ra.iter().any(|l| l.c.is_some() && l.spread > SPREAD_MAX);
    for &j in &cols {
        let col = &b[j * ldb..][..k];
        let (sq, n1, mx, es, c) = unsafe { stats_col(col) };
        let lb = line_from(k, sq, n1, mx, es, c);
        let Some(d) = lb.c else { continue };
        wide |= lb.spread > SPREAD_MAX;
        let mut acc = [0.0; PROBE];
        for (row, &x) in ab.iter().zip(col) {
            let x = x.abs();
            for (s, &y) in acc.iter_mut().zip(row) {
                *s += y * x;
            }
        }
        for (l, &v) in ra.iter().zip(&acc) {
            if let Some(c) = l.c {
                r = r.min(v / (ozaki::pow2(c) * lb.norm1 + ozaki::pow2(d) * l.norm1));
            }
        }
    }
    Probe { r, wide }
}

/// Rows of A sampled by `sample_ratio`.
const SAMPLE_ROWS: usize = 32;

/// An estimate of r from above: min (|A||B|)_ij / G_ij over a sample of rows
/// (all columns), with |A||B| in plain FP64. Not rigorous (FP64 rounding, and a
/// sample), and not needed to be: it only decides to skip the bound and go
/// native. The sample takes the rows whose G is most dominated by one large
/// entry (smallest ||A_i||_1 / 2^{c_i}), where the smallest ratios tend to be.
/// Costs 32 / m of an FP64 GEMM, at about half the native rate (n = 2048, one
/// thread: 8-10 ms; a standalone run of the kernel reaches 30-36 GFLOPS).
#[allow(clippy::too_many_arguments)]
fn sample_ratio(n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, threads: usize, ra: &[Line], rb: &[Line]) -> f64 {
    let mut rows: Vec<(f64, usize)> = ra.iter().enumerate().filter_map(|(i, l)| l.c.map(|c| (l.norm1 / ozaki::pow2(c), i))).collect();
    rows.sort_by(|x, y| x.0.total_cmp(&y.0));
    rows.truncate(SAMPLE_ROWS);
    if rows.is_empty() {
        return f64::INFINITY;
    }
    // |A_i| of the sampled rows, row-major, padded to 4 rows.
    let ns = rows.len().div_ceil(4) * 4;
    let mut abs_rows = vec![0.0; ns * k];
    // Column by column: row by row would touch every column's page 32 times
    // over (TLB misses dominated: 13 ms at n = 2048).
    for p in 0..k {
        let col = &a[p * lda..];
        for (s, &(_, i)) in rows.iter().enumerate() {
            abs_rows[s * k + p] = col[i].abs();
        }
    }
    let row_g: Vec<(f64, f64)> = rows.iter().map(|&(_, i)| (ozaki::pow2(ra[i].c.unwrap()), ra[i].norm1)).collect();
    let np = n.div_ceil(32);
    let mins: Vec<std::sync::Mutex<f64>> = (0..np).map(|_| std::sync::Mutex::new(f64::INFINITY)).collect();
    par_for(threads, np, |cp| {
        let mut best = f64::INFINITY;
        // Sums for the task's 32 columns x the sampled rows, over k in chunks
        // of KC so that the rows' chunk (32 x KC x 8 B = 64 KiB) stays near L1
        // (whole rows from L2 made this L2-bandwidth bound). k is padded to a
        // multiple of 8 with zero rows (`abs_rows`) and a scalar tail for B.
        const KC: usize = 256;
        let (j0, j1) = (cp * 32, (cp * 32 + 32).min(n));
        let mut acc = vec![[[[0.0; 8]; 4]; 4]; 8 * (ns / 4)];
        let mut cbuf = vec![0.0; 4 * KC];
        let k8 = k / 8 * 8;
        for p0 in (0..k8).step_by(KC) {
            let len = KC.min(k8 - p0);
            for (g, jq) in (j0..j1).step_by(4).enumerate() {
                // Columns past n repeat the last one (their results are ignored).
                // |B| of the 4 columns' chunk, once for all sampled rows.
                for u in 0..4 {
                    let src = &b[(jq + u).min(j1 - 1) * ldb + p0..][..len];
                    for (d, x) in cbuf[u * KC..][..len].iter_mut().zip(src) {
                        *d = x.abs();
                    }
                }
                let cols: [&[f64]; 4] = std::array::from_fn(|u| &cbuf[u * KC..][..len]);
                for s0 in (0..ns).step_by(4) {
                    unsafe { dots4x4(&abs_rows[s0 * k + p0..], k, cols, &mut acc[g * (ns / 4) + s0 / 4]) };
                }
            }
        }
        for (g, jq) in (j0..j1).step_by(4).enumerate() {
            for s0 in (0..ns).step_by(4) {
                for (t, acc) in acc[g * (ns / 4) + s0 / 4].iter().enumerate().take(rows.len().saturating_sub(s0)) {
                    let (x, w) = row_g[s0 + t];
                    for (u, lanes) in acc.iter().enumerate().take(j1 - jq) {
                        let j = jq + u;
                        let Some(d) = rb[j].c else { continue };
                        let tail: f64 = (k8..k).map(|p| abs_rows[(s0 + t) * k + p] * b[j * ldb + p].abs()).sum();
                        let v = lanes.iter().sum::<f64>() + tail;
                        let (y, z) = (rb[j].norm1, ozaki::pow2(d));
                        best = best.min(v / (x * y + z * w));
                    }
                }
            }
        }
        *mins[cp].lock().unwrap() = best;
    });
    mins.iter().map(|x| *x.lock().unwrap()).fold(f64::INFINITY, f64::min)
}

/// Lane-wise partial sums of `dots4x4`: acc[t][u] holds 8 lanes.
type Acc4x4 = [[[f64; 8]; 4]; 4];

/// acc[t][u] += rows[t ld + p] cols[u][p] over p < len = cols[u].len() (a
/// multiple of 8), lane-wise, for 4 rows x 4 columns: 16 accumulators, each
/// loaded vector feeds 4 FMAs. The lanes are summed once at the end (summing
/// them per k chunk cost as much as the FMAs).
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn dots4x4(rows: &[f64], ld: usize, cols: [&[f64]; 4], acc: &mut Acc4x4) {
    use std::arch::x86_64::*;
    let len = cols[0].len();
    debug_assert!(len % 8 == 0);
    unsafe {
        let mut v = [[_mm512_setzero_pd(); 4]; 4];
        for t in 0..4 {
            for u in 0..4 {
                v[t][u] = _mm512_loadu_pd(acc[t][u].as_ptr());
            }
        }
        for p in (0..len).step_by(8) {
            let c = cols.map(|c| _mm512_loadu_pd(c.as_ptr().add(p)));
            for (t, v) in v.iter_mut().enumerate() {
                let r = _mm512_loadu_pd(rows.as_ptr().add(t * ld + p));
                for u in 0..4 {
                    v[u] = _mm512_fmadd_pd(r, c[u], v[u]);
                }
            }
        }
        for t in 0..4 {
            for u in 0..4 {
                _mm512_storeu_pd(acc[t][u].as_mut_ptr(), v[t][u]);
            }
        }
    }
}

/// Pass 1 of the bound: per row of A / column of B, the norm exponent, the
/// 1-norm, the scalings and the exponent spread.
#[allow(clippy::too_many_arguments)]
fn line_stats(m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, threads: usize) -> (Vec<Line>, Vec<Line>) {
    let np = n.div_ceil(32);
    let mut ra = vec![Line::default(); m];
    let mut rb = vec![Line::default(); n];
    // Pass 1: line statistics (norms for the exponents, 1-norms, scalings).
    // A is column-major: walk whole columns (contiguous, prefetchable) with
    // per-thread row accumulators. Walking 32-row strips instead touches a new
    // 4 KiB page for every 256-byte piece, which the prefetchers cannot follow
    // (that version spent ~3.5 ns per element here).
    {
        const COLS: usize = 32;
        let next = AtomicUsize::new(0);
        let col_tasks = k.div_ceil(COLS);
        let partial: Vec<ColStats> = std::thread::scope(|s| {
            let work = || {
                let mut st = ColStats::new(m);
                loop {
                    let t = next.fetch_add(1, Relaxed);
                    if t >= col_tasks {
                        break;
                    }
                    for p in t * COLS..(t * COLS + COLS).min(k) {
                        unsafe { st.add(&a[p * lda..][..m]) };
                    }
                }
                st
            };
            let hs: Vec<_> = (1..threads.min(col_tasks)).map(|_| s.spawn(work)).collect();
            let mut out = vec![work()];
            out.extend(hs.into_iter().map(|h| h.join().unwrap()));
            out
        });
        for i in 0..m {
            let (mut sq, mut n1, mut mx, mut es, mut nz) = (0.0, 0.0, 0.0f64, 0, 0);
            for st in &partial {
                sq += st.sq[i];
                n1 += st.n1[i];
                mx = mx.max(st.mx[i]);
                es += st.esum[i];
                nz += st.nz[i];
            }
            ra[i] = line_from(k, sq, n1, mx, es, nz);
        }
        let rbp = SendPtr(rb.as_mut_ptr());
        par_for(threads, np, |cp| {
            for j in cp * 32..(cp * 32 + 32).min(n) {
                let (sq, n1, mx, esum, nz) = unsafe { stats_col(&b[j * ldb..][..k]) };
                unsafe { *rbp.get().add(j) = line_from(k, sq, n1, mx, esum, nz) };
            }
        });
    }
    (ra, rb)
}

/// min_ij L_ij / G_ij (see the module doc), rounded down; 0 if some L_ij = 0
/// with G_ij > 0. Zero rows / columns are skipped (their products are exact).
/// The 7-bit INT8 bound for narrow exponent ranges, the BF16 bound otherwise.
/// `t0`: start of the bound (for the time of its parts).
#[allow(clippy::too_many_arguments)]
fn lower_bound_ratio(m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, threads: usize, buf: &mut [Option<amx::Aligned<i8>>; 2], ra: Vec<Line>, rb: Vec<Line>, t0: Instant) -> Bound {
    let (mp, np, kt) = (m.div_ceil(32), n.div_ceil(32), k.div_ceil(64));
    let (asz, bsz) = (mp * kt * 2048, np * kt * 2048);
    if wide_range(&ra, &rb) {
        return bf16_bound(m, n, k, a, lda, b, ldb, threads, buf, &ra, &rb, t0);
    }
    // Every block is written in full below, so stale contents do not matter.
    let [ap, bp] = buf;
    let ap = ap.get_or_insert_with(|| amx::Aligned::zeroed(asz));
    ap.ensure(asz);
    let bp = bp.get_or_insert_with(|| amx::Aligned::zeroed(bsz));
    bp.ensure(bsz);
    // Pass 2: each 32 x 64 block gathered scaled (Ozaki's vectorized layouts),
    // then |x| truncated to 7 bits.
    {
        let (app, bpp, ra, rb) = (SendPtr(ap.as_mut_ptr()), SendPtr(bp.as_mut_ptr()), &ra, &rb);
        let scales = |lines: &[Line]| {
            let mut scale = [0.0f64; 32];
            for (r, l) in lines.iter().enumerate() {
                if l.c.is_some() {
                    scale[r] = 1.0 / l.unscale[0];
                }
            }
            scale
        };
        // A: one task per k tile (64 whole columns, read down the rows); B: one
        // task per column pair (32 sequential column streams).
        par_for(threads, kt + np, |task| {
            let mut h = vec![0.0f64; 2048];
            if task < kt {
                let t = task;
                for rp in 0..mp {
                    let lines = &ra[rp * 32..(rp * 32 + 32).min(m)];
                    let scale = scales(lines);
                    ozaki::gather_block_a(a, lda, rp, t, lines.len(), k, &scale, &mut h);
                    let dst = unsafe { std::slice::from_raw_parts_mut(app.get().add((rp * kt + t) * 2048), 2048) };
                    unsafe { to_i7(&h, dst) };
                }
            } else {
                let cp = task - kt;
                let lines = &rb[cp * 32..(cp * 32 + 32).min(n)];
                let scale = scales(lines);
                for t in 0..kt {
                    ozaki::gather_block_b(b, ldb, cp, t, lines.len(), k, &scale, &mut h);
                    let dst = unsafe { std::slice::from_raw_parts_mut(bpp.get().add((cp * kt + t) * 2048), 2048) };
                    unsafe { to_i7(&h, dst) };
                }
            }
        });
    }
    let t_pack = t0.elapsed().as_secs_f64();
    // Column factors: G_ij = x_i y_j + z_j w_i with x = 2^{c_i}, w = ||A_i||_1,
    // y = ||B_j||_1, z = 2^{d_j}; L_ij = max_w prod_w,ij * unscale_w,i * unscale_w,j.
    // Padded to whole column pairs; padding and zero columns get 0 / 0 = NaN,
    // which the reduction ignores.
    let ncol = np * 32;
    let (mut cy, mut cz, mut cu) = (vec![0.0; ncol], vec![0.0; ncol], vec![0.0; ncol]);
    for (j, l) in rb.iter().enumerate() {
        if let Some(c) = l.c {
            (cy[j], cz[j], cu[j]) = (l.norm1, ozaki::pow2(c), l.unscale[0]);
        }
    }
    let colv = [cy.as_slice(), &cz, &cu];
    // Row pairs per task: their mbp x kt x 2 KiB of packed A stay in L2
    // (1 MiB of the 2 MiB) while B streams past (2 MiB at k = 4096 with both
    // bounds and 8 pairs slowed the products down by 1.7x).
    let mbp = (1 << 20) / (kt * 2048);
    let mbp = mbp.clamp(1, 8);
    const KCT: usize = 16;
    let tasks = mp.div_ceil(mbp);
    let mins: Vec<std::sync::Mutex<f64>> = (0..tasks).map(|_| std::sync::Mutex::new(f64::INFINITY)).collect();
    let (ap, bp, ra, colv) = (&*ap, &*bp, &ra, &colv);
    let work = |task: usize| {
        let mut tile = amx::Aligned::<i32>::zeroed(mbp * 1024);
        let mut best = f64::INFINITY;
        let (rp0, nrp) = (task * mbp, mbp.min(mp - task * mbp));
        for cp in 0..np {
            for r in 0..nrp {
                for k0 in (0..kt).step_by(KCT) {
                    unsafe {
                        amx::kernel(
                            ap.as_ptr().add(((rp0 + r) * kt + k0) * 2048),
                            bp.as_ptr().add((cp * kt + k0) * 2048),
                            KCT.min(kt - k0),
                            tile.as_mut_ptr().add(r * 1024),
                            128,
                            k0 > 0,
                        )
                    };
                }
            }
            for r in 0..nrp {
                for il in 0..32 {
                    let i = (rp0 + r) * 32 + il;
                    if i >= m {
                        break;
                    }
                    let la = ra[i];
                    let Some(ci) = la.c else { continue };
                    let row = [ozaki::pow2(ci), la.norm1, la.unscale[0]];
                    best = unsafe { tile_row_min(tile.as_ptr().add(r * 1024 + il * 32), row, colv, cp * 32, best) };
                }
            }
        }
        *mins[task].lock().unwrap() = best;
    };
    par_for(threads, tasks, |t| {
        amx::configure();
        work(t);
        amx::release();
    });
    let r = mins.iter().map(|x| *x.lock().unwrap()).fold(f64::INFINITY, f64::min);
    let parts = [t_pack, t0.elapsed().as_secs_f64() - t_pack];
    // Margin for the roundings in G and in the division (infinite when all rows or
    // columns are zero: the product is exact).
    let r = if r.is_infinite() { r } else { r * (1.0 - 8.0 * U) };
    Bound { r, parts, ea: ra.iter().map(|l| l.c).collect(), eb: rb.iter().map(|l| l.c).collect(), bf16: false }
}

// ---------------------------------------------------------------------------
// BF16 lower bound for wide exponent ranges.
//
// Each row of |A| and column of |B| is scaled by a power of two so that its
// maximum lands in [1, 2) and rounded toward zero to BF16 (8 significant bits,
// FP32's exponent range): every entry keeps its leading 8 bits whatever its
// exponent, instead of the 7 bits below the line maximum of the INT8 bound.
// AMX `TDPBF16PS` multiplies exactly (8 x 8 bits fit FP32) and accumulates in
// FP32 with round-to-nearest; all terms are nonnegative, so every rounding of a
// partial sum s gives at most s (1 + u), u = 2^-24, and the computed sum is at
// most S (1 + u)^k, S the exact sum of the BF16 products. Denormal inputs read
// as zero and flushed results only shrink it. Hence
//   (|A||B|)_ij >= S >= computed (1 - k u).
//
// Layout: the products are C^T = B^T A^T, so that both operands are packed from
// contiguous columns: B^T as the row-major operand (column j of B is row j,
// contiguous in k) and A^T as the VNNI operand (a pair of columns of A,
// interleaved).
// ---------------------------------------------------------------------------

/// x >= 0 rounded toward zero to BF16 (as the upper half of FP32 bits).
fn bf16_rtz(x: f64) -> u32 {
    let mut f = x as f32;
    if f as f64 > x {
        f = f32::from_bits(f.to_bits() - 1);
    }
    f.to_bits() >> 16
}

/// FP32 bits of 8 scaled |x|, rounded toward zero.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn f32_rtz(p: *const f64, s: std::arch::x86_64::__m512d) -> std::arch::x86_64::__m256i {
    use std::arch::x86_64::*;
    unsafe {
        let x = _mm512_mul_pd(_mm512_abs_pd(_mm512_loadu_pd(p)), s);
        _mm256_castps_si256(_mm512_cvt_roundpd_ps::<{ _MM_FROUND_TO_ZERO | _MM_FROUND_NO_EXC }>(x))
    }
}

/// Row-major 32 x 32 BF16 block of B^T: columns j0.. (cols of them) of B, k range
/// p0..p0 + 32, scaled per column.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn pack_bt(b: &[f64], ldb: usize, j0: usize, cols: usize, p0: usize, k: usize, scale: &[f64; 32], dst: &mut [u16]) {
    use std::arch::x86_64::*;
    if p0 + 32 <= k {
        for jl in 0..32 {
            let o = &mut dst[jl * 32..][..32];
            if jl >= cols {
                o.fill(0);
                continue;
            }
            unsafe {
                let s = _mm512_set1_pd(scale[jl]);
                let src = b.as_ptr().add((j0 + jl) * ldb + p0);
                for q in 0..2 {
                    let lo = f32_rtz(src.add(16 * q), s);
                    let hi = f32_rtz(src.add(16 * q + 8), s);
                    let v = _mm512_inserti64x4::<1>(_mm512_castsi256_si512(lo), hi);
                    let h = _mm512_cvtepi32_epi16(_mm512_srli_epi32::<16>(v));
                    _mm256_storeu_si256(o.as_mut_ptr().add(16 * q) as *mut __m256i, h);
                }
            }
        }
    } else {
        for jl in 0..32 {
            for kk in 0..32 {
                let p = p0 + kk;
                dst[jl * 32 + kk] = if jl < cols && p < k { bf16_rtz(b[(j0 + jl) * ldb + p].abs() * scale[jl]) as u16 } else { 0 };
            }
        }
    }
}

/// VNNI 32 x 32 BF16 block of A^T: rows i0.. (rows of them) of A, k range
/// p0..p0 + 32, scaled per row. Entry (k, i) of the half i / 16 sits at
/// 512 (i / 16) + 32 (k / 2) + 2 (i % 16) + k % 2.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn pack_at(a: &[f64], lda: usize, i0: usize, rows: usize, p0: usize, k: usize, scale: &[f64; 32], dst: &mut [u16]) {
    use std::arch::x86_64::*;
    if rows == 32 && p0 + 32 <= k {
        unsafe {
            for h in 0..2 {
                let (s0, s1) = (_mm512_loadu_pd(scale.as_ptr().add(16 * h)), _mm512_loadu_pd(scale.as_ptr().add(16 * h + 8)));
                for kp in 0..16 {
                    let col = |kk: usize| {
                        let src = a.as_ptr().add(i0 + 16 * h + (p0 + kk) * lda);
                        _mm512_inserti64x4::<1>(_mm512_castsi256_si512(f32_rtz(src, s0)), f32_rtz(src.add(8), s1))
                    };
                    let (e, o) = (col(2 * kp), col(2 * kp + 1));
                    let v = _mm512_or_si512(_mm512_srli_epi32::<16>(e), _mm512_and_si512(o, _mm512_set1_epi32(0xffff0000u32 as i32)));
                    _mm512_storeu_si512(dst.as_mut_ptr().add(512 * h + 32 * kp) as *mut _, v);
                }
            }
        }
    } else {
        for kk in 0..32 {
            for il in 0..32 {
                let p = p0 + kk;
                let v = if il < rows && p < k { bf16_rtz(a[i0 + il + p * lda].abs() * scale[il]) as u16 } else { 0 };
                dst[512 * (il / 16) + 32 * (kk / 2) + 2 * (il % 16) + kk % 2] = v;
            }
        }
    }
}

/// min(best, min_i L_ij / G_ij) over the 32 rows i of one row (column j of C)
/// of a C^T tile: col = (||B_j||_1, 2^{d_j}, unscale_j * (1 - k u)), row arrays
/// (2^{c_i}, ||A_i||_1, unscale_i) from row `i0` on. NaN (zero or padding rows)
/// is skipped as in `tile_row_min`.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn tile_col_min(t: *const f32, col: [f64; 3], row: &[&[f64]; 3], i0: usize, best: f64) -> f64 {
    use std::arch::x86_64::*;
    unsafe {
        let [y, z, ub] = col.map(|v| _mm512_set1_pd(v));
        let mut acc = _mm512_set1_pd(best);
        for q in 0..4 {
            let at = |c: usize| _mm512_loadu_pd(row[c].as_ptr().add(i0 + 8 * q));
            let p = _mm512_cvtps_pd(_mm256_loadu_ps(t.add(8 * q)));
            let l = _mm512_mul_pd(_mm512_mul_pd(p, ub), at(2));
            let g = _mm512_fmadd_pd(at(0), y, _mm512_mul_pd(z, at(1)));
            acc = _mm512_min_pd(_mm512_div_pd(l, g), acc);
        }
        _mm512_reduce_min_pd(acc)
    }
}

#[allow(clippy::too_many_arguments)]
fn bf16_bound(m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, threads: usize, buf: &mut [Option<amx::Aligned<i8>>; 2], ra: &[Line], rb: &[Line], t0: Instant) -> Bound {
    let (mp, np, kt) = (m.div_ceil(32), n.div_ceil(32), k.div_ceil(32));
    // 2 KiB blocks; bp holds B^T (np x kt), ap holds A^T (mp x kt).
    let (asz, bsz) = (mp * kt * 2048, np * kt * 2048);
    let [ap, bp] = buf;
    let ap = ap.get_or_insert_with(|| amx::Aligned::zeroed(asz));
    ap.ensure(asz);
    let bp = bp.get_or_insert_with(|| amx::Aligned::zeroed(bsz));
    bp.ensure(bsz);
    let scales = |lines: &[Line]| {
        let mut s = [0.0f64; 32];
        for (r, l) in lines.iter().enumerate() {
            if l.c.is_some() {
                s[r] = 1.0 / l.unscale[1];
            }
        }
        s
    };
    {
        let (app, bpp) = (SendPtr(ap.as_mut_ptr() as *mut u16), SendPtr(bp.as_mut_ptr() as *mut u16));
        // A^T: one task per k tile (32 whole columns of A); B^T: one per column pair.
        par_for(threads, kt + np, |task| unsafe {
            if task < kt {
                for rp in 0..mp {
                    let lines = &ra[rp * 32..(rp * 32 + 32).min(m)];
                    let dst = std::slice::from_raw_parts_mut(app.get().add((rp * kt + task) * 1024), 1024);
                    pack_at(a, lda, rp * 32, lines.len(), task * 32, k, &scales(lines), dst);
                }
            } else {
                let cp = task - kt;
                let lines = &rb[cp * 32..(cp * 32 + 32).min(n)];
                let s = scales(lines);
                for t in 0..kt {
                    let dst = std::slice::from_raw_parts_mut(bpp.get().add((cp * kt + t) * 1024), 1024);
                    pack_bt(b, ldb, cp * 32, lines.len(), t * 32, k, &s, dst);
                }
            }
        });
    }
    let t_pack = t0.elapsed().as_secs_f64();
    // Row arrays, padded to whole row pairs (zero rows: 0 / 0 = NaN, skipped).
    let nrow = mp * 32;
    let (mut rx, mut rw, mut ru) = (vec![0.0; nrow], vec![0.0; nrow], vec![0.0; nrow]);
    for (i, l) in ra.iter().enumerate() {
        if let Some(c) = l.c {
            (rx[i], rw[i], ru[i]) = (ozaki::pow2(c), l.norm1, l.unscale[1]);
        }
    }
    let rowv = [rx.as_slice(), &rw, &ru];
    let kfac = 1.0 - (k + 2) as f64 * ozaki::pow2(-24);
    // Column pairs per task: their packed B^T (kt x 2 KiB each) stays in L2.
    // (8 pairs, 2 MiB at k = 4096, took twice as long as 2 or 4.)
    let mbp = ((1 << 20) / (kt * 2048)).clamp(1, 8);
    const KCT: usize = 16;
    let tasks = np.div_ceil(mbp);
    let mins: Vec<std::sync::Mutex<f64>> = (0..tasks).map(|_| std::sync::Mutex::new(f64::INFINITY)).collect();
    let (ap, bp, rowv) = (&*ap, &*bp, &rowv);
    let work = |task: usize| {
        let mut tile = amx::Aligned::<f32>::zeroed(mbp * 1024);
        let mut best = f64::INFINITY;
        let (cp0, ncp) = (task * mbp, mbp.min(np - task * mbp));
        for rp in 0..mp {
            for c in 0..ncp {
                for k0 in (0..kt).step_by(KCT) {
                    unsafe {
                        amx::kernel_bf16(
                            (bp.as_ptr() as *const u16).add(((cp0 + c) * kt + k0) * 1024),
                            (ap.as_ptr() as *const u16).add((rp * kt + k0) * 1024),
                            KCT.min(kt - k0),
                            tile.as_mut_ptr().add(c * 1024),
                            128,
                            k0 > 0,
                        )
                    };
                }
            }
            for c in 0..ncp {
                for jl in 0..32 {
                    let j = (cp0 + c) * 32 + jl;
                    if j >= n {
                        break;
                    }
                    let lb = rb[j];
                    let Some(dj) = lb.c else { continue };
                    let col = [lb.norm1, ozaki::pow2(dj), lb.unscale[1] * kfac];
                    best = unsafe { tile_col_min(tile.as_ptr().add(c * 1024 + jl * 32), col, rowv, rp * 32, best) };
                }
            }
        }
        *mins[task].lock().unwrap() = best;
    };
    par_for(threads, tasks, |t| {
        amx::configure();
        work(t);
        amx::release();
    });
    let r = mins.iter().map(|x| *x.lock().unwrap()).fold(f64::INFINITY, f64::min);
    let parts = [t_pack, t0.elapsed().as_secs_f64() - t_pack];
    let r = if r.is_infinite() { r } else { r * (1.0 - 8.0 * U) };
    Bound { r, parts, ea: ra.iter().map(|l| l.c).collect(), eb: rb.iter().map(|l| l.c).collect(), bf16: true }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The sampled estimate is a minimum over a subset of entries, so it never
    /// falls below the exact ratio (up to FP64 rounding), including edges
    /// (fewer rows than the sample, k not a multiple of 8, leading dimensions).
    #[test]
    fn sampled_ratio_is_above_the_exact_one() {
        // Line statistics and the probe use AVX-512 (every AMX host has it).
        if !amx::available() {
            return;
        }
        let mut x = 0x2545f4914f6cdd1du64;
        let mut rnd = |phi: f64| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            let u = (x >> 11) as f64 / (1u64 << 53) as f64;
            (u - 0.5) * (phi * (8.0 * u - 4.0)).exp()
        };
        for &(m, n, k, phi) in &[(50, 37, 203, 2.0), (20, 64, 64, 3.0), (100, 9, 1000, 1.0)] {
            let (lda, ldb) = (m + 1, k + 3);
            let a: Vec<f64> = (0..lda * k).map(|_| rnd(phi)).collect();
            let b: Vec<f64> = (0..ldb * n).map(|_| rnd(phi)).collect();
            let (ra, rb) = line_stats(m, n, k, &a, lda, &b, ldb, 2);
            let up = sample_ratio(n, k, &a, lda, &b, ldb, 2, &ra, &rb);
            let exact = exact_ratio(m, n, k, &a, lda, &b, ldb);
            assert!(up >= exact * (1.0 - 1e-12), "m={m} n={n} k={k}: sampled {up:e} < exact {exact:e}");
        }
    }

    /// The probe is also a minimum over a subset: never below the exact ratio, for
    /// fewer rows / columns than the probe, groups near the end of A, and ld's. Its
    /// range flag agrees with the line statistics on uniformly scaled inputs.
    #[test]
    fn probe_is_above_the_exact_ratio() {
        // Line statistics and the probe use AVX-512 (every AMX host has it).
        if !amx::available() {
            return;
        }
        let mut x = 0x9e3779b97f4a7c15u64;
        let mut rnd = |phi: f64| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            let u = (x >> 11) as f64 / (1u64 << 53) as f64;
            (u - 0.5) * (phi * (8.0 * u - 4.0)).exp()
        };
        for &(m, n, k, phi) in &[(50, 37, 203, 2.0), (20, 64, 64, 3.0), (100, 9, 1000, 1.0), (33, 33, 17, 0.0), (300, 200, 150, 0.0), (1, 1, 1, 0.0)] {
            let (lda, ldb) = (m + 1, k + 3);
            let a: Vec<f64> = (0..lda * k).map(|_| rnd(phi)).collect();
            let b: Vec<f64> = (0..ldb * n).map(|_| rnd(phi)).collect();
            let p = probe(m, n, k, &a, lda, &b, ldb);
            let exact = exact_ratio(m, n, k, &a, lda, &b, ldb);
            assert!(p.r >= exact * (1.0 - 1e-12), "m={m} n={n} k={k}: probe {:e} < exact {exact:e}", p.r);
            let (ra, rb) = line_stats(m, n, k, &a, lda, &b, ldb, 2);
            if phi == 0.0 {
                assert!(!p.wide && !wide_range(&ra, &rb), "m={m} n={n} k={k}");
            }
            if phi >= 2.0 {
                assert!(p.wide && wide_range(&ra, &rb), "m={m} n={n} k={k}");
            }
        }
    }
}

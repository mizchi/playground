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
//! two so that the row / column maximum lands in [64, 128), truncate to 7-bit
//! integers and multiply them on AMX (exact in int32 for k < 2^17). Every quantity
//! is nonnegative and truncation only shrinks it, so L_ij <= (|A||B|)_ij. The cost
//! is about one modulus of the Ozaki GEMM.
//!
//! With r = min_ij L_ij / G_ij, choosing N such that 2^{-e(N)} / r + 2^-51 <= tol
//! guarantees |fl(C) - AB| <= tol (|A||B|) componentwise. Native FP64 guarantees
//! gamma_k = k u / (1 - k u), u = 2^-53, which is the default target. Inputs
//! with a wide exponent range inside a row make L_ij / G_ij small (an entry of
//! |A||B| far below ||A_i|| ||B_j||), require more moduli, and fall back to native
//! when N = 16 is not enough.

use crate::amx;
use crate::ozaki::{self, Config, Crt, Ozaki, MAX_MODULI};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::time::Instant;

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
    /// Smallest N meeting tol, if any (also when native was chosen for speed).
    pub required_moduli: Option<usize>,
    /// Wall time spent on the bound (seconds), and its parts: line statistics
    /// and 7-bit packing, INT8 products with the min reduction.
    pub t_bound: f64,
    pub t_bound_parts: [f64; 2],
    pub predicted_native: f64,
    pub predicted_ozaki: Option<f64>,
}

/// Machine-specific time model (seconds), fitted to the measurements in README
/// (Xeon with AMX, shared VM). Per thread; `parallel_eff` for several threads.
#[derive(Clone, Copy, Debug)]
pub struct CostModel {
    pub native_gflops: f64,
    /// Effective INT8 rate inside the Ozaki blocks (tera ops per second).
    pub int8_tops: f64,
    /// Prep per input element (m k + k n): fixed + per modulus (ns).
    pub prep_ns: (f64, f64),
    /// Reduce + CRT per output element: fixed + per modulus (ns).
    pub crt_ns: (f64, f64),
    /// Bound: per input element and per output element (ns), plus one INT8 GEMM.
    pub bound_ns: (f64, f64),
    pub parallel_eff: f64,
}

impl Default for CostModel {
    fn default() -> Self {
        Self { native_gflops: 70.0, int8_tops: 2.0, prep_ns: (2.0, 0.27), crt_ns: (1.0, 0.75), bound_ns: (2.3, 1.0), parallel_eff: 0.9 }
    }
}

impl CostModel {
    fn par(&self, threads: usize) -> f64 {
        if threads <= 1 { 1.0 } else { threads as f64 * self.parallel_eff }
    }

    pub fn native(&self, m: usize, n: usize, k: usize, threads: usize) -> f64 {
        2.0 * (m * n * k) as f64 / (self.native_gflops * 1e9) / self.par(threads)
    }

    pub fn ozaki(&self, nm: usize, m: usize, n: usize, k: usize, threads: usize) -> f64 {
        let (inp, out, ops) = ((m * k + k * n) as f64, (m * n) as f64, 2.0 * (m * n * k) as f64);
        let nm = nm as f64;
        let t = inp * (self.prep_ns.0 + self.prep_ns.1 * nm) * 1e-9 + nm * ops / (self.int8_tops * 1e12) + out * (self.crt_ns.0 + self.crt_ns.1 * nm) * 1e-9;
        t / self.par(threads)
    }

    pub fn bound(&self, m: usize, n: usize, k: usize, threads: usize) -> f64 {
        let (inp, out, ops) = ((m * k + k * n) as f64, (m * n) as f64, 2.0 * (m * n * k) as f64);
        (inp * self.bound_ns.0 * 1e-9 + out * self.bound_ns.1 * 1e-9 + ops / (self.int8_tops * 1e12)) / self.par(threads)
    }
}

/// e(N) for N = 1..=16 (index N - 1).
fn exponents() -> [i32; MAX_MODULI] {
    std::array::from_fn(|i| Crt::new(i + 1).e)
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

#[derive(Default)]
pub struct Auto {
    oz: Ozaki,
    pub model: CostModel,
    /// Exponents from the last bound, handed to Ozaki.
    exps: Option<(Vec<Option<i32>>, Vec<Option<i32>>)>,
    /// Whether the last bound needed the second (wide-range) lower bound.
    pub second_bound: bool,
    /// Packed 7-bit operands of the bound, kept between calls (allocating and
    /// first-touching them costs as much as filling them).
    buf: [Option<amx::Aligned<i8>>; 2],
}

impl Auto {
    pub fn new() -> Self {
        Self::default()
    }

    /// Chooses the path for C = A * B (column-major) without computing C.
    #[allow(clippy::too_many_arguments)]
    pub fn decide(&mut self, policy: &Policy, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize) -> Decision {
        self.exps = None;
        self.second_bound = false;
        let tol = policy.tol.value(k);
        let threads = policy.threads.max(1);
        let native = Decision {
            path: Path::Native,
            reason: Reason::Unsupported,
            tol,
            guaranteed: Tol::NativeBound.value(k),
            ratio: None,
            required_moduli: None,
            t_bound: 0.0,
            t_bound_parts: [0.0; 2],
            predicted_native: self.model.native(m, n, k, threads),
            predicted_ozaki: None,
        };
        if m == 0 || n == 0 || k == 0 || k >= (1 << 17) || !amx::available() {
            return native;
        }
        // r <= 1/2 always (L <= ||A_i||_2 ||B_j||_2 <= G / 2), so r = 1/2 gives the
        // fewest moduli that could possibly meet tol: if even that is slower than
        // native, skip the bound.
        let t_bound_pred = self.model.bound(m, n, k, threads);
        if policy.cost_model {
            match required_moduli(tol, 0.5) {
                None => return Decision { reason: Reason::AccuracyOutOfReach, ..native },
                Some(nmin) => {
                    let t = self.model.ozaki(nmin, m, n, k, threads) + t_bound_pred;
                    if t >= native.predicted_native {
                        return Decision { reason: Reason::TooSmall, required_moduli: None, predicted_ozaki: Some(t), ..native };
                    }
                }
            }
        }
        let t0 = Instant::now();
        let bound = lower_bound_ratio(m, n, k, a, lda, b, ldb, threads, &mut self.buf);
        let (r, t_bound_parts) = (bound.r, bound.parts);
        self.second_bound = bound.second;
        self.exps = Some((bound.ea, bound.eb));
        let t_bound = t0.elapsed().as_secs_f64();
        let Some(nm) = required_moduli(tol, r) else {
            return Decision { reason: Reason::AccuracyOutOfReach, ratio: Some(r), t_bound, t_bound_parts, ..native };
        };
        let t_oz = self.model.ozaki(nm, m, n, k, threads) + t_bound_pred;
        let base = Decision { ratio: Some(r), required_moduli: Some(nm), t_bound, t_bound_parts, predicted_ozaki: Some(t_oz), ..native };
        if policy.cost_model && t_oz >= native.predicted_native {
            return Decision { reason: Reason::SlowerAtRequiredN, ..base };
        }
        let e = Crt::new(nm).e;
        Decision { path: Path::Ozaki { moduli: nm }, reason: Reason::Ozaki, guaranteed: ozaki_bound(e, r), ..base }
    }

    /// C (m x n, column-major, ldc) = A * B with the path chosen by `decide`.
    #[allow(clippy::too_many_arguments)]
    pub fn dgemm(&mut self, policy: &Policy, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize) -> Decision {
        let d = self.decide(policy, m, n, k, a, lda, b, ldb);
        let threads = policy.threads.max(1);
        match d.path {
            Path::Ozaki { moduli } => {
                let cfg = Config { moduli, threads, ..Default::default() };
                let exps = self.exps.as_ref().map(|(ea, eb)| (&ea[..], &eb[..]));
                self.oz.dgemm_exps(&cfg, m, n, k, a, lda, b, ldb, c, ldc, exps);
            }
            Path::Native => {
                use dgemm::{Config as DConfig, MatMut, MatRef, gemm};
                if m > 0 && n > 0 {
                    gemm(&DConfig::auto().threads(threads), 1.0, MatRef::col_major(a, m, k, lda), MatRef::col_major(b, k, n, ldb), 0.0, MatMut::col_major(c, m, n, ldc));
                }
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
/// the Ozaki scaling, and whether the second lower bound was computed.
struct Bound {
    r: f64,
    parts: [f64; 2],
    ea: Vec<Option<i32>>,
    eb: Vec<Option<i32>>,
    second: bool,
}

/// Per row / column data of the bound.
#[derive(Clone, Copy, Default)]
struct Line {
    /// ||.||_2 <= 2^c, None for a zero line.
    c: Option<i32>,
    /// ||.||_1 (rounded up by a relative margin).
    norm1: f64,
    /// 2^-u for the two 7-bit lower bounds of |x| (see `to_i7`).
    unscale: [f64; 2],
    /// floor(log2 max |x|) minus the mean binary exponent: the exponent range.
    spread: i32,
}

/// The second lower bound is computed only if some line has a wider exponent
/// spread than this; for narrower ranges the first one already keeps the entries
/// that matter, and the second costs another gather and INT8 product.
const SPREAD_MAX: i32 = 4;

/// Two 7-bit lower bounds of |x| per row of A / column of B:
/// 0. scaled so that max |x| lands in [64, 128) and truncated: keeps the dominant
///    entries, drops those below max / 128;
/// 1. scaled so that the mean binary exponent of the nonzero entries lands at 2^4
///    and truncated, saturating at 127: keeps small entries, caps large ones.
/// Both never exceed |x| 2^u, so both give lower bounds of |A||B|.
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
    let Some(c) = ozaki::norm_exp(sq) else { return Line::default() };
    // esum: sum of biased exponents of the nonzero entries (subnormals count as 0,
    // which only shifts the second scaling; any scaling gives a valid bound).
    let mean = (esum as f64 / cnt.max(1) as f64).round() as i32 - 1023;
    let u = [6 - floor_log2(mx), 4 - mean];
    Line { c: Some(c), norm1: n1 * (1.0 + 2.0 * k as f64 * U), unscale: u.map(|v| ozaki::pow2(-v)), spread: floor_log2(mx) - mean }
}

/// min_ij L_ij / G_ij (see the module doc), rounded down; 0 if some L_ij = 0
/// with G_ij > 0. Zero rows / columns are skipped (their products are exact).
#[allow(clippy::too_many_arguments)]
/// min(best, min_j L_ij / G_ij) over the 32 columns of one tile row, with
/// row = (2^{c_i}, ||A_i||_1, unscale_0, unscale_1) and column arrays
/// (||B_j||_1, 2^{d_j}, unscale_0, unscale_1) from column `j0` on.
/// NaN ratios (zero or padding columns) are skipped: `vminpd` returns its second
/// operand when either is NaN.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn tile_row_min(t: [*const i32; 2], second: bool, row: [f64; 4], col: &[&[f64]; 4], j0: usize, best: f64) -> f64 {
    unsafe {
        use std::arch::x86_64::*;
        let [x, wn, ua0, ua1] = row.map(|v| _mm512_set1_pd(v));
        let mut acc = _mm512_set1_pd(best);
        for q in 0..4 {
            let at = |c: usize| _mm512_loadu_pd(col[c].as_ptr().add(j0 + 8 * q));
            let p0 = _mm512_cvtepi32_pd(_mm256_loadu_si256(t[0].add(8 * q) as *const __m256i));
            let mut l = _mm512_mul_pd(_mm512_mul_pd(p0, ua0), at(2));
            if second {
                let p1 = _mm512_cvtepi32_pd(_mm256_loadu_si256(t[1].add(8 * q) as *const __m256i));
                l = _mm512_max_pd(l, _mm512_mul_pd(_mm512_mul_pd(p1, ua1), at(3)));
            }
            let g = _mm512_fmadd_pd(x, at(0), _mm512_mul_pd(at(1), wn));
            acc = _mm512_min_pd(_mm512_div_pd(l, g), acc);
        }
        _mm512_reduce_min_pd(acc)
    }
}

#[allow(clippy::too_many_arguments)]
fn lower_bound_ratio(m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, threads: usize, buf: &mut [Option<amx::Aligned<i8>>; 2]) -> Bound {
    let t0 = Instant::now();
    let (mp, np, kt) = (m.div_ceil(32), n.div_ceil(32), k.div_ceil(64));
    // Two lower bounds (see `line`), packed one after the other.
    let (asz, bsz) = (mp * kt * 2048, np * kt * 2048);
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
    let second = ra.iter().chain(&rb).any(|l| l.c.is_some() && l.spread > SPREAD_MAX);
    let nbound = if second { 2 } else { 1 };
    // Every block is written in full below, so stale contents do not matter.
    let [ap, bp] = buf;
    let ap = ap.get_or_insert_with(|| amx::Aligned::zeroed(nbound * asz));
    ap.ensure(nbound * asz);
    let bp = bp.get_or_insert_with(|| amx::Aligned::zeroed(nbound * bsz));
    bp.ensure(nbound * bsz);
    // Pass 2: each 32 x 64 block gathered scaled (Ozaki's vectorized layouts),
    // then |x| truncated to 7 bits.
    {
        let (app, bpp, ra, rb) = (SendPtr(ap.as_mut_ptr()), SendPtr(bp.as_mut_ptr()), &ra, &rb);
        let scales = |lines: &[Line]| {
            let mut scale = [[0.0f64; 32]; 2];
            for (r, l) in lines.iter().enumerate() {
                if l.c.is_some() {
                    scale[0][r] = 1.0 / l.unscale[0];
                    scale[1][r] = 1.0 / l.unscale[1];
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
                    for w in 0..nbound {
                        ozaki::gather_block_a(a, lda, rp, t, lines.len(), k, &scale[w], &mut h);
                        let dst = unsafe { std::slice::from_raw_parts_mut(app.get().add(w * asz + (rp * kt + t) * 2048), 2048) };
                        unsafe { to_i7(&h, dst) };
                    }
                }
            } else {
                let cp = task - kt;
                let lines = &rb[cp * 32..(cp * 32 + 32).min(n)];
                let scale = scales(lines);
                for t in 0..kt {
                    for w in 0..nbound {
                        ozaki::gather_block_b(b, ldb, cp, t, lines.len(), k, &scale[w], &mut h);
                        let dst = unsafe { std::slice::from_raw_parts_mut(bpp.get().add(w * bsz + (cp * kt + t) * 2048), 2048) };
                        unsafe { to_i7(&h, dst) };
                    }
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
    let (mut cy, mut cz, mut cu0, mut cu1) = (vec![0.0; ncol], vec![0.0; ncol], vec![0.0; ncol], vec![0.0; ncol]);
    for (j, l) in rb.iter().enumerate() {
        if let Some(c) = l.c {
            (cy[j], cz[j], cu0[j], cu1[j]) = (l.norm1, ozaki::pow2(c), l.unscale[0], l.unscale[1]);
        }
    }
    let colv = [cy.as_slice(), &cz, &cu0, &cu1];
    // Row pairs per task: their nbound x MBP x kt x 2 KiB of packed A stay in L2
    // (1 MiB of the 2 MiB) while B streams past (2 MiB at k = 4096 with both
    // bounds and 8 pairs slowed the products down by 1.7x).
    let mbp = (1 << 20) / (nbound * kt * 2048);
    let mbp = mbp.clamp(1, 8);
    const KCT: usize = 16;
    let tasks = mp.div_ceil(mbp);
    let mins: Vec<std::sync::Mutex<f64>> = (0..tasks).map(|_| std::sync::Mutex::new(f64::INFINITY)).collect();
    let (ap, bp, ra, colv) = (&*ap, &*bp, &ra, &colv);
    let work = |task: usize| {
        let mut tile = amx::Aligned::<i32>::zeroed(2 * mbp * 1024);
        let mut best = f64::INFINITY;
        let (rp0, nrp) = (task * mbp, mbp.min(mp - task * mbp));
        for cp in 0..np {
            for w in 0..nbound {
                for r in 0..nrp {
                    for k0 in (0..kt).step_by(KCT) {
                        unsafe {
                            amx::kernel(
                                ap.as_ptr().add(w * asz + ((rp0 + r) * kt + k0) * 2048),
                                bp.as_ptr().add(w * bsz + (cp * kt + k0) * 2048),
                                KCT.min(kt - k0),
                                tile.as_mut_ptr().add((w * mbp + r) * 1024),
                                128,
                                k0 > 0,
                            )
                        };
                    }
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
                    let row = [ozaki::pow2(ci), la.norm1, la.unscale[0], la.unscale[1]];
                    let t = [r * 1024 + il * 32, (mbp + r) * 1024 + il * 32].map(|o| unsafe { tile.as_ptr().add(o) });
                    best = unsafe { tile_row_min(t, second, row, colv, cp * 32, best) };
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
    Bound { r, parts, ea: ra.iter().map(|l| l.c).collect(), eb: rb.iter().map(|l| l.c).collect(), second }
}

//! LU with partial pivoting (P A = L U) and the solve with its factors.
//!
//! Two orders of the same steps:
//!
//! - `Algo::Recursive` (Toledo / Gustavson, LAPACK's `dgetrf2`): split the
//!   columns in half, factor the left half recursively, update the right half
//!   (row swaps, A12 = L11^-1 A12, A22 -= A21 A12) and factor it recursively.
//!   The top update of an n x n matrix is a GEMM of (n/2) x (n/2) x (n/2): the
//!   large-k shapes where Ozaki can beat native FP64.
//! - `Algo::Blocked(nb)` (right-looking, LAPACK's `dgetrf`): panels of nb
//!   columns, each factored recursively, then the trailing update with k = nb.
//!
//! Triangular solves are recursive too (`trsm_lower_unit`, `trsm_upper`): their
//! O(n^3) part is GEMMs through the same `Update`, the leaves (at most `TRSM_BASE`
//! rows) are small forward / backward substitutions. Panel leaves (at most
//! `BASE` columns) are unblocked eliminations.
//!
//! The work around the GEMMs runs on `Update::helpers()`. With `Helpers::Pool`
//! (the dgemm crate's own pool, the threads its GEMMs run on) narrow nodes of
//! the recursion (see `Tuning`)
//! are factored in one parallel job, `panel_par`: the rows are split over the
//! threads, each thread keeps its rows (in its L2) for the whole panel, the pivot
//! search is a reduction between barriers, and the small updates inside the
//! panel are done by each thread on its own rows.

use crate::update::{Helpers, Update};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering::Relaxed};
use std::time::Instant;

/// Widest panel leaf factored without recursion.
pub const BASE: usize = 8;
/// Largest triangle of a substitution leaf.
pub const TRSM_BASE: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Algo {
    Recursive,
    Blocked(usize),
}

/// Where the time of a factorization went (seconds).
#[derive(Clone, Copy, Debug, Default)]
pub struct Times {
    /// Unblocked panel leaves (pivot search, swaps inside the leaf, rank-1
    /// updates); with parallel panels, the whole panel jobs (their small swaps,
    /// solves and GEMMs included).
    pub leaves: f64,
    /// Row swaps outside the leaves.
    pub swaps: f64,
    /// Substitution leaves of the triangular solves.
    pub trsm_leaves: f64,
    /// GEMMs (`Update::sub_mul`), of the triangular solves and of the Schur updates.
    pub gemm: f64,
    pub total: f64,
    /// Panels factored by `panel_par` on more than one thread.
    pub par_panels: usize,
}

/// When a node of the recursion is factored as one parallel panel (only with
/// `Helpers::Pool`): at most `panel_width` columns and at least `panel_rows` rows.
#[derive(Clone, Copy, Debug)]
pub struct Tuning {
    pub panel_width: usize,
    pub panel_rows: usize,
}

impl Tuning {
    /// `LU_PANEL` (default 64; 0 turns parallel panels off) and `LU_PANEL_ROWS`
    /// (default 1024).
    pub fn from_env() -> Self {
        static V: OnceLock<Tuning> = OnceLock::new();
        *V.get_or_init(|| {
            let get = |k: &str, d: usize| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
            Tuning { panel_width: get("LU_PANEL", 64), panel_rows: get("LU_PANEL_ROWS", 1024) }
        })
    }
}

/// Row swaps of at least this many elements in one call run on all threads.
const PAR_SWAPS: usize = 1 << 15;
/// Substitution leaves of at least this many multiply-adds run on all threads.
const PAR_SUBST: usize = 1 << 17;

struct Ctx<'a> {
    up: &'a mut dyn Update,
    h: Helpers,
    tune: Tuning,
    t: Times,
    /// First exactly zero pivot (global column index).
    info: Option<usize>,
}

impl Ctx<'_> {
    #[allow(clippy::too_many_arguments)]
    unsafe fn gemm(&mut self, m: usize, n: usize, k: usize, a: *const f64, lda: usize, b: *const f64, ldb: usize, c: *mut f64, ldc: usize) {
        if m == 0 || n == 0 || k == 0 {
            return;
        }
        let t = Instant::now();
        unsafe { self.up.sub_mul(m, n, k, a, lda, b, ldb, c, ldc) };
        self.t.gemm += t.elapsed().as_secs_f64();
    }
}

/// Splits n columns (or rows) into a left part, a multiple of `unit` when possible.
fn split(n: usize, unit: usize) -> usize {
    let h = n / 2;
    if h >= unit { h / unit * unit } else { h.max(1) }
}

/// Elements a column-major rows x cols matrix with leading dimension `ld` spans
/// (`ld * (cols - 1) + rows`; 0 when empty). Panics on overflow, so a huge `ld`
/// cannot wrap around a slice-length check in front of unsafe code.
pub(crate) fn span(rows: usize, cols: usize, ld: usize) -> usize {
    if rows == 0 || cols == 0 {
        return 0;
    }
    ld.checked_mul(cols - 1).and_then(|x| x.checked_add(rows)).expect("matrix size overflows usize")
}

/// P A = L U of the n x n column-major A (lda) in place: L unit lower (below the
/// diagonal), U upper. `ipiv[i]` is the row swapped with row i at step i
/// (0-based, as LAPACK's ipiv minus one). Returns the first column whose pivot is
/// exactly zero, if any (the factorization is completed anyway, as in LAPACK),
/// and the time spent in each part.
pub fn getrf(algo: Algo, up: &mut dyn Update, n: usize, a: &mut [f64], lda: usize, ipiv: &mut [usize]) -> (Option<usize>, Times) {
    getrf_tuned(algo, up, Tuning::from_env(), n, a, lda, ipiv)
}

/// `getrf` with explicit parallel-panel thresholds.
pub fn getrf_tuned(algo: Algo, up: &mut dyn Update, tune: Tuning, n: usize, a: &mut [f64], lda: usize, ipiv: &mut [usize]) -> (Option<usize>, Times) {
    assert!(lda >= n.max(1) && ipiv.len() >= n);
    if n == 0 {
        return (None, Times::default());
    }
    assert!(a.len() >= span(n, n, lda));
    let t0 = Instant::now();
    let h = up.helpers();
    let mut cx = Ctx { up, h, tune, t: Times::default(), info: None };
    let p = a.as_mut_ptr();
    unsafe {
        match algo {
            Algo::Recursive => rgetrf(&mut cx, n, n, p, lda, &mut ipiv[..n], 0),
            Algo::Blocked(nb) => {
                let nb = nb.max(1);
                for j0 in (0..n).step_by(nb) {
                    let jb = nb.min(n - j0);
                    let d = p.add(j0 + j0 * lda);
                    rgetrf(&mut cx, n - j0, jb, d, lda, &mut ipiv[j0..j0 + jb], j0);
                    for x in &mut ipiv[j0..j0 + jb] {
                        *x += j0;
                    }
                    let t = Instant::now();
                    laswp(cx.h, j0, p, lda, &ipiv[j0..j0 + jb], j0);
                    let r = n - j0 - jb;
                    // The last panel has no trailing block, and pointers to it would
                    // lie outside the matrix.
                    if r > 0 {
                        laswp(cx.h, r, p.add((j0 + jb) * lda), lda, &ipiv[j0..j0 + jb], j0);
                    }
                    cx.t.swaps += t.elapsed().as_secs_f64();
                    if r > 0 {
                        trsm_lower_unit(&mut cx, jb, r, d, lda, d.add(jb * lda), lda);
                        cx.gemm(r, r, jb, d.add(jb), lda, d.add(jb * lda), lda, d.add(jb + jb * lda), lda);
                    }
                }
            }
        }
    }
    cx.t.total = t0.elapsed().as_secs_f64();
    (cx.info, cx.t)
}

/// Recursive LU of the m x n block at `a` (m >= n); pivots relative to the block.
/// `col0`: global index of the block's first column (for the zero-pivot report).
unsafe fn rgetrf(cx: &mut Ctx, m: usize, n: usize, a: *mut f64, lda: usize, ipiv: &mut [usize], col0: usize) {
    debug_assert!(m >= n);
    if let Helpers::Pool(threads) = cx.h
        && threads > 1
        && n <= cx.tune.panel_width
        && m >= cx.tune.panel_rows
    {
        let t = Instant::now();
        unsafe { panel_par(cx, threads, m, n, a, lda, ipiv, col0) };
        cx.t.leaves += t.elapsed().as_secs_f64();
        return;
    }
    if n <= BASE {
        let t = Instant::now();
        unsafe { getf2(cx, m, n, a, lda, ipiv, col0) };
        cx.t.leaves += t.elapsed().as_secs_f64();
        return;
    }
    let n1 = split(n, BASE);
    let n2 = n - n1;
    unsafe {
        rgetrf(cx, m, n1, a, lda, &mut ipiv[..n1], col0);
        let t = Instant::now();
        laswp(cx.h, n2, a.add(n1 * lda), lda, &ipiv[..n1], 0);
        cx.t.swaps += t.elapsed().as_secs_f64();
        let a12 = a.add(n1 * lda);
        trsm_lower_unit(cx, n1, n2, a, lda, a12, lda);
        let a22 = a.add(n1 + n1 * lda);
        cx.gemm(m - n1, n2, n1, a.add(n1), lda, a12, lda, a22, lda);
        rgetrf(cx, m - n1, n2, a22, lda, &mut ipiv[n1..n], col0 + n1);
        for x in &mut ipiv[n1..n] {
            *x += n1;
        }
        let t = Instant::now();
        laswp(cx.h, n1, a, lda, &ipiv[n1..n], n1);
        cx.t.swaps += t.elapsed().as_secs_f64();
    }
}

/// Unblocked LU of the m x w block (w <= BASE), as LAPACK's `dgetf2`.
unsafe fn getf2(cx: &mut Ctx, m: usize, w: usize, a: *mut f64, lda: usize, ipiv: &mut [usize], col0: usize) {
    unsafe {
        let col = |j: usize| a.add(j * lda);
        for j in 0..w.min(m) {
            let cj = std::slice::from_raw_parts_mut(col(j), m);
            // First index of the largest |a_ij|, i >= j (as idamax).
            let mut p = j;
            let mut best = cj[j].abs();
            for (i, x) in cj.iter().enumerate().skip(j + 1) {
                if x.abs() > best {
                    best = x.abs();
                    p = i;
                }
            }
            ipiv[j] = p;
            if cj[j] == 0.0 && best == 0.0 {
                cx.info.get_or_insert(col0 + j);
                continue;
            }
            if p != j {
                for c in 0..w {
                    std::ptr::swap(col(c).add(j), col(c).add(p));
                }
            }
            let cj = std::slice::from_raw_parts_mut(col(j), m);
            let piv = cj[j];
            if piv.abs() >= f64::MIN_POSITIVE {
                let r = 1.0 / piv;
                cj[j + 1..].iter_mut().for_each(|x| *x *= r);
            } else {
                cj[j + 1..].iter_mut().for_each(|x| *x /= piv);
            }
            let lj = &*(cj as *const [f64]);
            for c in j + 1..w {
                let cc = std::slice::from_raw_parts_mut(col(c), m);
                let u = cc[j];
                if u != 0.0 {
                    for (x, l) in cc[j + 1..].iter_mut().zip(&lj[j + 1..]) {
                        *x -= l * u;
                    }
                }
            }
        }
    }
}

/// Factors the m x n block at `a` (a narrow node of the recursion) in one job on
/// `threads` threads of the dgemm pool. Same steps and pivots as `rgetrf` (the
/// pivot search finds the first largest |a_ij| as idamax), up to the rounding
/// of the GEMMs inside. Pivots are relative to the block.
#[allow(clippy::too_many_arguments)]
unsafe fn panel_par(cx: &mut Ctx, threads: usize, m: usize, n: usize, a: *mut f64, lda: usize, ipiv: &mut [usize], col0: usize) {
    let slots = threads.min(dgemm::par::pool_size()).max(1);
    let best: Vec<AtomicU64> = (0..slots).map(|_| AtomicU64::new(0)).collect();
    let row: Vec<AtomicUsize> = (0..slots).map(|_| AtomicUsize::new(0)).collect();
    let info = AtomicUsize::new(usize::MAX);
    let zero = AtomicBool::new(false);
    // Sequential GEMMs: each thread updates its own rows.
    let cfg = dgemm::Config::auto();
    let (ap, pp) = (SendPtr(a), SendPtr(ipiv.as_mut_ptr()));
    let np = dgemm::par::team(threads, |tid, np, bar| {
        // Contiguous row ranges, starting on multiples of 8 rows (cache lines).
        let bound = |t: usize| if t >= np { m } else { m * t / np / 8 * 8 };
        let p = Panel { a: ap.get(), lda, m, ipiv: pp.get(), col0, tid, np, r0: bound(tid), r1: bound(tid + 1), bar, best: &best, row: &row, info: &info, zero: &zero, cfg: &cfg };
        unsafe { p.rec(0, n) };
    });
    if np > 1 {
        cx.t.par_panels += 1;
    }
    let i = info.into_inner();
    if i != usize::MAX {
        cx.info.get_or_insert(i);
    }
}

/// One thread's part of a `panel_par` job. Rows `r0..r1` of the block are this
/// thread's: it does all elementwise work on them. Steps that touch other rows
/// (row swaps, the small triangular solve) are done by thread 0 between two
/// barriers.
struct Panel<'a> {
    a: *mut f64,
    lda: usize,
    m: usize,
    /// Pivots, as row indices of the whole block (written by thread 0).
    ipiv: *mut usize,
    col0: usize,
    tid: usize,
    np: usize,
    r0: usize,
    r1: usize,
    bar: &'a dgemm::par::Barrier,
    /// Each thread's pivot candidate for the current column: |a| (bits) and row.
    best: &'a [AtomicU64],
    row: &'a [AtomicUsize],
    /// First zero pivot (global column), usize::MAX if none.
    info: &'a AtomicUsize,
    /// The current column's pivot is zero (set by thread 0).
    zero: &'a AtomicBool,
    cfg: &'a dgemm::Config,
}

impl Panel<'_> {
    unsafe fn at(&self, i: usize, j: usize) -> *mut f64 {
        unsafe { self.a.add(i + j * self.lda) }
    }

    /// This thread's rows among lo..m.
    fn mine(&self, lo: usize) -> (usize, usize) {
        (self.r0.max(lo), self.r1.max(lo))
    }

    /// Columns c0..c0+n (rows c0..m), as `rgetrf`. Every barrier is reached by all
    /// threads: the control flow depends only on n and on the reduced pivots.
    unsafe fn rec(&self, c0: usize, n: usize) {
        if n <= BASE {
            unsafe { self.leaf(c0, n) };
            return;
        }
        let n1 = split(n, BASE);
        let n2 = n - n1;
        unsafe {
            self.rec(c0, n1);
            self.bar.wait();
            if self.tid == 0 {
                let piv = std::slice::from_raw_parts(self.ipiv.add(c0), n1);
                laswp_seq(n2, self.at(0, c0 + n1), self.lda, piv, c0);
                trsm_lower_unit_small(n1, n2, self.at(c0, c0), self.lda, self.at(c0, c0 + n1), self.lda);
            }
            self.bar.wait();
            let (i0, i1) = self.mine(c0 + n1);
            if i1 > i0 {
                dgemm::gemm_col_major(self.cfg, i1 - i0, n2, n1, -1.0, self.at(i0, c0), self.lda, self.at(c0, c0 + n1), self.lda, 1.0, self.at(i0, c0 + n1), self.lda);
            }
            self.rec(c0 + n1, n2);
            self.bar.wait();
            if self.tid == 0 {
                let piv = std::slice::from_raw_parts(self.ipiv.add(c0 + n1), n2);
                laswp_seq(n1, self.at(0, c0), self.lda, piv, c0 + n1);
            }
            // Whatever reads these columns next starts with a barrier (the
            // parent's next step, or the end of the job).
        }
    }

    /// Unblocked elimination of columns c0..c0+w, as `getf2`: per column, a
    /// pivot reduction and the swap (two barriers), then each thread scales and
    /// updates its own rows.
    unsafe fn leaf(&self, c0: usize, w: usize) {
        unsafe {
            for j in c0..(c0 + w).min(self.m) {
                let cj = self.at(0, j);
                // As `getf2`: start from |a_jj| (possibly NaN) and take the first
                // row below it that is strictly larger. Here each thread offers the
                // first maximum of its rows below j (NaN never wins), and thread 0
                // compares the overall one with |a_jj| (read after the barrier:
                // row j may be another thread's, still being updated before it).
                let (i0, i1) = self.mine(j + 1);
                let (mut best, mut p) = (-1.0f64, j);
                for i in i0..i1 {
                    let v = (*cj.add(i)).abs();
                    if v > best {
                        best = v;
                        p = i;
                    }
                }
                self.best[self.tid].store(best.to_bits(), Relaxed);
                self.row[self.tid].store(p, Relaxed);
                self.bar.wait();
                if self.tid == 0 {
                    // Threads hold increasing rows, so taking the first strictly
                    // larger candidate keeps the first index of the maximum.
                    let (mut below, mut p) = (-1.0f64, j);
                    for t in 0..self.np {
                        let b = f64::from_bits(self.best[t].load(Relaxed));
                        if b > below {
                            below = b;
                            p = self.row[t].load(Relaxed);
                        }
                    }
                    let diag = (*cj.add(j)).abs();
                    let (best, p) = if below > diag { (below, p) } else { (diag, j) };
                    let zero = diag == 0.0 && best == 0.0;
                    *self.ipiv.add(j) = p;
                    self.zero.store(zero, Relaxed);
                    if zero {
                        self.info.fetch_min(self.col0 + j, Relaxed);
                    } else if p != j {
                        for c in c0..c0 + w {
                            std::ptr::swap(self.at(j, c), self.at(p, c));
                        }
                    }
                }
                self.bar.wait();
                // Rewritten only after the next column's first barrier, which
                // every thread reaches after this read.
                if self.zero.load(Relaxed) {
                    continue;
                }
                let piv = *cj.add(j);
                let (i0, i1) = self.mine(j + 1);
                if piv.abs() >= f64::MIN_POSITIVE {
                    let r = 1.0 / piv;
                    (i0..i1).for_each(|i| *cj.add(i) *= r);
                } else {
                    (i0..i1).for_each(|i| *cj.add(i) /= piv);
                }
                for c in j + 1..c0 + w {
                    let cc = self.at(0, c);
                    let u = *cc.add(j);
                    if u != 0.0 {
                        for i in i0..i1 {
                            *cc.add(i) -= *cj.add(i) * u;
                        }
                    }
                }
            }
        }
    }
}

/// B = L^-1 B, L small unit lower (n x n), B n x ncols.
unsafe fn trsm_lower_unit_small(n: usize, ncols: usize, l: *const f64, ldl: usize, b: *mut f64, ldb: usize) {
    for c in 0..ncols {
        let bc = unsafe { b.add(c * ldb) };
        for p in 0..n {
            let x = unsafe { *bc.add(p) };
            if x != 0.0 {
                for i in p + 1..n {
                    unsafe { *bc.add(i) -= *l.add(i + p * ldl) * x };
                }
            }
        }
    }
}

#[derive(Clone, Copy)]
struct SendPtr<T>(*mut T);
unsafe impl<T> Send for SendPtr<T> {}
unsafe impl<T> Sync for SendPtr<T> {}
impl<T> SendPtr<T> {
    // A method, so closures capture the whole wrapper and not its raw field.
    fn get(self) -> *mut T {
        self.0
    }
}

/// f(c0, c1) over column ranges covering 0..ncols, on the helper threads.
fn par_cols(h: Helpers, ncols: usize, f: impl Fn(usize, usize) + Sync) {
    let parts = h.threads().min(ncols).max(1);
    if parts == 1 {
        f(0, ncols);
        return;
    }
    match h {
        Helpers::Pool(_) => {
            dgemm::par::run(parts, |q, np| f(ncols * q / np, ncols * (q + 1) / np));
        }
        _ => {
            let f = &f;
            std::thread::scope(|s| {
                for q in 1..parts {
                    s.spawn(move || f(ncols * q / parts, ncols * (q + 1) / parts));
                }
                f(0, ncols / parts);
            });
        }
    }
}

/// Row swaps on `ncols` columns of the block at `a`: for i in order, rows
/// `row0 + i` and `piv[i]` (indices relative to the block). Column by column, so
/// each column is read once; large calls are split by columns over the threads.
unsafe fn laswp(h: Helpers, ncols: usize, a: *mut f64, lda: usize, piv: &[usize], row0: usize) {
    let h = if ncols * piv.len() >= PAR_SWAPS { h } else { Helpers::Serial };
    let a = SendPtr(a);
    par_cols(h, ncols, |c0, c1| unsafe { laswp_seq(c1 - c0, a.get().add(c0 * lda), lda, piv, row0) });
}

unsafe fn laswp_seq(ncols: usize, a: *mut f64, lda: usize, piv: &[usize], row0: usize) {
    for c in 0..ncols {
        let col = unsafe { a.add(c * lda) };
        for (i, &p) in piv.iter().enumerate() {
            let r = row0 + i;
            if p != r {
                unsafe { std::ptr::swap(col.add(r), col.add(p)) };
            }
        }
    }
}

/// B = L^-1 B, L unit lower n1 x n1 (only below the diagonal read), B n1 x n2.
unsafe fn trsm_lower_unit(cx: &mut Ctx, n1: usize, n2: usize, l: *const f64, ldl: usize, b: *mut f64, ldb: usize) {
    if n1 == 0 || n2 == 0 {
        return;
    }
    if n1 <= TRSM_BASE {
        let t = Instant::now();
        unsafe { subst_par::<false>(cx.h, n1, n2, l, ldl, b, ldb) };
        cx.t.trsm_leaves += t.elapsed().as_secs_f64();
        return;
    }
    let h = split(n1, TRSM_BASE);
    unsafe {
        trsm_lower_unit(cx, h, n2, l, ldl, b, ldb);
        cx.gemm(n1 - h, n2, h, l.add(h), ldl, b, ldb, b.add(h), ldb);
        trsm_lower_unit(cx, n1 - h, n2, l.add(h + h * ldl), ldl, b.add(h), ldb);
    }
}

/// B = U^-1 B, U upper n1 x n1 (non-unit), B n1 x n2.
unsafe fn trsm_upper(cx: &mut Ctx, n1: usize, n2: usize, u: *const f64, ldu: usize, b: *mut f64, ldb: usize) {
    if n1 == 0 || n2 == 0 {
        return;
    }
    if n1 <= TRSM_BASE {
        let t = Instant::now();
        unsafe { subst_par::<true>(cx.h, n1, n2, u, ldu, b, ldb) };
        cx.t.trsm_leaves += t.elapsed().as_secs_f64();
        return;
    }
    let h = split(n1, TRSM_BASE);
    unsafe {
        trsm_upper(cx, n1 - h, n2, u.add(h + h * ldu), ldu, b.add(h), ldb);
        cx.gemm(h, n2, n1 - h, u.add(h * ldu), ldu, b.add(h), ldb, b, ldb);
        trsm_upper(cx, h, n2, u, ldu, b, ldb);
    }
}

unsafe fn subst_par<const UPPER: bool>(h: Helpers, n: usize, ncols: usize, t: *const f64, ldt: usize, b: *mut f64, ldb: usize) {
    let h = if n * n * ncols >= PAR_SUBST { h } else { Helpers::Serial };
    let (t, b) = (SendPtr(t as *mut f64), SendPtr(b));
    // Whole groups of 8 columns per thread.
    let groups = ncols.div_ceil(8);
    par_cols(h, groups, |g0, g1| unsafe {
        let (c0, c1) = (g0 * 8, (g1 * 8).min(ncols));
        subst::<UPPER>(n, c1 - c0, t.get(), ldt, b.get().add(c0 * ldb), ldb)
    });
}

/// Substitution leaf (n <= TRSM_BASE): forward with a unit lower triangle, or
/// backward with a non-unit upper one. Eight columns of B at a time, held as
/// x[row][lane], so the inner loop is one vector FMA per row.
unsafe fn subst<const UPPER: bool>(n: usize, ncols: usize, t: *const f64, ldt: usize, b: *mut f64, ldb: usize) {
    const L: usize = 8;
    debug_assert!(n <= TRSM_BASE);
    let tt = |i: usize, j: usize| unsafe { *t.add(i + j * ldt) };
    let mut j0 = 0;
    while j0 < ncols {
        let lanes = L.min(ncols - j0);
        let mut x = [[0.0f64; L]; TRSM_BASE];
        for lane in 0..lanes {
            let c = unsafe { b.add((j0 + lane) * ldb) };
            for (i, row) in x.iter_mut().enumerate().take(n) {
                row[lane] = unsafe { *c.add(i) };
            }
        }
        if UPPER {
            for p in (0..n).rev() {
                // As in getf2: the reciprocal of a subnormal pivot overflows.
                let d = tt(p, p);
                let xp: [f64; L] = if d.abs() >= f64::MIN_POSITIVE {
                    let r = 1.0 / d;
                    std::array::from_fn(|q| x[p][q] * r)
                } else {
                    std::array::from_fn(|q| x[p][q] / d)
                };
                x[p] = xp;
                for (i, row) in x.iter_mut().enumerate().take(p) {
                    let u = tt(i, p);
                    for q in 0..L {
                        row[q] -= u * xp[q];
                    }
                }
            }
        } else {
            for p in 0..n {
                let xp = x[p];
                for (i, row) in x.iter_mut().enumerate().take(n).skip(p + 1) {
                    let l = tt(i, p);
                    for q in 0..L {
                        row[q] -= l * xp[q];
                    }
                }
            }
        }
        for lane in 0..lanes {
            let c = unsafe { b.add((j0 + lane) * ldb) };
            for (i, row) in x.iter().enumerate().take(n) {
                unsafe { *c.add(i) = row[lane] };
            }
        }
        j0 += L;
    }
}

/// Solves A X = B with the factors of `getrf` (n x n, lda) for B (n x nrhs, ldb)
/// in place: row swaps, then L and U solves. Returns the time spent in each part.
#[allow(clippy::too_many_arguments)]
pub fn getrs(up: &mut dyn Update, n: usize, nrhs: usize, lu: &[f64], lda: usize, ipiv: &[usize], b: &mut [f64], ldb: usize) -> Times {
    assert!(lda >= n.max(1) && ldb >= n.max(1) && ipiv.len() >= n);
    if n == 0 || nrhs == 0 {
        return Times::default();
    }
    assert!(lu.len() >= span(n, n, lda) && b.len() >= span(n, nrhs, ldb));
    assert!(ipiv[..n].iter().enumerate().all(|(i, &p)| p >= i && p < n), "ipiv is not from getrf");
    let t0 = Instant::now();
    let h = up.helpers();
    let mut cx = Ctx { up, h, tune: Tuning::from_env(), t: Times::default(), info: None };
    let (l, bp) = (lu.as_ptr(), b.as_mut_ptr());
    unsafe {
        let t = Instant::now();
        laswp(cx.h, nrhs, bp, ldb, &ipiv[..n], 0);
        cx.t.swaps += t.elapsed().as_secs_f64();
        trsm_lower_unit(&mut cx, n, nrhs, l, lda, bp, ldb);
        trsm_upper(&mut cx, n, nrhs, l, lda, bp, ldb);
    }
    cx.t.total = t0.elapsed().as_secs_f64();
    cx.t
}

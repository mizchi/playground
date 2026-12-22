//! BLIS-style DGEMM in Rust: 5 loops + packing + ISA-specific micro-kernels.
//!
//! ```text
//! for jc in 0..n step NC          (B block -> L3)
//!   for pc in 0..k step KC        pack B[pc.., jc..]   (parallel over NR panels)
//!     for ic in 0..m step MC      pack A[ic.., pc..]   (parallel over MC blocks)
//!       for jr in 0..nc step NR   (B micro-panel -> L1)
//!         for ir in 0..mc step MR micro-kernel
//! ```
//!
//! Parallel backends: `Pool` (default; persistent spinning workers, one
//! dispatch per call, phases separated by a spin barrier) or `Rayon`
//! (two fork-joins per (jc, pc) iteration), kept for comparison.

mod buf;
pub mod kernels;
mod pack;
mod pool;

/// The GEMM's own thread pool, for work around the GEMMs (row swaps, panel
/// factorizations, ...). Running it here instead of on other threads keeps one
/// set of threads: they are awake after a GEMM (they spin before parking) and
/// nothing competes with them for the cores.
pub mod par {
    /// Runs `f(tid, np)` on `np = min(threads, pool size)` participants of the
    /// GEMM pool (the caller is tid 0) and returns `np` once all are done. If that
    /// is 1, or the pool is busy (called from inside a job or concurrently with a
    /// GEMM), runs `f(0, 1)` on the caller and returns 1. `np` is fixed before `f`
    /// starts, so `f` can split work by it and use a [`Barrier`] of `np`.
    pub fn run<F: Fn(usize, usize) + Sync>(threads: usize, f: F) -> usize {
        match super::pool::global().lease(threads) {
            Some(lease) => {
                let np = lease.participants();
                lease.run(f);
                np
            }
            None => {
                f(0, 1);
                1
            }
        }
    }

    /// [`run`] with a [`Barrier`] for exactly the participants that run (1 when
    /// the pool was busy): `f(tid, np, barrier)`. If a participant panics, the
    /// barrier is poisoned so the others stop waiting, and the panic is re-raised
    /// on the caller; the pool stays usable.
    pub fn team<F: Fn(usize, usize, &Barrier) + Sync>(threads: usize, f: F) -> usize {
        match super::pool::global().lease(threads) {
            Some(lease) => {
                let np = lease.participants();
                let barrier = Barrier::new(np);
                lease.run(|tid, np| {
                    let _poison = PoisonOnUnwind(&barrier);
                    f(tid, np, &barrier)
                });
                np
            }
            None => {
                f(0, 1, &Barrier::new(1));
                1
            }
        }
    }

    /// Participants including the caller (`DGEMM_THREADS`, else the CPU count).
    pub fn pool_size() -> usize {
        super::pool::global().size()
    }

    struct PoisonOnUnwind<'a>(&'a Barrier);

    impl Drop for PoisonOnUnwind<'_> {
        fn drop(&mut self) {
            if std::thread::panicking() {
                self.0.0.poison();
            }
        }
    }

    /// Spin barrier for the `np` participants of one [`run`]. Every participant
    /// must reach the same sequence of waits.
    pub struct Barrier(super::pool::Barrier);

    impl Barrier {
        pub fn new(np: usize) -> Self {
            Self(super::pool::Barrier::new(np))
        }
        pub fn wait(&self) {
            self.0.wait()
        }
    }
}

use buf::AlignedBuf;
use kernels::{KernelDesc, MAX_MR, MAX_NR};
use rayon::prelude::*;
use std::cell::RefCell;

pub const DEFAULT_SMALL_MAX: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Backend {
    /// Persistent spinning thread pool (`src/pool.rs`).
    Pool,
    /// rayon global pool, fork-join per phase.
    Rayon,
}

#[derive(Clone, Copy, Debug)]
pub struct Blocking {
    pub mc: usize,
    pub kc: usize,
    pub nc: usize,
}

#[derive(Clone, Copy)]
pub struct Config {
    pub kernel: &'static KernelDesc,
    pub blocking: Blocking,
    /// 1 = sequential. >1 = parallel. With `Backend::Pool` at most this many
    /// threads run. With `Backend::Rayon` it only sets how the work is split:
    /// the tasks run on the current rayon pool, so to cap the threads call
    /// from inside `rayon::ThreadPool::install` of a pool that size.
    pub threads: usize,
    pub backend: Backend,
    /// Problems with max(m, n, k) <= small_max (and column-major A and C) skip
    /// packing and use the masked direct kernels. 0 disables the path.
    pub small_max: usize,
}

impl Config {
    pub fn new(kernel: &'static KernelDesc) -> Self {
        let (mc, kc, nc) = kernel.blocking;
        let small_max = std::env::var("DGEMM_SMALL_MAX").ok().and_then(|v| v.parse().ok()).unwrap_or(DEFAULT_SMALL_MAX);
        let backend = match std::env::var("DGEMM_BACKEND").as_deref() {
            Ok("rayon") => Backend::Rayon,
            _ => Backend::Pool,
        };
        Self { kernel, blocking: Blocking { mc, kc, nc }, threads: 1, small_max, backend }
    }
    /// Best available kernel, or the one named by `DGEMM_KERNEL`.
    pub fn auto() -> Self {
        let kd = std::env::var("DGEMM_KERNEL").ok().and_then(|n| kernels::by_name(&n)).unwrap_or_else(kernels::best);
        Self::new(kd)
    }
    pub fn threads(mut self, t: usize) -> Self {
        self.threads = t.max(1);
        self
    }
    pub fn backend(mut self, b: Backend) -> Self {
        self.backend = b;
        self
    }
    pub fn small_max(mut self, v: usize) -> Self {
        self.small_max = v;
        self
    }
    pub fn blocking(mut self, mc: usize, kc: usize, nc: usize) -> Self {
        self.blocking = Blocking { mc, kc, nc };
        self
    }
}

/// Read-only strided matrix view: element (i, j) is `data[i*rs + j*cs]`.
/// Layout is a runtime value, so transposes and row/column-major are free.
#[derive(Clone, Copy)]
pub struct MatRef<'a> {
    data: &'a [f64],
    rows: usize,
    cols: usize,
    rs: usize,
    cs: usize,
}

/// Mutable strided matrix view. The constructor rejects layouts where two
/// elements alias, so a `MatMut` is always safe to write in parallel by rows.
pub struct MatMut<'a> {
    data: &'a mut [f64],
    rows: usize,
    cols: usize,
    rs: usize,
    cs: usize,
}

fn check_bounds(len: usize, rows: usize, cols: usize, rs: usize, cs: usize) {
    if rows > 0 && cols > 0 {
        let last = (rows - 1).checked_mul(rs).and_then(|r| (cols - 1).checked_mul(cs).and_then(|c| r.checked_add(c)));
        let last = last.expect("matrix view offset overflows usize");
        assert!(last < len, "matrix view out of bounds ({last} >= {len})");
    }
}

impl<'a> MatRef<'a> {
    pub fn new(data: &'a [f64], rows: usize, cols: usize, rs: usize, cs: usize) -> Self {
        check_bounds(data.len(), rows, cols, rs, cs);
        Self { data, rows, cols, rs, cs }
    }
    pub fn col_major(data: &'a [f64], rows: usize, cols: usize, ld: usize) -> Self {
        assert!(ld >= rows.max(1));
        Self::new(data, rows, cols, 1, ld)
    }
    pub fn row_major(data: &'a [f64], rows: usize, cols: usize, ld: usize) -> Self {
        assert!(ld >= cols.max(1));
        Self::new(data, rows, cols, ld, 1)
    }
    pub fn t(self) -> Self {
        Self { rows: self.cols, cols: self.rows, rs: self.cs, cs: self.rs, ..self }
    }
    pub fn rows(&self) -> usize {
        self.rows
    }
    pub fn cols(&self) -> usize {
        self.cols
    }
    pub fn get(&self, i: usize, j: usize) -> f64 {
        assert!(i < self.rows && j < self.cols);
        self.data[i * self.rs + j * self.cs]
    }
}

impl<'a> MatMut<'a> {
    pub fn new(data: &'a mut [f64], rows: usize, cols: usize, rs: usize, cs: usize) -> Self {
        check_bounds(data.len(), rows, cols, rs, cs);
        let injective = rows <= 1 && cols <= 1
            || rows <= 1 && cs >= 1
            || cols <= 1 && rs >= 1
            || rs >= 1 && rows.checked_mul(rs).is_some_and(|w| cs >= w)
            || cs >= 1 && cols.checked_mul(cs).is_some_and(|w| rs >= w);
        assert!(injective, "MatMut layout aliases elements");
        Self { data, rows, cols, rs, cs }
    }
    pub fn col_major(data: &'a mut [f64], rows: usize, cols: usize, ld: usize) -> Self {
        assert!(ld >= rows.max(1));
        Self::new(data, rows, cols, 1, ld)
    }
    pub fn row_major(data: &'a mut [f64], rows: usize, cols: usize, ld: usize) -> Self {
        assert!(ld >= cols.max(1));
        Self::new(data, rows, cols, ld, 1)
    }
    pub fn rb(&self) -> MatRef<'_> {
        MatRef { data: self.data, rows: self.rows, cols: self.cols, rs: self.rs, cs: self.cs }
    }
}

/// C = alpha * A * B + beta * C. With beta == 0, C is overwritten without being read.
pub fn gemm(cfg: &Config, alpha: f64, a: MatRef, b: MatRef, beta: f64, c: MatMut) {
    assert_eq!(a.cols, b.rows, "inner dimensions differ");
    assert_eq!(c.rows, a.rows, "C rows");
    assert_eq!(c.cols, b.cols, "C cols");
    unsafe {
        gemm_raw(
            cfg,
            c.rows,
            c.cols,
            a.cols,
            alpha,
            a.data.as_ptr(),
            a.rs,
            a.cs,
            b.data.as_ptr(),
            b.rs,
            b.cs,
            beta,
            c.data.as_mut_ptr(),
            c.rs,
            c.cs,
        )
    }
}

/// C = alpha * A * B + beta * C on column-major blocks given by pointers and
/// leading dimensions: for callers whose blocks are parts of one buffer (the
/// blocks of an LU factorization), which safe views cannot express.
///
/// # Safety
/// A (m x k, lda), B (k x n, ldb) and C (m x n, ldc) must be valid for reads
/// (C also for writes), and C must not overlap A or B. A and B may overlap.
#[allow(clippy::too_many_arguments)]
pub unsafe fn gemm_col_major(cfg: &Config, m: usize, n: usize, k: usize, alpha: f64, a: *const f64, lda: usize, b: *const f64, ldb: usize, beta: f64, c: *mut f64, ldc: usize) {
    unsafe { gemm_raw(cfg, m, n, k, alpha, a, 1, lda, b, 1, ldb, beta, c, 1, ldc) }
}

/// Reference triple loop (for tests and as the slowest baseline).
pub fn gemm_naive(alpha: f64, a: MatRef, b: MatRef, beta: f64, c: MatMut) {
    let (m, n, k) = (c.rows, c.cols, a.cols);
    for j in 0..n {
        for i in 0..m {
            let mut s = 0.0;
            for p in 0..k {
                s += a.data[i * a.rs + p * a.cs] * b.data[p * b.rs + j * b.cs];
            }
            let cij = &mut c.data[i * c.rs + j * c.cs];
            *cij = if beta == 0.0 { alpha * s } else { alpha * s + beta * *cij };
        }
    }
}

#[derive(Clone, Copy)]
struct Ptr<T>(*mut T);
unsafe impl<T> Send for Ptr<T> {}
unsafe impl<T> Sync for Ptr<T> {}
impl<T> Ptr<T> {
    // A method (not field access) so closures capture the whole Send wrapper.
    fn get(self) -> *mut T {
        self.0
    }
}

/// Benchmark helper: one empty parallel dispatch (fork + one barrier + join)
/// on the given backend. Returns false if the pool was busy.
#[doc(hidden)]
pub fn noop_dispatch(backend: Backend, threads: usize) -> bool {
    match backend {
        Backend::Rayon => {
            (0..threads).into_par_iter().for_each(|i| {
                std::hint::black_box(i);
            });
            true
        }
        Backend::Pool => match pool::global().lease(threads) {
            Some(lease) => {
                let barrier = pool::Barrier::new(lease.participants());
                lease.run(|_, _| barrier.wait());
                true
            }
            None => false,
        },
    }
}

thread_local! {
    static A_BUF: RefCell<AlignedBuf> = const { RefCell::new(AlignedBuf::new()) };
    static B_BUF: RefCell<AlignedBuf> = const { RefCell::new(AlignedBuf::new()) };
}

#[allow(clippy::too_many_arguments)]
unsafe fn gemm_raw(
    cfg: &Config,
    m: usize,
    n: usize,
    k: usize,
    alpha: f64,
    a: *const f64,
    rsa: usize,
    csa: usize,
    b: *const f64,
    rsb: usize,
    csb: usize,
    beta: f64,
    c: *mut f64,
    rsc: usize,
    csc: usize,
) {
    unsafe {
        if m == 0 || n == 0 {
            return;
        }
        if k == 0 || alpha == 0.0 {
            for j in 0..n {
                for i in 0..m {
                    let p = c.add(i * rsc + j * csc);
                    *p = if beta == 0.0 { 0.0 } else { beta * *p };
                }
            }
            return;
        }
        if rsa == 1 && rsc == 1 && m.max(n).max(k) <= cfg.small_max {
            if let Some(table) = kernels::direct_table() {
                let lease = if cfg.threads > 1 && cfg.backend == Backend::Pool && m * n * k >= SMALL_PAR_MIN_FLOPS / 2 {
                    pool::global().lease(cfg.threads)
                } else {
                    None
                };
                gemm_small(table, lease, m, n, k, alpha, a, csa, b, rsb, csb, beta, c, csc);
                return;
            }
        }
        let kd = cfg.kernel;
        // Config::new accepts any descriptor; the CPU may lack its ISA.
        assert!((kd.available)(), "kernel {} is not supported on this CPU", kd.name);
        let (mr, nr) = (kd.mr, kd.nr);
        let kc = cfg.blocking.kc.max(1);
        let nc = cfg.blocking.nc.next_multiple_of(nr);
        let lease = if cfg.threads > 1 && cfg.backend == Backend::Pool { pool::global().lease(cfg.threads) } else { None };
        let nthreads = match (cfg.threads > 1, cfg.backend) {
            (false, _) => 1,
            (true, Backend::Pool) => lease.as_ref().map_or(1, |l| l.participants()),
            (true, Backend::Rayon) => cfg.threads.min(rayon::current_num_threads()),
        };
        let par = nthreads > 1;
        let mc = if par { cfg.blocking.mc.min(m.div_ceil(nthreads).next_multiple_of(mr)) } else { cfg.blocking.mc }.next_multiple_of(mr);
        let nblocks = m.div_ceil(mc);

        let (a, b, c) = (Ptr(a as *mut f64), Ptr(b as *mut f64), Ptr(c));

        // Per-(jc, pc) iteration plan; every participant computes the same one.
        #[derive(Clone, Copy)]
        struct Step {
            jc: usize,
            pc: usize,
            nb: usize,
            kb: usize,
            npanels: usize,
            col_parts: usize,
            panels_per_part: usize,
            ntasks: usize,
            beta: f64,
        }
        let steps = || {
            (0..n).step_by(nc).flat_map(move |jc| {
                (0..k).step_by(kc).map(move |pc| {
                    let nb = nc.min(n - jc);
                    let npanels = nb.div_ceil(nr);
                    // Tasks = (row block) x (column chunk). Splitting columns too gives
                    // >= 4 tasks per thread so dynamic scheduling can even out the load;
                    // the price is packing the same A block once per column chunk.
                    let col_parts = if par { (4 * nthreads).div_ceil(nblocks).clamp(1, npanels) } else { 1 };
                    let panels_per_part = npanels.div_ceil(col_parts);
                    let col_parts = npanels.div_ceil(panels_per_part);
                    Step {
                        jc,
                        pc,
                        nb,
                        kb: kc.min(k - pc),
                        npanels,
                        col_parts,
                        panels_per_part,
                        ntasks: nblocks * col_parts,
                        beta: if pc == 0 { beta } else { 1.0 },
                    }
                })
            })
        };

        B_BUF.with_borrow_mut(|bbuf| {
            let bp = Ptr(bbuf.get(nc.min(n.next_multiple_of(nr)) * kc.min(k)));
            let pack_panel = |s: &Step, q: usize| {
                let bsrc = b.get().add(s.pc * rsb + s.jc * csb);
                pack::pack_b_panel(nr, s.nb, s.kb, q * nr, bsrc, rsb, csb, bp.get().add(q * nr * s.kb));
            };
            let do_task = |s: &Step, t: usize| {
                let (blk, part) = (t / s.col_parts, t % s.col_parts);
                let ic = blk * mc;
                let mb = mc.min(m - ic);
                let j0 = part * s.panels_per_part * nr;
                let nbp = (s.panels_per_part * nr).min(s.nb - j0);
                A_BUF.with_borrow_mut(|abuf| {
                    let ap = abuf.get(mb.next_multiple_of(mr) * s.kb);
                    pack::pack_a(mr, mb, s.kb, a.get().add(ic * rsa + s.pc * csa), rsa, csa, ap);
                    macro_kernel(kd, mb, nbp, s.kb, alpha, ap, bp.get().add(j0 * s.kb), s.beta, c.get().add(ic * rsc + (s.jc + j0) * csc), rsc, csc);
                });
            };

            if !par {
                for s in steps() {
                    (0..s.npanels).for_each(|q| pack_panel(&s, q));
                    (0..s.ntasks).for_each(|t| do_task(&s, t));
                }
            } else if cfg.backend == Backend::Rayon {
                for s in steps() {
                    (0..s.npanels).into_par_iter().for_each(|q| pack_panel(&s, q));
                    (0..s.ntasks).into_par_iter().for_each(|t| do_task(&s, t));
                }
            } else {
                use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
                let lease = lease.expect("par with Pool backend implies a lease");
                let barrier = pool::Barrier::new(nthreads);
                let (next_panel, next_task) = (AtomicUsize::new(0), AtomicUsize::new(0));
                lease.run(|tid, np| {
                    debug_assert_eq!(np, nthreads);
                    for s in steps() {
                        // Phase 1: pack B (panels claimed dynamically).
                        loop {
                            let q = next_panel.fetch_add(1, Relaxed);
                            if q >= s.npanels {
                                break;
                            }
                            pack_panel(&s, q);
                        }
                        barrier.wait();
                        // Nobody touches next_panel again before the next barrier.
                        if tid == 0 {
                            next_panel.store(0, Relaxed);
                        }
                        // Phase 2: pack A + compute.
                        loop {
                            let t = next_task.fetch_add(1, Relaxed);
                            if t >= s.ntasks {
                                break;
                            }
                            do_task(&s, t);
                        }
                        // Everyone must be done with the packed B before it is overwritten.
                        barrier.wait();
                        if tid == 0 {
                            next_task.store(0, Relaxed);
                        }
                    }
                });
            }
        });
    }
}

/// The direct path goes parallel (pool backend only) from this many flops on.
pub const SMALL_PAR_MIN_FLOPS: usize = 2 * 96 * 96 * 96;

/// Small problems: no packing, 24x8 tiles straight from the column-major inputs.
/// With a lease, tiles are claimed dynamically by the pool's participants.
#[allow(clippy::too_many_arguments)]
unsafe fn gemm_small(
    table: &[[kernels::DirectFn; 8]; 3],
    lease: Option<pool::Lease<'_>>,
    m: usize,
    n: usize,
    k: usize,
    alpha: f64,
    a: *const f64,
    lda: usize,
    b: *const f64,
    rsb: usize,
    csb: usize,
    beta: f64,
    c: *mut f64,
    ldc: usize,
) {
    let (a, b, c) = (Ptr(a as *mut f64), Ptr(b as *mut f64), Ptr(c));
    let row_tiles = m.div_ceil(24);
    let ntiles = row_tiles * n.div_ceil(8);
    let tile = |t: usize| unsafe {
        let (ir, jr) = ((t % row_tiles) * 24, (t / row_tiles) * 8);
        let (rows, nrb) = (24.min(m - ir), 8.min(n - jr));
        let f = table[rows.div_ceil(8) - 1][nrb - 1];
        f(k, alpha, a.get().add(ir), lda, b.get().add(jr * csb), rsb, csb, beta, c.get().add(ir + jr * ldc), ldc, rows);
    };
    match lease {
        None => (0..ntiles).for_each(tile),
        Some(lease) => {
            use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
            let next = AtomicUsize::new(0);
            lease.run(|_, _| {
                loop {
                    let t = next.fetch_add(1, Relaxed);
                    if t >= ntiles {
                        break;
                    }
                    tile(t);
                }
            });
        }
    }
}

#[allow(clippy::too_many_arguments)]
unsafe fn macro_kernel(
    kd: &KernelDesc,
    mb: usize,
    nb: usize,
    kb: usize,
    alpha: f64,
    ap: *const f64,
    bp: *const f64,
    beta: f64,
    c: *mut f64,
    rsc: usize,
    csc: usize,
) {
    unsafe {
        let (mr, nr) = (kd.mr, kd.nr);
        for jr in (0..nb).step_by(nr) {
            let nrb = nr.min(nb - jr);
            let b_panel = bp.add(jr * kb);
            for ir in (0..mb).step_by(mr) {
                let mrb = mr.min(mb - ir);
                let a_panel = ap.add(ir * kb);
                let ct = c.add(ir * rsc + jr * csc);
                if mrb == mr && nrb == nr {
                    (kd.f)(kb, alpha, a_panel, b_panel, beta, ct, rsc, csc);
                } else {
                    // Edge tile: compute the full tile into scratch, copy the valid part.
                    let mut t = [0.0f64; MAX_MR * MAX_NR];
                    (kd.f)(kb, alpha, a_panel, b_panel, 0.0, t.as_mut_ptr(), 1, mr);
                    for j in 0..nrb {
                        for i in 0..mrb {
                            let p = ct.add(i * rsc + j * csc);
                            let v = t[i + j * mr];
                            *p = if beta == 0.0 { v } else { v + beta * *p };
                        }
                    }
                }
            }
        }
    }
}

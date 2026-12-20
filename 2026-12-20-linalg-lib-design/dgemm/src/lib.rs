//! BLIS-style DGEMM in Rust: 5 loops + packing + ISA-specific micro-kernels.
//!
//! ```text
//! for jc in 0..n step NC          (B block -> L3)
//!   for pc in 0..k step KC        pack B[pc.., jc..]   (parallel over NR panels)
//!     for ic in 0..m step MC      pack A[ic.., pc..]   (parallel over MC blocks)
//!       for jr in 0..nc step NR   (B micro-panel -> L1)
//!         for ir in 0..mc step MR micro-kernel
//! ```

mod buf;
pub mod kernels;
mod pack;

use buf::AlignedBuf;
use kernels::{KernelDesc, MAX_MR, MAX_NR};
use rayon::prelude::*;
use std::cell::RefCell;

pub const DEFAULT_SMALL_MAX: usize = 128;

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
    /// 1 = sequential. >1 = run on the rayon global pool (its size decides the split).
    pub threads: usize,
    /// Problems with max(m, n, k) <= small_max (and column-major A and C) skip
    /// packing and use the masked direct kernels. 0 disables the path.
    pub small_max: usize,
}

impl Config {
    pub fn new(kernel: &'static KernelDesc) -> Self {
        let (mc, kc, nc) = kernel.blocking;
        let small_max = std::env::var("DGEMM_SMALL_MAX").ok().and_then(|v| v.parse().ok()).unwrap_or(DEFAULT_SMALL_MAX);
        Self { kernel, blocking: Blocking { mc, kc, nc }, threads: 1, small_max }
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
        let last = (rows - 1) * rs + (cols - 1) * cs;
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
            || rs >= 1 && cs >= rows * rs
            || cs >= 1 && rs >= cols * cs;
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
                gemm_small(table, m, n, k, alpha, a, csa, b, rsb, csb, beta, c, csc);
                return;
            }
        }
        let kd = cfg.kernel;
        let (mr, nr) = (kd.mr, kd.nr);
        let kc = cfg.blocking.kc.max(1);
        let nc = cfg.blocking.nc.next_multiple_of(nr);
        let par = cfg.threads > 1;
        let nthreads = if par { rayon::current_num_threads() } else { 1 };
        let mc = if par {
            cfg.blocking.mc.min(m.div_ceil(nthreads).next_multiple_of(mr))
        } else {
            cfg.blocking.mc
        }
        .next_multiple_of(mr);

        let (a, b, c) = (Ptr(a as *mut f64), Ptr(b as *mut f64), Ptr(c));

        B_BUF.with_borrow_mut(|bbuf| {
            let bp_cap = nc.min(n.next_multiple_of(nr)) * kc.min(k);
            let bp = Ptr(bbuf.get(bp_cap));
            for jc in (0..n).step_by(nc) {
                let nb = nc.min(n - jc);
                let npanels = nb.div_ceil(nr);
                for pc in (0..k).step_by(kc) {
                    let kb = kc.min(k - pc);
                    let beta_eff = if pc == 0 { beta } else { 1.0 };
                    let bsrc = Ptr(b.get().add(pc * rsb + jc * csb));
                    let pack_panel = |q: usize| {
                        pack::pack_b_panel(nr, nb, kb, q * nr, bsrc.get(), rsb, csb, bp.get().add(q * nr * kb));
                    };
                    if par {
                        (0..npanels).into_par_iter().for_each(pack_panel);
                    } else {
                        (0..npanels).for_each(pack_panel);
                    }

                    // Tasks = (row block) x (column chunk). Splitting columns too gives
                    // >= 4 tasks per thread so work-stealing can even out the load;
                    // the price is packing the same A block once per column chunk.
                    let nblocks = m.div_ceil(mc);
                    let col_parts = if par { (4 * nthreads).div_ceil(nblocks).clamp(1, npanels) } else { 1 };
                    let panels_per_part = npanels.div_ceil(col_parts);
                    let col_parts = npanels.div_ceil(panels_per_part);
                    let do_task = |t: usize| {
                        let (blk, part) = (t / col_parts, t % col_parts);
                        let ic = blk * mc;
                        let mb = mc.min(m - ic);
                        let j0 = part * panels_per_part * nr;
                        let nbp = (panels_per_part * nr).min(nb - j0);
                        A_BUF.with_borrow_mut(|abuf| {
                            let ap = abuf.get(mb.next_multiple_of(mr) * kb);
                            pack::pack_a(mr, mb, kb, a.get().add(ic * rsa + pc * csa), rsa, csa, ap);
                            macro_kernel(kd, mb, nbp, kb, alpha, ap, bp.get().add(j0 * kb), beta_eff, c.get().add(ic * rsc + (jc + j0) * csc), rsc, csc);
                        });
                    };
                    let ntasks = nblocks * col_parts;
                    if par {
                        (0..ntasks).into_par_iter().for_each(do_task);
                    } else {
                        (0..ntasks).for_each(do_task);
                    }
                }
            }
        });
    }
}

/// Small problems: no packing, 24x8 tiles straight from the column-major inputs.
#[allow(clippy::too_many_arguments)]
unsafe fn gemm_small(
    table: &[[kernels::DirectFn; 8]; 3],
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
    unsafe {
        for jr in (0..n).step_by(8) {
            let nrb = 8.min(n - jr);
            for ir in (0..m).step_by(24) {
                let rows = 24.min(m - ir);
                let f = table[rows.div_ceil(8) - 1][nrb - 1];
                f(k, alpha, a.add(ir), lda, b.add(jr * csb), rsb, csb, beta, c.add(ir + jr * ldc), ldc, rows);
            }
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

//! The GEMM under the factorization: C -= A * B on column-major blocks.
//!
//! The blocks of an LU step are parts of one matrix (A21, A12 and A22 interleave
//! in memory), so the interface takes pointers and leading dimensions, not
//! slices.

use ozaki::auto::{Auto, NativeGemm, Path, Policy};
use ozaki::cblas::Cblas;
use std::sync::Arc;
use std::time::Instant;

/// Threads for the work around the GEMMs: large row swaps, substitution leaves
/// and (with `Pool`) the panel factorizations.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Helpers {
    /// The calling thread only.
    Serial,
    /// Scoped threads spawned for each large call (`std::thread::scope`).
    Scope(usize),
    /// The dgemm crate's pool (`dgemm::par`): the threads its GEMMs run on. Panels
    /// are factored in parallel (rows split over the threads, see `lu.rs`).
    Pool(usize),
}

impl Helpers {
    pub fn threads(self) -> usize {
        match self {
            Helpers::Serial => 1,
            Helpers::Scope(t) | Helpers::Pool(t) => t.max(1),
        }
    }

    /// `serial`, `scope:N` or `pool:N`.
    pub fn parse(s: &str) -> Option<Self> {
        let n = |v: &str| v.parse().ok();
        match s.split_once(':') {
            None if s == "serial" => Some(Helpers::Serial),
            Some(("scope", v)) => n(v).map(Helpers::Scope),
            Some(("pool", v)) => n(v).map(Helpers::Pool),
            _ => None,
        }
    }
}

impl std::fmt::Display for Helpers {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Helpers::Serial => write!(f, "serial"),
            Helpers::Scope(t) => write!(f, "scope:{t}"),
            Helpers::Pool(t) => write!(f, "pool:{t}"),
        }
    }
}

/// C -= A * B, column-major.
pub trait Update {
    fn name(&self) -> String;
    fn threads(&self) -> usize;
    /// Threads for the work around the GEMMs. Other threads than the GEMM
    /// library's compete with its threads while they still spin after a call
    /// (4 threads, MKL with GNU OpenMP active wait, scoped helpers: n = 8192 took
    /// 2.4x as long), so the default is `Serial`; the dgemm crate shares its pool.
    fn helpers(&self) -> Helpers {
        Helpers::Serial
    }
    /// # Safety
    /// A (m x k, lda), B (k x n, ldb) and C (m x n, ldc) must be valid; C must not
    /// overlap A or B (A and B may overlap), and nothing else may access C during
    /// the call.
    #[allow(clippy::too_many_arguments)]
    unsafe fn sub_mul(&mut self, m: usize, n: usize, k: usize, a: *const f64, lda: usize, b: *const f64, ldb: usize, c: *mut f64, ldc: usize);
    /// A one-line summary of what the backend did since `reset` (empty if nothing to say).
    fn report(&self) -> String {
        String::new()
    }
    fn reset(&mut self) {}
}

/// The dgemm crate of this experiment.
pub struct DgemmCrate {
    cfg: dgemm::Config,
    pub helpers: Helpers,
}

impl DgemmCrate {
    /// GEMMs on `threads` threads, and with the pool backend (the default) the
    /// work around them on the same pool. With `DGEMM_BACKEND=rayon` the GEMMs run
    /// on rayon, so the helpers stay serial rather than start a second runtime.
    pub fn new(threads: usize) -> Self {
        let cfg = dgemm::Config::auto().threads(threads);
        let helpers = if cfg.threads > 1 && cfg.backend == dgemm::Backend::Pool { Helpers::Pool(cfg.threads) } else { Helpers::Serial };
        Self { cfg, helpers }
    }
}

impl Update for DgemmCrate {
    fn name(&self) -> String {
        "dgemm crate".into()
    }
    fn threads(&self) -> usize {
        self.cfg.threads
    }
    fn helpers(&self) -> Helpers {
        self.helpers
    }
    unsafe fn sub_mul(&mut self, m: usize, n: usize, k: usize, a: *const f64, lda: usize, b: *const f64, ldb: usize, c: *mut f64, ldc: usize) {
        unsafe { dgemm::gemm_col_major(&self.cfg, m, n, k, -1.0, a, lda, b, ldb, 1.0, c, ldc) }
    }
}

/// A CBLAS library (OpenBLAS, MKL, BLIS).
pub struct Lib {
    pub lib: Arc<Cblas>,
    threads: usize,
    pub helpers: Helpers,
}

impl Lib {
    pub fn new(lib: Arc<Cblas>, threads: usize) -> Self {
        Self { lib, threads, helpers: Helpers::Serial }
    }
}

impl Update for Lib {
    fn name(&self) -> String {
        self.lib.name.clone()
    }
    fn threads(&self) -> usize {
        self.threads
    }
    fn helpers(&self) -> Helpers {
        self.helpers
    }
    unsafe fn sub_mul(&mut self, m: usize, n: usize, k: usize, a: *const f64, lda: usize, b: *const f64, ldb: usize, c: *mut f64, ldc: usize) {
        self.lib.set_threads(self.threads);
        unsafe { self.lib.dgemm_raw(m, n, k, -1.0, a, lda, b, ldb, 1.0, c, ldc) }
    }
}

/// What `OzakiAuto` did since its last `reset`.
#[derive(Clone, Debug, Default)]
pub struct OzStats {
    pub calls: u64,
    /// Calls that reached `Auto::dgemm` (shapes passing `Auto::ozaki_possible`),
    /// and those of them that ran Ozaki.
    pub auto_calls: u64,
    pub oz_calls: u64,
    /// GEMM flops (2 m n k) in all, and on the Ozaki path.
    pub flops: f64,
    pub oz_flops: f64,
    /// Moduli of the Ozaki calls (min, max).
    pub moduli: Option<(usize, usize)>,
    /// Seconds in `Auto::dgemm` (decision, bound and product) and in C -= T.
    pub t_auto: f64,
    pub t_sub: f64,
}

/// The Ozaki automatic selection (`ozaki::auto::Auto`). Shapes for which Ozaki
/// cannot win by the cost model alone (`Auto::ozaki_possible`, no data read) go
/// straight to `fallback` as C -= A B. The others go through `Auto::dgemm`,
/// which computes T = A B (Ozaki or native, its choice), and then C -= T: the
/// extra pass over C is the price of an Ozaki that only writes C.
pub struct OzakiAuto {
    pub auto: Auto,
    pub policy: Policy,
    fallback: Box<dyn Update>,
    tmp: Vec<f64>,
    pub stats: OzStats,
}

impl OzakiAuto {
    /// `native`: the native path of `Auto` (calibrated here); `fallback`: the
    /// same library as an `Update`, for the shapes that skip `Auto`.
    pub fn new(native: Arc<dyn NativeGemm>, fallback: Box<dyn Update>, policy: Policy) -> Self {
        let mut auto = Auto::new();
        auto.set_native(native);
        auto.calibrate_native(policy.threads.max(1));
        Self { auto, policy, fallback, tmp: Vec::new(), stats: OzStats::default() }
    }
}

impl Update for OzakiAuto {
    fn name(&self) -> String {
        format!("Ozaki auto + {}", self.fallback.name())
    }
    fn threads(&self) -> usize {
        self.policy.threads.max(1)
    }
    fn helpers(&self) -> Helpers {
        self.fallback.helpers()
    }
    unsafe fn sub_mul(&mut self, m: usize, n: usize, k: usize, a: *const f64, lda: usize, b: *const f64, ldb: usize, c: *mut f64, ldc: usize) {
        if m == 0 || n == 0 || k == 0 {
            return;
        }
        let flops = 2.0 * m as f64 * n as f64 * k as f64;
        self.stats.calls += 1;
        self.stats.flops += flops;
        if !self.auto.ozaki_possible(&self.policy, m, n, k) {
            unsafe { self.fallback.sub_mul(m, n, k, a, lda, b, ldb, c, ldc) };
            return;
        }
        self.stats.auto_calls += 1;
        if self.tmp.len() < m * n {
            self.tmp.resize(m * n, 0.0);
        }
        let t = Instant::now();
        // Shared views of A and B only (they may overlap each other and the span
        // of C, whose elements are not written while the views live).
        let (av, bv) = unsafe { (std::slice::from_raw_parts(a, lda * (k - 1) + m), std::slice::from_raw_parts(b, ldb * (n - 1) + k)) };
        let d = self.auto.dgemm(&self.policy, m, n, k, av, lda, bv, ldb, &mut self.tmp[..m * n], m);
        let dt = t.elapsed().as_secs_f64();
        self.stats.t_auto += dt;
        if std::env::var_os("LU_DEBUG").is_some() {
            let gf = flops / dt / 1e9;
            eprintln!(
                "auto {m}x{n}x{k}: {:?} {:?} {:.1} ms ({gf:.0} GFLOPS), bound {:.1} ms, predicted native {:.1} / ozaki {:.1} ms, r {:?}",
                d.path,
                d.reason,
                dt * 1e3,
                d.t_bound * 1e3,
                d.predicted_native * 1e3,
                d.predicted_ozaki.unwrap_or(f64::NAN) * 1e3,
                d.ratio
            );
            eprintln!("  bf16 bound {}, bound parts {:?} ms", self.auto.bf16_bound, d.t_bound_parts.map(|x| (x * 1e4).round() / 10.0));
            if std::env::var("LU_DEBUG").as_deref() == Ok("2") {
                // The same call again, on the same data, with every buffer warm.
                let t = Instant::now();
                let d2 = self.auto.dgemm(&self.policy, m, n, k, av, lda, bv, ldb, &mut self.tmp[..m * n], m);
                eprintln!("  again: {:?} {:.1} ms, bound {:.1} ms", d2.path, t.elapsed().as_secs_f64() * 1e3, d2.t_bound * 1e3);
            }
        }
        if let Path::Ozaki { moduli } = d.path {
            self.stats.oz_calls += 1;
            self.stats.oz_flops += flops;
            let (lo, hi) = self.stats.moduli.unwrap_or((moduli, moduli));
            self.stats.moduli = Some((lo.min(moduli), hi.max(moduli)));
        }
        let t = Instant::now();
        unsafe { sub_assign(self.policy.threads.max(1), m, n, &self.tmp, c, ldc) };
        self.stats.t_sub += t.elapsed().as_secs_f64();
    }
    fn report(&self) -> String {
        let s = &self.stats;
        let nm = s.moduli.map_or("-".into(), |(a, b)| if a == b { format!("N={a}") } else { format!("N={a}..{b}") });
        format!(
            "{} of {} calls via Auto, {} Ozaki ({nm}); Ozaki {:.0}% of flops; Auto {:.3} s, C -= T {:.3} s",
            s.auto_calls,
            s.calls,
            s.oz_calls,
            100.0 * s.oz_flops / s.flops.max(1.0),
            s.t_auto,
            s.t_sub
        )
    }
    fn reset(&mut self) {
        self.stats = OzStats::default();
    }
}

#[derive(Clone, Copy)]
struct SendPtr(*mut f64);
unsafe impl Send for SendPtr {}
unsafe impl Sync for SendPtr {}
impl SendPtr {
    // A method, so closures capture the whole wrapper and not its raw field.
    fn get(self) -> *mut f64 {
        self.0
    }
}

/// C (ldc) -= T (m x n, ld m), split by columns over `threads` threads.
unsafe fn sub_assign(threads: usize, m: usize, n: usize, t: &[f64], c: *mut f64, ldc: usize) {
    let c = SendPtr(c);
    let cols = |j0: usize, j1: usize| {
        for j in j0..j1 {
            let cj = unsafe { std::slice::from_raw_parts_mut(c.get().add(j * ldc), m) };
            for (x, y) in cj.iter_mut().zip(&t[j * m..][..m]) {
                *x -= y;
            }
        }
    };
    let parts = threads.min(n).max(1);
    if parts == 1 || m * n < 1 << 16 {
        cols(0, n);
        return;
    }
    std::thread::scope(|s| {
        for p in 1..parts {
            s.spawn(move || cols(n * p / parts, n * (p + 1) / parts));
        }
        cols(0, n / parts);
    });
}

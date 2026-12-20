//! FP64 GEMM across libraries: CBLAS libraries loaded at run time (OpenBLAS, MKL, BLIS, ...),
//! faer, the dgemm crate (native FP64) and the Ozaki-II emulation of this crate.
//!
//!   libs <threads> [sizes..] [--rounds R] [--budget SECONDS] [--phi PHI]
//!
//! CBLAS libraries come from the LIBS environment variable, a comma-separated list of
//! `kind:path` where kind is openblas, openblas64 (numpy's scipy-openblas, ILP64 with
//! prefixed symbols), mkl (libmkl_rt) or blis. Without LIBS, the system OpenBLAS and
//! BLIS are used when present. Each library is opened with RTLD_DEEPBIND so its CBLAS
//! wrapper calls its own BLAS, not another library's symbols of the same name.
//!
//! The backends run one after another per size, in R rounds; the table keeps each
//! backend's best time. Inputs are column-major m = n = k matrices.

// Symbols from dlsym become function pointers whose types the target fields give.
#![allow(clippy::missing_transmute_annotations)]

use ozaki::auto::{Auto, Policy, Tol};
use ozaki::ozaki::{Config, Ozaki};
use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::time::{Duration, Instant};

const RTLD_NOW: c_int = 2;
const RTLD_DEEPBIND: c_int = 8;
unsafe extern "C" {
    fn dlopen(file: *const c_char, flags: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
    fn dlerror() -> *const c_char;
}

type Dgemm32 = unsafe extern "C" fn(c_int, c_int, c_int, i32, i32, i32, f64, *const f64, i32, *const f64, i32, f64, *mut f64, i32);
type Dgemm64 = unsafe extern "C" fn(c_int, c_int, c_int, i64, i64, i64, f64, *const f64, i64, *const f64, i64, f64, *mut f64, i64);

enum Call {
    Lp64(Dgemm32),
    Ilp64(Dgemm64),
}

struct Cblas {
    name: String,
    info: String,
    call: Call,
    set_threads: Box<dyn Fn(usize)>,
}

struct Lib(*mut c_void);
impl Lib {
    fn open(path: &str) -> Lib {
        let p = CString::new(path).unwrap();
        let h = unsafe { dlopen(p.as_ptr(), RTLD_NOW | RTLD_DEEPBIND) };
        if h.is_null() {
            panic!("dlopen {path}: {}", unsafe { CStr::from_ptr(dlerror()) }.to_string_lossy());
        }
        Lib(h)
    }
    fn sym(&self, names: &[&str]) -> Option<*mut c_void> {
        names.iter().find_map(|n| {
            let s = CString::new(*n).unwrap();
            let p = unsafe { dlsym(self.0, s.as_ptr()) };
            (!p.is_null()).then_some(p)
        })
    }
    fn need(&self, names: &[&str]) -> *mut c_void {
        self.sym(names).unwrap_or_else(|| panic!("symbol {names:?} not found"))
    }
    fn string(&self, names: &[&str]) -> String {
        match self.sym(names) {
            Some(f) => {
                let f: unsafe extern "C" fn() -> *const c_char = unsafe { std::mem::transmute(f) };
                unsafe { CStr::from_ptr(f()) }.to_string_lossy().trim().to_string()
            }
            None => "?".into(),
        }
    }
}

fn load(kind: &str, path: &str) -> Cblas {
    match kind {
        "openblas" | "openblas64" => {
            // numpy's scipy-openblas prefixes every symbol with scipy_ and suffixes 64_.
            let (pre, suf) = if kind == "openblas" { ("", "") } else { ("scipy_", "64_") };
            let s = |base: &str| format!("{pre}{base}{suf}");
            let lib = Lib::open(path);
            let f = lib.need(&[&s("cblas_dgemm")]);
            let call = if kind == "openblas" { Call::Lp64(unsafe { std::mem::transmute(f) }) } else { Call::Ilp64(unsafe { std::mem::transmute(f) }) };
            let st: unsafe extern "C" fn(c_int) = unsafe { std::mem::transmute(lib.need(&[&s("openblas_set_num_threads")])) };
            let info = format!("{} ({})", lib.string(&[&s("openblas_get_config")]), lib.string(&[&s("openblas_get_corename")]));
            Cblas { name: if kind == "openblas" { "OpenBLAS".into() } else { "OpenBLAS (numpy)".into() }, info, call, set_threads: Box::new(move |n| unsafe { st(n as c_int) }) }
        }
        "mkl" => {
            // The GNU OpenMP layer: Intel's libiomp5 is not installed. The variable is read
            // when libmkl_rt picks its threading layer, so it must be set before dlopen.
            if std::env::var_os("MKL_THREADING_LAYER").is_none() {
                unsafe { std::env::set_var("MKL_THREADING_LAYER", "GNU") };
            }
            let lib = Lib::open(path);
            let call = Call::Lp64(unsafe { std::mem::transmute(lib.need(&["cblas_dgemm"])) });
            let st: unsafe extern "C" fn(c_int) = unsafe { std::mem::transmute(lib.need(&["MKL_Set_Num_Threads"])) };
            let ver: unsafe extern "C" fn(*mut c_char, c_int) = unsafe { std::mem::transmute(lib.need(&["mkl_get_version_string"])) };
            let mut buf = [0 as c_char; 256];
            unsafe { ver(buf.as_mut_ptr(), buf.len() as c_int) };
            let info = unsafe { CStr::from_ptr(buf.as_ptr()) }.to_string_lossy().trim().to_string();
            let layer = std::env::var("MKL_THREADING_LAYER").unwrap();
            Cblas { name: "MKL".into(), info: format!("{info}, threading {layer}"), call, set_threads: Box::new(move |n| unsafe { st(n as c_int) }) }
        }
        "blis" => {
            let lib = Lib::open(path);
            let call = Call::Lp64(unsafe { std::mem::transmute(lib.need(&["cblas_dgemm"])) });
            let st: unsafe extern "C" fn(i64) = unsafe { std::mem::transmute(lib.need(&["bli_thread_set_num_threads"])) };
            let arch = match (lib.sym(&["bli_arch_query_id"]), lib.sym(&["bli_arch_string"])) {
                (Some(q), Some(s)) => {
                    let q: unsafe extern "C" fn() -> c_int = unsafe { std::mem::transmute(q) };
                    let s: unsafe extern "C" fn(c_int) -> *const c_char = unsafe { std::mem::transmute(s) };
                    unsafe { CStr::from_ptr(s(q())) }.to_string_lossy().to_string()
                }
                _ => "?".into(),
            };
            let info = format!("{} (arch {arch})", lib.string(&["bli_info_get_version_str"]));
            Cblas { name: "BLIS".into(), info, call, set_threads: Box::new(move |n| unsafe { st(n as i64) }) }
        }
        _ => panic!("unknown library kind {kind} (openblas, openblas64, mkl, blis)"),
    }
}

impl Cblas {
    fn dgemm(&self, n: usize, a: &[f64], b: &[f64], c: &mut [f64]) {
        // 102 = CblasColMajor, 111 = CblasNoTrans.
        unsafe {
            match self.call {
                Call::Lp64(f) => {
                    let n = n as i32;
                    f(102, 111, 111, n, n, n, 1.0, a.as_ptr(), n, b.as_ptr(), n, 0.0, c.as_mut_ptr(), n)
                }
                Call::Ilp64(f) => {
                    let n = n as i64;
                    f(102, 111, 111, n, n, n, 1.0, a.as_ptr(), n, b.as_ptr(), n, 0.0, c.as_mut_ptr(), n)
                }
            }
        }
    }
}

struct Rng(u64);
impl Rng {
    fn u(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((self.0 >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    }
    fn normal(&mut self) -> f64 {
        (-2.0 * self.u().ln()).sqrt() * (2.0 * std::f64::consts::PI * self.u()).cos()
    }
}

/// (u - 0.5) * exp(phi * N(0,1)), as in bench.rs.
fn mat(len: usize, phi: f64, seed: u64) -> Vec<f64> {
    let mut r = Rng(seed);
    (0..len).map(|_| (r.u() - 0.5) * (phi * r.normal()).exp()).collect()
}

fn best_of(budget: f64, mut f: impl FnMut()) -> f64 {
    f();
    let start = Instant::now();
    let mut best = f64::INFINITY;
    let mut reps = 0;
    while reps < 3 || start.elapsed().as_secs_f64() < budget {
        let t = Instant::now();
        f();
        best = best.min(t.elapsed().as_secs_f64());
        reps += 1;
    }
    best
}

/// max_ij |C - R| / max_ij (|A||B|)_ij, with R from the dgemm crate. |A||B| is bounded by
/// the product of the largest row and column 1-norms, which is enough for a sanity check.
fn err(n: usize, a: &[f64], b: &[f64], c: &[f64], r: &[f64]) -> f64 {
    // f64::max drops NaN, so a C left unwritten (filled with NaN) is caught explicitly.
    if c.iter().any(|x| x.is_nan()) {
        return f64::NAN;
    }
    let d = c.iter().zip(r).map(|(x, y)| (x - y).abs()).fold(0.0, f64::max);
    let row = (0..n).map(|i| (0..n).map(|l| a[i + l * n].abs()).sum::<f64>()).fold(0.0, f64::max);
    let col = (0..n).map(|j| b[j * n..(j + 1) * n].iter().map(|x| x.abs()).sum::<f64>()).fold(0.0, f64::max);
    d / (row * col)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut nums = vec![];
    let (mut rounds, mut budget, mut phi) = (2usize, 1.0f64, 0.0f64);
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--rounds" => (rounds, i) = (args[i + 1].parse().unwrap(), i + 1),
            "--budget" => (budget, i) = (args[i + 1].parse().unwrap(), i + 1),
            "--phi" => (phi, i) = (args[i + 1].parse().unwrap(), i + 1),
            s => nums.push(s.parse::<usize>().expect("usage: libs <threads> [sizes..] [--rounds R] [--budget S] [--phi P]")),
        }
        i += 1;
    }
    let threads = nums.first().copied().unwrap_or(1);
    let sizes = if nums.len() > 1 { nums[1..].to_vec() } else { vec![256, 512, 1024, 2048, 4096] };

    let spec = std::env::var("LIBS").unwrap_or_else(|_| {
        [("openblas", "/usr/lib/x86_64-linux-gnu/libopenblas.so.0"), ("blis", "/usr/lib/x86_64-linux-gnu/libblis.so.4")]
            .iter()
            .filter(|(_, p)| std::path::Path::new(p).exists())
            .map(|(k, p)| format!("{k}:{p}"))
            .collect::<Vec<_>>()
            .join(",")
    });
    let libs: Vec<Cblas> = spec.split(',').filter(|s| !s.is_empty()).map(|s| {
        let (k, p) = s.split_once(':').expect("LIBS entries are kind:path");
        load(k, p)
    }).collect();
    for l in &libs {
        (l.set_threads)(threads);
        println!("- {}: {}", l.name, l.info);
    }
    println!("- faer 0.24 (Par::{}), dgemm crate (this experiment), Ozaki-II N=14 and the automatic path (tol = gamma_k)", if threads > 1 { "rayon" } else { "Seq" });
    println!("\nFP64 GEMM GFLOPS (2n^3 / best time), {threads} thread(s), phi = {phi}, best of {rounds} round(s) x {budget} s.");
    println!("Error: max |C - C_dgemm| / (max row 1-norm of A x max column 1-norm of B).\n");

    let fpar = if threads > 1 { faer::Par::rayon(threads) } else { faer::Par::Seq };
    let mut names: Vec<String> = libs.iter().map(|l| l.name.clone()).collect();
    names.extend(["faer", "dgemm crate", "Ozaki N=14", "Ozaki auto"].map(String::from));
    println!("| n | {} | best library | Ozaki auto path | Ozaki auto vs best library |", names.join(" | "));
    println!("|---|{}---|---|---|", "---|".repeat(names.len()));
    let mut errs: Vec<(usize, Vec<f64>)> = vec![];

    let mut oz = Ozaki::new();
    let mut auto = Auto::new();
    for &n in &sizes {
        let (a, b) = (mat(n * n, phi, 1), mat(n * n, phi, 2));
        let mut r = vec![0.0; n * n];
        let dcfg = dgemm::Config::auto().threads(threads);
        let native = |c: &mut [f64]| dgemm::gemm(&dcfg, 1.0, dgemm::MatRef::col_major(&a, n, n, n), dgemm::MatRef::col_major(&b, n, n, n), 0.0, dgemm::MatMut::col_major(c, n, n, n));
        native(&mut r);
        let ocfg = Config { moduli: 14, threads, ..Default::default() };
        let policy = Policy { tol: Tol::NativeBound, threads, cost_model: true };
        let path = match auto.decide(&policy, n, n, n, &a, n, &b, n).path {
            ozaki::auto::Path::Native => "native".to_string(),
            ozaki::auto::Path::Ozaki { moduli } => format!("N={moduli}"),
        };
        let nb = names.len();
        let mut best = vec![f64::INFINITY; nb];
        let mut e = vec![0.0; nb];
        let mut c = vec![0.0; n * n];
        let flops = 2.0 * (n as f64).powi(3) / 1e9;
        for _ in 0..rounds {
            for (j, t) in best.iter_mut().enumerate() {
                // Let the previous library's worker threads stop spinning.
                std::thread::sleep(Duration::from_millis(300));
                c.fill(f64::NAN);
                let dt = if j < libs.len() {
                    best_of(budget, || libs[j].dgemm(n, &a, &b, &mut c))
                } else {
                    match j - libs.len() {
                        0 => best_of(budget, || {
                            let am = faer::MatRef::from_column_major_slice(&a, n, n);
                            let bm = faer::MatRef::from_column_major_slice(&b, n, n);
                            let cm = faer::MatMut::from_column_major_slice_mut(&mut c, n, n);
                            faer::linalg::matmul::matmul(cm, faer::Accum::Replace, am, bm, 1.0, fpar);
                        }),
                        1 => best_of(budget, || native(&mut c)),
                        2 => best_of(budget, || {
                            oz.dgemm(&ocfg, n, n, n, &a, n, &b, n, &mut c, n);
                        }),
                        _ => best_of(budget, || {
                            auto.dgemm(&policy, n, n, n, &a, n, &b, n, &mut c, n);
                        }),
                    }
                };
                *t = t.min(dt);
                e[j] = err(n, &a, &b, &c, &r);
            }
        }
        let gf: Vec<f64> = best.iter().map(|t| flops / t).collect();
        let (bi, bg) = gf[..libs.len() + 2].iter().enumerate().fold((0, 0.0), |m, (i, &g)| if g > m.1 { (i, g) } else { m });
        println!(
            "| {n} | {} | {} | {path} | {:.2}x |",
            gf.iter().map(|g| format!("{g:.1}")).collect::<Vec<_>>().join(" | "),
            names[bi],
            gf[nb - 1] / bg
        );
        errs.push((n, e));
    }
    println!("\n| n | {} |\n|---|{}", names.join(" | "), "---|".repeat(names.len()));
    for (n, e) in errs {
        println!("| {n} | {} |", e.iter().map(|x| format!("{x:.1e}")).collect::<Vec<_>>().join(" | "));
    }
}

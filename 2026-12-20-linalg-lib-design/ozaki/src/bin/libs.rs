//! FP64 GEMM across libraries: CBLAS libraries loaded at run time (OpenBLAS, MKL, BLIS, ...),
//! faer, the dgemm crate (native FP64) and the Ozaki-II emulation of this crate.
//!
//!   libs <threads> [sizes..] [--rounds R] [--budget SECONDS] [--phi PHI]
//!
//! CBLAS libraries come from the LIBS environment variable, a comma-separated list of
//! `kind:path` where kind is openblas, openblas64 (numpy's scipy-openblas, ILP64 with
//! prefixed symbols), mkl (libmkl_rt) or blis (see `ozaki::cblas`). Without LIBS, the
//! system OpenBLAS and BLIS are used when present.
//!
//! The automatic path runs twice: with its default native path (the dgemm crate) and
//! with one of the loaded libraries as the native path (NATIVE: a library name such as
//! MKL; by default MKL if loaded, else the first library), its cost model calibrated
//! to that library (`Auto::calibrate_native`).
//!
//! The backends run one after another per size, in R rounds; the table keeps each
//! backend's best time. Inputs are column-major m = n = k matrices.

use ozaki::auto::{Auto, Path, Policy, Tol};
use ozaki::cblas::Cblas;
use ozaki::ozaki::{Config, Ozaki};
use std::sync::Arc;
use std::time::{Duration, Instant};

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

fn path_str(p: Path) -> String {
    match p {
        Path::Native => "native".into(),
        Path::Ozaki { moduli } => format!("N={moduli}"),
    }
}

/// `--explain`: for the automatic path with the plugged-in native library, the
/// decision and each phase measured against the cost model's prediction (ms).
fn explain(auto: &mut Auto, threads: usize, sizes: &[usize], phi: f64, budget: f64) {
    println!("\n{threads} thread(s), phi = {phi}. Times in ms, measured / predicted. Bound predicted as INT8 / BF16 (2x).\n");
    println!("| n | path (reason) | r (sampled) | N needed | bound | Ozaki at N (without bound) | native | auto total | auto vs native |");
    println!("|---|---|---|---|---|---|---|---|---|");
    let mut oz = Ozaki::new();
    for &n in sizes {
        let (a, b) = (mat(n * n, phi, 1), mat(n * n, phi, 2));
        let mut c = vec![0.0; n * n];
        let policy = Policy { tol: Tol::NativeBound, threads, cost_model: true };
        let mut d = auto.decide(&policy, n, n, n, &a, n, &b, n);
        let mut t_bound = f64::INFINITY;
        for _ in 0..5 {
            d = auto.decide(&policy, n, n, n, &a, n, &b, n);
            t_bound = t_bound.min(d.t_bound);
        }
        let nm = d.required_moduli;
        let t_oz = nm.map(|nm| {
            let cfg = Config { moduli: nm, threads, ..Default::default() };
            best_of(budget, || {
                oz.dgemm(&cfg, n, n, n, &a, n, &b, n, &mut c, n);
            })
        });
        let t_nat = best_of(budget, || auto.native_gemm(threads, n, n, n, &a, n, &b, n, &mut c, n));
        let t_auto = best_of(budget, || {
            auto.dgemm(&policy, n, n, n, &a, n, &b, n, &mut c, n);
        });
        let pb = auto.model.bound(n, n, n, threads);
        let ms = |t: f64| format!("{:.1}", t * 1e3);
        println!(
            "| {n} | {} ({:?}) | {} ({}) | {} | {} / {} / {} | {} | {} / {} | {} | {:.2}x |",
            path_str(d.path),
            d.reason,
            d.ratio.map_or("-".into(), |r| format!("{r:.1e}")),
            d.ratio_upper.map_or("-".into(), |r| format!("{r:.1e}")),
            nm.map_or("-".into(), |n| n.to_string()),
            ms(t_bound),
            ms(pb),
            ms(2.0 * pb),
            match (t_oz, d.predicted_ozaki) {
                (Some(t), Some(p)) => format!("{} / {}", ms(t), ms(p)),
                _ => "-".into(),
            },
            ms(t_nat),
            ms(d.predicted_native),
            ms(t_auto),
            t_nat / t_auto
        );
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut nums = vec![];
    let (mut rounds, mut budget, mut phi) = (2usize, 1.0f64, 0.0f64);
    let mut explain_only = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--rounds" => (rounds, i) = (args[i + 1].parse().unwrap(), i + 1),
            "--budget" => (budget, i) = (args[i + 1].parse().unwrap(), i + 1),
            "--phi" => (phi, i) = (args[i + 1].parse().unwrap(), i + 1),
            "--explain" => explain_only = true,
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
    let libs: Vec<Arc<Cblas>> = Cblas::load_list(&spec).unwrap_or_else(|e| panic!("{e}")).into_iter().map(Arc::new).collect();
    for l in &libs {
        l.set_threads(threads);
        println!("- {}: {}", l.name, l.info);
    }
    println!("- faer 0.24 (Par::{}), dgemm crate (this experiment), Ozaki-II N=14 and the automatic path (tol = gamma_k)", if threads > 1 { "rayon" } else { "Seq" });

    let mut auto = Auto::new();
    let mut auto_lib = Auto::new();
    let want = std::env::var("NATIVE").ok();
    let native_lib = match &want {
        Some(w) => libs.iter().find(|l| l.name.eq_ignore_ascii_case(w)).unwrap_or_else(|| panic!("NATIVE={w}: no such library loaded")),
        None => libs.iter().find(|l| l.name == "MKL").or(libs.first()).expect("no library loaded for the native path"),
    }
    .clone();
    auto_lib.set_native(native_lib.clone());
    let (g1, gt) = auto_lib.calibrate_native(threads);
    println!(
        "- cost model of \"Ozaki auto + {}\": native {g1:.1} GFLOPS on 1 thread, {gt:.1} on {threads} (parallel efficiency {:.2}); default (dgemm crate) {:.1} x {:.2}",
        native_lib.name, auto_lib.model.native_parallel_eff, auto.model.native_gflops, auto.model.native_parallel_eff
    );
    if explain_only {
        explain(&mut auto_lib, threads, &sizes, phi, budget);
        return;
    }
    println!("\nFP64 GEMM GFLOPS (2n^3 / best time), {threads} thread(s), phi = {phi}, best of {rounds} round(s) x {budget} s.");
    println!("Error: max |C - C_dgemm| / (max row 1-norm of A x max column 1-norm of B).\n");

    let fpar = if threads > 1 { faer::Par::rayon(threads) } else { faer::Par::Seq };
    let nlib = libs.len() + 2; // the libraries, faer and the dgemm crate
    let mut names: Vec<String> = libs.iter().map(|l| l.name.clone()).collect();
    let auto_name = format!("Ozaki auto + {}", native_lib.name);
    names.extend(["faer", "dgemm crate", "Ozaki N=14", "Ozaki auto"].map(String::from));
    names.push(auto_name.clone());
    println!("| n | {} | best library | auto paths | {auto_name} vs best library |", names.join(" | "));
    println!("|---|{}---|---|---|", "---|".repeat(names.len()));
    let mut errs: Vec<(usize, Vec<f64>)> = vec![];

    let mut oz = Ozaki::new();
    for &n in &sizes {
        let (a, b) = (mat(n * n, phi, 1), mat(n * n, phi, 2));
        let mut r = vec![0.0; n * n];
        let dcfg = dgemm::Config::auto().threads(threads);
        let native = |c: &mut [f64]| dgemm::gemm(&dcfg, 1.0, dgemm::MatRef::col_major(&a, n, n, n), dgemm::MatRef::col_major(&b, n, n, n), 0.0, dgemm::MatMut::col_major(c, n, n, n));
        native(&mut r);
        let ocfg = Config { moduli: 14, threads, ..Default::default() };
        let policy = Policy { tol: Tol::NativeBound, threads, cost_model: true };
        let paths = format!(
            "{} / {}",
            path_str(auto.decide(&policy, n, n, n, &a, n, &b, n).path),
            path_str(auto_lib.decide(&policy, n, n, n, &a, n, &b, n).path)
        );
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
                    best_of(budget, || libs[j].dgemm(n, n, n, &a, n, &b, n, &mut c, n))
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
                        3 => best_of(budget, || {
                            auto.dgemm(&policy, n, n, n, &a, n, &b, n, &mut c, n);
                        }),
                        _ => best_of(budget, || {
                            auto_lib.dgemm(&policy, n, n, n, &a, n, &b, n, &mut c, n);
                        }),
                    }
                };
                *t = t.min(dt);
                e[j] = err(n, &a, &b, &c, &r);
            }
        }
        let gf: Vec<f64> = best.iter().map(|t| flops / t).collect();
        let (bi, bg) = gf[..nlib].iter().enumerate().fold((0, 0.0), |m, (i, &g)| if g > m.1 { (i, g) } else { m });
        println!(
            "| {n} | {} | {} | {paths} | {:.2}x |",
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

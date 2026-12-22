//! LU + solve against LAPACK libraries and faer.
//!
//! bench <threads> <n>... [--rounds R] [--nb NB] [--pad P] [--helpers H,...]
//!       [--only SUBSTR] [--factor-check]
//!
//! `--helpers`: where the work around the GEMMs runs, `serial`, `scope:N` or
//! `pool:N` (the dgemm crate's pool, with parallel panels); several give one
//! configuration each (name suffix `[H]`). Default: each backend's own (`pool`
//! for the dgemm crate, `serial` for the libraries).
//!
//! LIBS=kind:path,... as in ozaki's `libs` (openblas, mkl, blis; BLIS has no
//! LAPACK, so only its GEMM is used). Each configuration factors a fresh copy of
//! the same random matrix (uniform in [-1, 1], as HPL) and solves one right-hand
//! side; rounds go over all configurations in turn, the best time is kept.

use lu::check::{factor_error, hpl_residual};
use lu::lapack::Lapack;
use lu::lu::{Algo, Times, getrf, getrs};
use lu::update::{DgemmCrate, Helpers, Lib, OzakiAuto, Update};
use ozaki::auto::Policy;
use ozaki::cblas::Cblas;
use std::sync::Arc;
use std::time::{Duration, Instant};

enum Kind {
    Lapack(Arc<Cblas>, Lapack),
    Faer,
    Ours(Algo, Box<dyn Update>),
}

struct Config {
    name: String,
    kind: Kind,
}

#[derive(Default, Clone)]
struct Best {
    factor: f64,
    solve: f64,
    residual: f64,
    factor_error: Option<f64>,
    times: Option<Times>,
    report: String,
}

fn random(len: usize, seed: u64) -> Vec<f64> {
    let mut s = seed;
    (0..len)
        .map(|_| {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            2.0 * ((s >> 11) as f64 / (1u64 << 53) as f64) - 1.0
        })
        .collect()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let flag = |f: &str| args.iter().position(|a| a == f).and_then(|i| args.get(i + 1)).cloned();
    let rounds: usize = flag("--rounds").map_or(2, |v| v.parse().unwrap());
    let nb: usize = flag("--nb").map_or(256, |v| v.parse().unwrap());
    // Leading dimension n + pad (a power-of-two n as ld puts the rows of a block
    // in the same cache sets).
    let pad: usize = flag("--pad").map_or(0, |v| v.parse().unwrap());
    // None: each backend's default.
    let helper_modes: Vec<Option<Helpers>> = match flag("--helpers") {
        Some(v) => v.split(',').map(|h| Some(Helpers::parse(h).unwrap_or_else(|| panic!("--helpers {h}")))).collect(),
        None => vec![None],
    };
    let only = flag("--only");
    let check_factor = args.iter().any(|a| a == "--factor-check");
    let mut nums = Vec::new();
    let mut i = 0;
    while i < args.len() {
        if args[i].starts_with("--") {
            i += if args[i] == "--factor-check" { 1 } else { 2 };
            continue;
        }
        nums.push(args[i].parse::<usize>().expect("number"));
        i += 1;
    }
    let threads = nums[0];
    let sizes = &nums[1..];

    let spec = std::env::var("LIBS").unwrap_or_else(|_| "openblas:/usr/lib/x86_64-linux-gnu/libopenblas.so.0".into());
    let mut libs: Vec<(Arc<Cblas>, String)> = Vec::new();
    for s in spec.split(',').filter(|s| !s.is_empty()) {
        let (k, p) = s.split_once(':').expect("kind:path");
        match Cblas::load(k, p) {
            Ok(c) => {
                println!("{}: {}", c.name, c.info);
                libs.push((Arc::new(c), p.to_string()));
            }
            Err(e) => println!("skip {s}: {e}"),
        }
    }
    faer::set_global_parallelism(if threads > 1 { faer::Par::rayon(threads) } else { faer::Par::Seq });

    let mut configs: Vec<Config> = Vec::new();
    for (lib, path) in &libs {
        if let Ok(l) = Lapack::load(&lib.name, path) {
            configs.push(Config { name: format!("LAPACK {}", lib.name), kind: Kind::Lapack(lib.clone(), l) });
        }
    }
    configs.push(Config { name: "faer".into(), kind: Kind::Faer });
    // The native library of the Ozaki selection: MKL if loaded, else the first.
    let native = libs.iter().find(|(l, _)| l.name == "MKL").or(libs.first()).map(|(l, _)| l.clone());
    for algo in [Algo::Recursive, Algo::Blocked(nb)] {
        let tag = match algo {
            Algo::Recursive => "recursive".to_string(),
            Algo::Blocked(b) => format!("blocked {b}"),
        };
        for &hm in &helper_modes {
            let sfx = hm.map_or(String::new(), |h| format!(" [{h}]"));
            let lib = |l: &Arc<Cblas>| {
                let mut x = Lib::new(l.clone(), threads);
                if let Some(h) = hm {
                    x.helpers = h;
                }
                x
            };
            let mut dc = DgemmCrate::new(threads);
            if let Some(h) = hm {
                dc.helpers = h;
            }
            configs.push(Config { name: format!("ours {tag} + dgemm crate{sfx}"), kind: Kind::Ours(algo, Box::new(dc)) });
            for (l, _) in &libs {
                configs.push(Config { name: format!("ours {tag} + {}{sfx}", l.name), kind: Kind::Ours(algo, Box::new(lib(l))) });
            }
            if let Some(nat) = &native {
                let policy = Policy { threads, ..Default::default() };
                let up = OzakiAuto::new(nat.clone(), Box::new(lib(nat)), policy);
                configs.push(Config { name: format!("ours {tag} + Ozaki auto ({}){sfx}", nat.name), kind: Kind::Ours(algo, Box::new(up)) });
            }
        }
    }
    if let Some(o) = &only {
        configs.retain(|c| c.name.contains(o.as_str()));
    }

    for &n in sizes {
        let lda = n + pad;
        let a = random(lda * n, 1);
        let b = random(n, 2);
        let mut best = vec![Best { factor: f64::INFINITY, solve: f64::INFINITY, ..Default::default() }; configs.len()];
        let mut work = vec![0.0; lda * n];
        for _ in 0..rounds {
            for (c, bst) in configs.iter_mut().zip(best.iter_mut()) {
                std::thread::sleep(Duration::from_millis(300));
                work.copy_from_slice(&a);
                let mut x = b.clone();
                let (tf, ts, fe, times, report) = match &mut c.kind {
                    Kind::Lapack(lib, l) => {
                        lib.set_threads(threads);
                        let mut ipiv = vec![0i32; n];
                        let t = Instant::now();
                        assert_eq!(l.getrf(n, &mut work, lda, &mut ipiv), 0);
                        let tf = t.elapsed().as_secs_f64();
                        let t = Instant::now();
                        assert_eq!(l.getrs(n, 1, &work, lda, &ipiv, &mut x, n), 0);
                        let ts = t.elapsed().as_secs_f64();
                        let fe = check_factor.then(|| {
                            let p: Vec<usize> = ipiv.iter().map(|&v| v as usize - 1).collect();
                            factor_error(n, &a, lda, &work, lda, &p, threads)
                        });
                        (tf, ts, fe, None, String::new())
                    }
                    Kind::Faer => {
                        use faer::linalg::solvers::Solve;
                        let am = faer::MatRef::from_column_major_slice_with_stride(&a, n, n, lda);
                        let t = Instant::now();
                        let lu = am.partial_piv_lu();
                        let tf = t.elapsed().as_secs_f64();
                        let bm = faer::MatRef::from_column_major_slice(&b, n, 1);
                        let t = Instant::now();
                        let xm = lu.solve(bm);
                        let ts = t.elapsed().as_secs_f64();
                        for (i, v) in x.iter_mut().enumerate() {
                            *v = xm[(i, 0)];
                        }
                        (tf, ts, None, None, String::new())
                    }
                    Kind::Ours(algo, up) => {
                        up.reset();
                        let mut ipiv = vec![0usize; n];
                        let (info, times) = getrf(*algo, up.as_mut(), n, &mut work, lda, &mut ipiv);
                        assert_eq!(info, None);
                        let report = up.report();
                        let st = getrs(up.as_mut(), n, 1, &work, lda, &ipiv, &mut x, n);
                        let fe = check_factor.then(|| factor_error(n, &a, lda, &work, lda, &ipiv, threads));
                        (times.total, st.total, fe, Some(times), report)
                    }
                };
                let res = hpl_residual(n, &a, lda, &x, &b);
                bst.residual = bst.residual.max(res);
                if let Some(e) = fe {
                    bst.factor_error = Some(bst.factor_error.unwrap_or(0.0).max(e));
                }
                bst.solve = bst.solve.min(ts);
                if tf < bst.factor {
                    bst.factor = tf;
                    bst.times = times;
                    bst.report = report;
                }
            }
        }
        let flops = 2.0 / 3.0 * (n as f64).powi(3);
        let ref_t = configs.iter().zip(&best).filter(|(c, _)| matches!(c.kind, Kind::Lapack(..))).map(|(_, b)| b.factor).reduce(f64::min);
        let hs = flag("--helpers").unwrap_or_else(|| "default".into());
        println!("\n### n = {n}, lda = {lda}, {threads} thread(s), helpers {hs}, panel {:?}, best of {rounds}\n", lu::lu::Tuning::from_env());
        println!("| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual |{} leaves / swaps / trsm leaves / GEMM (s) |", if check_factor { " factor error |" } else { "" });
        println!("|---|---|---|---|---|---|{}---|", if check_factor { "---|" } else { "" });
        for (c, b) in configs.iter().zip(&best) {
            let br = b.times.map_or("".into(), |t| format!("{:.3} / {:.3} / {:.3} / {:.3}", t.leaves, t.swaps, t.trsm_leaves, t.gemm));
            let fe = if check_factor { format!(" {:.2} |", b.factor_error.unwrap_or(f64::NAN)) } else { String::new() };
            // No LAPACK measured (filtered out by --only, or only BLIS loaded).
            let rel = ref_t.map_or("-".into(), |r| format!("{:.2}", r / b.factor));
            println!("| {} | {:.1} | {:.3} | {rel} | {:.2} | {:.3} |{fe} {br} |", c.name, flops / b.factor / 1e9, b.factor, b.solve * 1e3, b.residual);
        }
        for (c, b) in configs.iter().zip(&best) {
            if !b.report.is_empty() {
                println!("\n- {}: {}", c.name, b.report);
            }
        }
    }
}

//! FP64 GEMM across libraries: CBLAS libraries loaded at run time (OpenBLAS, MKL, BLIS, ...),
//! faer, the dgemm crate (native FP64) and the Ozaki-II emulation of this crate.
//!
//!   libs <threads> [sizes..] [--rounds R] [--budget SECONDS] [--phi PHI] [--explain]
//!   libs <threads> --lu N:B [--left] [--passes P]
//!
//! A size is n (square, m = n = k) or MxNxK: C (m x n) = A (m x k) B (k x n).
//!
//! CBLAS libraries come from the LIBS environment variable, a comma-separated list of
//! `kind:path` where kind is openblas, openblas64 (numpy's scipy-openblas, ILP64 with
//! prefixed symbols), mkl (libmkl_rt) or blis (see `ozaki::cblas`). Without LIBS, the
//! system OpenBLAS and BLIS are used when present.
//!
//! The automatic path runs three times: with its default native path (the dgemm crate),
//! with one of the loaded libraries as the native path (NATIVE: a library name such as
//! MKL; by default MKL if loaded, else the first library), its cost model calibrated
//! to that library (`Auto::calibrate_native`), and with every library, faer and the
//! dgemm crate as native candidates, chosen per shape from timed calls
//! (`Auto::add_native`). Its first calls of each shape try the candidates in turn;
//! a second table gives what those calls cost. `--explain` uses NATIVE, which may
//! also be `all`. With DEBUG_SETTLE set, each of those first calls is printed (path,
//! reason, time, predictions) to standard error.
//!
//! The backends run one after another per size, in R rounds; the table keeps each
//! backend's best time. Inputs are column-major without padding (lda = m, ldb = k,
//! ldc = m).

use ozaki::auto::{Auto, DgemmCrate, NativeGemm, Path, Policy, Tol};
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

/// `--lu N:B`: the trailing updates of a blocked right-looking LU without pivoting,
/// C (s x s) = A (s x B) B (B x s) for s = N - B, N - 2B, ..., B, every operand inside
/// an N x N array (leading dimension N). With `--left`, the updates of a left-looking
/// one instead: C (s x B) = A (s x jB) B (jB x B) for j = 1, 2, ... and s = N - jB
/// (skinny, k growing as s shrinks). Each shape is called once per pass, the case
/// where trying libraries per shape class costs most: the shapes drift and a class
/// sees a few calls. Runs P passes per backend (fixed native libraries, auto + one
/// library, auto + all with and without neighbouring classes narrowing the trials),
/// each backend from a fresh `Auto`, and prints every pass's time. "Per-shape best" is
/// the sum over the shapes of the fastest library's best time for that shape.
#[allow(clippy::too_many_arguments)]
fn lu_sequence(threads: usize, nn: usize, bs: usize, left: bool, passes: usize, natives: &[Arc<dyn NativeGemm>], one: &Arc<Cblas>, model_one: ozaki::auto::CostModel, model_all: ozaki::auto::CostModel) {
    let shapes: Vec<Shape> = (1..)
        .map(|j| (j, nn.saturating_sub(j * bs)))
        .take_while(|&(_, s)| s > 0)
        .map(|(j, s)| if left { Shape { m: s, n: bs, k: j * bs } } else { Shape { m: s, n: s, k: bs } })
        .collect();
    let gflop: f64 = shapes.iter().map(|s| s.gflop()).sum();
    let kind = if left { "Left-looking LU updates" } else { "LU trailing updates" };
    println!("\n{kind}, N = {nn}, B = {bs}: {} shapes ({} .. {}), {gflop:.1} GFLOP per pass, {threads} thread(s). Times in ms.\n", shapes.len(), shapes[0].label(), shapes[shapes.len() - 1].label());
    let a = mat(nn * nn, 0.0, 1);
    let b = mat(nn * nn, 0.0, 2);
    let mut c = vec![0.0; nn * nn];
    let policy = Policy { tol: Tol::NativeBound, threads, cost_model: true };
    // The per-shape best: each library on each shape, best of a short budget.
    let mut oracle = 0.0;
    let mut winners = vec![];
    for &Shape { m, n, k } in &shapes {
        let (mut best, mut who) = (f64::INFINITY, String::new());
        for f in natives {
            std::thread::sleep(Duration::from_millis(100));
            let t = best_of(0.1, || f.gemm(threads, m, n, k, &a, nn, &b, nn, &mut c, nn));
            if t < best {
                (best, who) = (t, f.name());
            }
        }
        oracle += best;
        winners.push(who);
    }
    println!("Fastest library per shape: {}\n", shapes.iter().zip(&winners).map(|(s, w)| format!("{}: {w}", s.label())).collect::<Vec<_>>().join(", "));
    let header: Vec<String> = (1..=passes).map(|p| format!("pass {p}")).collect();
    println!("| backend | {} | best pass / per-shape best | trial calls / retimes per pass |", header.join(" | "));
    println!("|---|{}---|---|", "---|".repeat(passes));
    let row = |name: String, times: Vec<f64>, counts: String| {
        let best = times.iter().copied().fold(f64::INFINITY, f64::min);
        println!("| {name} | {} | {:.2}x | {counts} |", times.iter().map(|t| format!("{:.1}", t * 1e3)).collect::<Vec<_>>().join(" | "), best / oracle);
    };
    let mut pass = |f: &mut dyn FnMut(Option<Shape>, &mut [f64])| -> Vec<f64> {
        (0..passes)
            .map(|_| {
                std::thread::sleep(Duration::from_millis(300));
                let t = Instant::now();
                for &s in &shapes {
                    f(Some(s), &mut c);
                }
                let dt = t.elapsed().as_secs_f64();
                f(None, &mut c);
                dt
            })
            .collect()
    };
    for f in natives {
        let times = pass(&mut |s, c| {
            if let Some(Shape { m, n, k }) = s {
                f.gemm(threads, m, n, k, &a, nn, &b, nn, c, nn)
            }
        });
        row(f.name(), times, "-".into());
    }
    type Backend = (String, Vec<Arc<dyn NativeGemm>>, ozaki::auto::CostModel, bool);
    let autos: [Backend; 3] = [
        (format!("auto + {}", one.name), vec![one.clone() as Arc<dyn NativeGemm>], model_one, false),
        ("auto + all".into(), natives.to_vec(), model_all, false),
        ("auto + all, isolated classes".into(), natives.to_vec(), model_all, true),
    ];
    for (name, nat, model, isolated) in autos {
        let mut auto = Auto::new();
        for f in nat {
            auto.add_native(f);
        }
        auto.model = model;
        auto.isolated_classes = isolated;
        // Called with None after each pass, to record that pass's counts.
        let mut counts = vec![];
        let mut last = (0, 0);
        let times = pass(&mut |s, c| match s {
            Some(Shape { m, n, k }) => {
                auto.dgemm(&policy, m, n, k, &a, nn, &b, nn, c, nn);
            }
            None => {
                counts.push(format!("{}/{}", auto.trial_calls - last.0, auto.retime_calls - last.1));
                last = (auto.trial_calls, auto.retime_calls);
            }
        });
        row(name, times, counts.join(", "));
    }
    println!("| per-shape best | {} | 1.00x | - |", vec![format!("{:.1}", oracle * 1e3); passes].join(" | "));
}

/// Calls of "Ozaki auto + all" per shape before it is timed with the others.
const SETTLE: u32 = 16;

/// faer as a native path.
struct Faer;
impl NativeGemm for Faer {
    fn name(&self) -> String {
        "faer".into()
    }
    fn gemm(&self, threads: usize, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize) {
        let par = if threads > 1 { faer::Par::rayon(threads) } else { faer::Par::Seq };
        let am = faer::MatRef::from_column_major_slice_with_stride(&a[..lda * (k - 1) + m], m, k, lda);
        let bm = faer::MatRef::from_column_major_slice_with_stride(&b[..ldb * (n - 1) + k], k, n, ldb);
        let cm = faer::MatMut::from_column_major_slice_with_stride_mut(&mut c[..ldc * (n - 1) + m], m, n, ldc);
        faer::linalg::matmul::matmul(cm, faer::Accum::Replace, am, bm, 1.0, par);
    }
}

/// m x n x k, column-major without padding.
#[derive(Clone, Copy)]
struct Shape {
    m: usize,
    n: usize,
    k: usize,
}

impl Shape {
    fn parse(s: &str) -> Option<Shape> {
        let v: Vec<usize> = s.split('x').map(|x| x.parse().ok()).collect::<Option<_>>()?;
        match v[..] {
            [n] => Some(Shape { m: n, n, k: n }),
            [m, n, k] => Some(Shape { m, n, k }),
            _ => None,
        }
    }
    fn label(self) -> String {
        if self.m == self.n && self.n == self.k { self.n.to_string() } else { format!("{}x{}x{}", self.m, self.n, self.k) }
    }
    fn gflop(self) -> f64 {
        2.0 * (self.m * self.n * self.k) as f64 / 1e9
    }
}

/// max_ij |C - R| / max_ij (|A||B|)_ij, with R from the dgemm crate. |A||B| is bounded by
/// the product of the largest row and column 1-norms, which is enough for a sanity check.
fn err(s: Shape, a: &[f64], b: &[f64], c: &[f64], r: &[f64]) -> f64 {
    // f64::max drops NaN, so a C left unwritten (filled with NaN) is caught explicitly.
    if c.iter().any(|x| x.is_nan()) {
        return f64::NAN;
    }
    let Shape { m, n, k } = s;
    let d = c.iter().zip(r).map(|(x, y)| (x - y).abs()).fold(0.0, f64::max);
    let row = (0..m).map(|i| (0..k).map(|l| a[i + l * m].abs()).sum::<f64>()).fold(0.0, f64::max);
    let col = (0..n).map(|j| b[j * k..(j + 1) * k].iter().map(|x| x.abs()).sum::<f64>()).fold(0.0, f64::max);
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
fn explain(auto: &mut Auto, threads: usize, sizes: &[Shape], phi: f64, budget: f64) {
    println!("\n{threads} thread(s), phi = {phi}. Times in ms, measured / predicted. Bound predicted as INT8 / BF16 (2x).\n");
    println!("Where native is chosen, Ozaki is still timed at the N the bound needs (without the cost model), marked *.");
    println!("Ozaki parts: prep (wall) / INT8 GEMM / reduce + CRT (main phase wall, split by CPU time).\n");
    println!("Native: best of the native path, as `Auto::native_gemm` runs it (with several libraries: the one it settles on), / prediction.\n");
    println!("| shape | path (reason) | r (sampled) | N needed | bound | Ozaki at N (without bound) | parts measured | parts predicted | native library | native | auto total | auto vs native |");
    println!("|---|---|---|---|---|---|---|---|---|---|---|---|");
    let mut oz = Ozaki::new();
    for &sh in sizes {
        let Shape { m, n, k } = sh;
        let (a, b) = (mat(m * k, phi, 1), mat(k * n, phi, 2));
        let mut c = vec![0.0; m * n];
        let policy = Policy { tol: Tol::NativeBound, threads, cost_model: true };
        let mut d = auto.decide(&policy, m, n, k, &a, m, &b, k);
        let mut t_bound = f64::INFINITY;
        for _ in 0..5 {
            d = auto.decide(&policy, m, n, k, &a, m, &b, k);
            t_bound = t_bound.min(d.t_bound);
        }
        let (nm, star) = match d.required_moduli {
            Some(nm) => (Some(nm), ""),
            None => (auto.decide(&Policy { cost_model: false, ..policy }, m, n, k, &a, m, &b, k).required_moduli, "*"),
        };
        let mut st = ozaki::ozaki::Stats { total: f64::INFINITY, ..Default::default() };
        let t_oz = nm.map(|nm| {
            let cfg = Config { moduli: nm, threads, ..Default::default() };
            oz.dgemm(&cfg, m, n, k, &a, m, &b, k, &mut c, m);
            let start = Instant::now();
            while start.elapsed().as_secs_f64() < budget || st.total == f64::INFINITY {
                let s = oz.dgemm(&cfg, m, n, k, &a, m, &b, k, &mut c, m);
                if s.total < st.total {
                    st = s;
                }
            }
            st.total
        });
        let parts = |p: [f64; 3]| p.map(|t| format!("{:.1}", t * 1e3)).join(" / ");
        let cpu = st.gemm_cpu + st.fold_cpu + st.finalize_cpu;
        let measured = if t_oz.is_some() { parts([st.prep, st.main * st.gemm_cpu / cpu, st.main * (st.fold_cpu + st.finalize_cpu) / cpu]) } else { "-".into() };
        let predicted = nm.map_or("-".into(), |nm| parts(auto.model.ozaki_parts(nm, m, n, k, threads)));
        while auto.native_pick(threads, m, n, k).1 {
            auto.native_gemm(threads, m, n, k, &a, m, &b, k, &mut c, m);
        }
        let t_nat = best_of(budget, || auto.native_gemm(threads, m, n, k, &a, m, &b, k, &mut c, m));
        // The native time measured above settles the shape class: decide again with it.
        d = auto.decide(&policy, m, n, k, &a, m, &b, k);
        let lib = auto.native_choice(threads, m, n, k).map_or("-".into(), |(l, _)| l);
        let t_auto = best_of(budget, || {
            auto.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c, m);
        });
        let pb = auto.model.bound(m, n, k, threads);
        let ms = |t: f64| format!("{:.1}", t * 1e3);
        println!(
            "| {} | {} ({:?}) | {} ({}) | {}{star} | {} / {} / {} | {} | {measured} | {predicted} | {lib} | {} / {} | {} | {:.2}x |",
            sh.label(),
            path_str(d.path),
            d.reason,
            d.ratio.map_or("-".into(), |r| format!("{r:.1e}")),
            d.ratio_upper.map_or("-".into(), |r| format!("{r:.1e}")),
            nm.map_or("-".into(), |n| n.to_string()),
            ms(t_bound),
            ms(pb),
            ms(2.0 * pb),
            match (t_oz, nm) {
                (Some(t), Some(nm)) => format!("{} / {}", ms(t), ms(auto.model.ozaki(nm, m, n, k, threads))),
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
    let (mut lu, mut passes, mut left) = (None, 4usize, false);
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--rounds" => (rounds, i) = (args[i + 1].parse().unwrap(), i + 1),
            "--budget" => (budget, i) = (args[i + 1].parse().unwrap(), i + 1),
            "--phi" => (phi, i) = (args[i + 1].parse().unwrap(), i + 1),
            "--explain" => explain_only = true,
            "--lu" => {
                let (n, b) = args[i + 1].split_once(':').expect("--lu N:B");
                lu = Some((n.parse::<usize>().unwrap(), b.parse::<usize>().unwrap()));
                i += 1;
            }
            "--passes" => (passes, i) = (args[i + 1].parse().unwrap(), i + 1),
            "--left" => left = true,
            s => nums.push(s.to_string()),
        }
        i += 1;
    }
    let usage = "usage: libs <threads> [n | MxNxK ..] [--rounds R] [--budget S] [--phi P] [--explain] | libs <threads> --lu N:B [--left] [--passes P]";
    let threads = nums.first().map_or(1, |s| s.parse().expect(usage));
    let sizes: Vec<Shape> = if nums.len() > 1 {
        nums[1..].iter().map(|s| Shape::parse(s).expect(usage)).collect()
    } else {
        [256, 512, 1024, 2048, 4096].map(|n| Shape { m: n, n, k: n }).to_vec()
    };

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
    let mut auto_all = Auto::new();
    for l in &libs {
        auto_all.add_native(l.clone());
    }
    auto_all.add_native(Arc::new(Faer));
    auto_all.add_native(Arc::new(DgemmCrate));
    let want = std::env::var("NATIVE").ok();
    if want.as_deref().is_some_and(|w| w.eq_ignore_ascii_case("all")) {
        let (g1, gt) = auto_all.calibrate_native(threads);
        println!("- cost model of \"Ozaki auto + all\" ({}): native {g1:.1} GFLOPS on 1 thread, {gt:.1} on {threads}", auto_all.native_name());
        if explain_only {
            explain(&mut auto_all, threads, &sizes, phi, budget);
            return;
        }
        panic!("NATIVE=all is for --explain");
    }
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
    let (g1, gt) = auto_all.calibrate_native(threads);
    println!("- cost model of \"Ozaki auto + all\" ({}): native {g1:.1} GFLOPS on 1 thread, {gt:.1} on {threads}, the fastest at n = 1024", auto_all.native_name());
    if let Some((nn, bs)) = lu {
        let mut natives: Vec<Arc<dyn NativeGemm>> = libs.iter().map(|l| l.clone() as Arc<dyn NativeGemm>).collect();
        natives.push(Arc::new(Faer));
        natives.push(Arc::new(DgemmCrate));
        lu_sequence(threads, nn, bs, left, passes, &natives, &native_lib, auto_lib.model, auto_all.model);
        return;
    }
    println!("\nFP64 GEMM GFLOPS (2mnk / best time), {threads} thread(s), phi = {phi}, best of {rounds} round(s) x {budget} s.");
    println!("Error: max |C - C_dgemm| / (max row 1-norm of A x max column 1-norm of B).\n");

    let fpar = if threads > 1 { faer::Par::rayon(threads) } else { faer::Par::Seq };
    let nlib = libs.len() + 2; // the libraries, faer and the dgemm crate
    let mut names: Vec<String> = libs.iter().map(|l| l.name.clone()).collect();
    let auto_name = format!("Ozaki auto + {}", native_lib.name);
    names.extend(["faer", "dgemm crate", "Ozaki N=14", "Ozaki auto"].map(String::from));
    names.push(auto_name.clone());
    names.push("Ozaki auto + all".into());
    println!("| n | {} | best library | auto paths | {auto_name} vs best library | auto + all vs best library |", names.join(" | "));
    println!("|---|{}---|---|---|---|", "---|".repeat(names.len()));
    let mut errs: Vec<(String, Vec<f64>)> = vec![];
    // Shape, calls, their time, best time afterwards, (trial calls, retimes).
    type Settle = (String, usize, f64, f64, (u64, u64));
    let mut trials: Vec<Settle> = vec![];

    let mut oz = Ozaki::new();
    for &sh in &sizes {
        let Shape { m, n, k } = sh;
        let (a, b) = (mat(m * k, phi, 1), mat(k * n, phi, 2));
        let mut r = vec![0.0; m * n];
        let mut c0 = vec![0.0; m * n];
        let dcfg = dgemm::Config::auto().threads(threads);
        let native = |c: &mut [f64]| dgemm::gemm(&dcfg, 1.0, dgemm::MatRef::col_major(&a, m, k, m), dgemm::MatRef::col_major(&b, k, n, k), 0.0, dgemm::MatMut::col_major(c, m, n, m));
        native(&mut r);
        let ocfg = Config { moduli: 14, threads, ..Default::default() };
        let policy = Policy { tol: Tol::NativeBound, threads, cost_model: true };
        let paths = format!(
            "{} / {}",
            path_str(auto.decide(&policy, m, n, k, &a, m, &b, k).path),
            path_str(auto_lib.decide(&policy, m, n, k, &a, m, &b, k).path)
        );
        // The first calls of "auto + all" on this shape, back to back, while it tries the
        // native candidates (and Ozaki), with the 8th and 16th calls retiming the other path.
        let (mut ntrial, mut t_trial) = (0, 0.0);
        let counts0 = (auto_all.trial_calls, auto_all.retime_calls);
        std::thread::sleep(Duration::from_millis(300));
        while auto_all.shape_calls(threads, m, n, k) < SETTLE {
            let t = Instant::now();
            let pick = auto_all.native_pick(threads, m, n, k).0;
            let d = auto_all.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c0, m);
            if std::env::var("DEBUG_SETTLE").is_ok() {
                eprintln!("{} {:?} {:?} lib {pick} {:.1} ms, pred native {:.1} ozaki {:?} bound {:.1}", sh.label(), d.path, d.reason, t.elapsed().as_secs_f64() * 1e3, d.predicted_native * 1e3, d.predicted_ozaki.map(|x| x * 1e3), d.t_bound * 1e3);
            }
            t_trial += t.elapsed().as_secs_f64();
            ntrial += 1;
        }
        let settle_counts = (auto_all.trial_calls - counts0.0, auto_all.retime_calls - counts0.1);
        let nb = names.len();
        let mut best = vec![f64::INFINITY; nb];
        let mut e = vec![0.0; nb];
        let mut c = vec![0.0; m * n];
        let flops = sh.gflop();
        for _ in 0..rounds {
            for (j, t) in best.iter_mut().enumerate() {
                // Let the previous library's worker threads stop spinning.
                std::thread::sleep(Duration::from_millis(300));
                c.fill(f64::NAN);
                let dt = if j < libs.len() {
                    best_of(budget, || libs[j].dgemm(m, n, k, &a, m, &b, k, &mut c, m))
                } else {
                    match j - libs.len() {
                        0 => best_of(budget, || {
                            let am = faer::MatRef::from_column_major_slice(&a, m, k);
                            let bm = faer::MatRef::from_column_major_slice(&b, k, n);
                            let cm = faer::MatMut::from_column_major_slice_mut(&mut c, m, n);
                            faer::linalg::matmul::matmul(cm, faer::Accum::Replace, am, bm, 1.0, fpar);
                        }),
                        1 => best_of(budget, || native(&mut c)),
                        2 => best_of(budget, || {
                            oz.dgemm(&ocfg, m, n, k, &a, m, &b, k, &mut c, m);
                        }),
                        3 => best_of(budget, || {
                            auto.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c, m);
                        }),
                        4 => best_of(budget, || {
                            auto_lib.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c, m);
                        }),
                        _ => best_of(budget, || {
                            auto_all.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c, m);
                        }),
                    }
                };
                *t = t.min(dt);
                e[j] = err(sh, &a, &b, &c, &r);
            }
        }
        let gf: Vec<f64> = best.iter().map(|t| flops / t).collect();
        let (bi, bg) = gf[..nlib].iter().enumerate().fold((0, 0.0), |m, (i, &g)| if g > m.1 { (i, g) } else { m });
        let all_path = match auto_all.decide(&policy, m, n, k, &a, m, &b, k).path {
            Path::Native => auto_all.native_choice(threads, m, n, k).map_or("native".into(), |(l, _)| l),
            p => path_str(p),
        };
        println!(
            "| {} | {} | {} | {paths} / {all_path} | {:.2}x | {:.2}x |",
            sh.label(),
            gf.iter().map(|g| format!("{g:.1}")).collect::<Vec<_>>().join(" | "),
            names[bi],
            gf[nb - 2] / bg,
            gf[nb - 1] / bg
        );
        trials.push((sh.label(), ntrial, t_trial, best[nb - 1], settle_counts));
        errs.push((sh.label(), e));
    }
    println!("\nThe first {SETTLE} calls of \"Ozaki auto + all\" on each shape, back to back: trying the native candidates and Ozaki, then retiming:\n");
    println!("| n | calls | trial calls / retimes | mean time (ms) | best time afterwards (ms) | extra time in all (calls of the best time) |\n|---|---|---|---|---|---|");
    for (n, calls, t, b, (tr, rt)) in trials {
        let mean = if calls > 0 { format!("{:.1}", t / calls as f64 * 1e3) } else { "-".into() };
        println!("| {n} | {calls} | {tr} / {rt} | {mean} | {:.1} | {:.1} |", b * 1e3, (t - calls as f64 * b) / b);
    }
    println!("\n| n | {} |\n|---|{}", names.join(" | "), "---|".repeat(names.len()));
    for (n, e) in errs {
        println!("| {n} | {} |", e.iter().map(|x| format!("{x:.1e}")).collect::<Vec<_>>().join(" | "));
    }
}

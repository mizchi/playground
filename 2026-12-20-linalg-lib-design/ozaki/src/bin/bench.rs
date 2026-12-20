//! Usage:
//!   bench amx-peak                     register-only TDPBSSD throughput
//!   bench i8gemm [sizes..]             INT8 GEMM (AMX, packed operands), 1 thread and all threads
//!   bench accuracy [n] [k]             error vs exact, by input range (phi) and number of moduli
//!   bench compare <threads> [sizes..]  time: native FP64 (dgemm crate, OpenBLAS) vs Ozaki-II
//!   bench tune <n> <threads>           sweep (mb, nb, kc) of the Ozaki driver

use ozaki::amx;
use ozaki::auto::{Auto, Path, Policy, Tol};
use ozaki::ozaki::{Config, Crt, Ozaki};
use ozaki::auto::scale_exponent;
use ozaki::reference::sampled_error;
use std::time::Instant;

#[cfg(feature = "openblas")]
mod openblas {
    use std::ffi::c_int;
    unsafe extern "C" {
        fn cblas_dgemm(order: c_int, ta: c_int, tb: c_int, m: c_int, n: c_int, k: c_int, alpha: f64, a: *const f64, lda: c_int, b: *const f64, ldb: c_int, beta: f64, c: *mut f64, ldc: c_int);
        fn openblas_set_num_threads(n: c_int);
    }
    pub fn set_threads(n: usize) {
        unsafe { openblas_set_num_threads(n as c_int) }
    }
    pub fn dgemm(m: usize, n: usize, k: usize, a: &[f64], b: &[f64], c: &mut [f64]) {
        let (m, n, k) = (m as c_int, n as c_int, k as c_int);
        unsafe { cblas_dgemm(102, 111, 111, m, n, k, 1.0, a.as_ptr(), m, b.as_ptr(), k, 0.0, c.as_mut_ptr(), m) }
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
    /// (u - 0.5) * exp(phi * N(0,1)): phi controls the exponent range (as in the Ozaki-scheme papers).
    fn phi(&mut self, phi: f64) -> f64 {
        (self.u() - 0.5) * (phi * self.normal()).exp()
    }
}

fn mat(len: usize, phi: f64, seed: u64) -> Vec<f64> {
    let mut r = Rng(seed);
    (0..len).map(|_| r.phi(phi)).collect()
}

fn native(threads: usize, m: usize, n: usize, k: usize, a: &[f64], b: &[f64], c: &mut [f64]) {
    use dgemm::{Config as DConfig, MatMut, MatRef, gemm};
    let cfg = DConfig::auto().threads(threads);
    gemm(&cfg, 1.0, MatRef::col_major(a, m, k, m), MatRef::col_major(b, k, n, k), 0.0, MatMut::col_major(c, m, n, m));
}

fn amx_peak() {
    use std::arch::asm;
    let run = || {
        amx::configure();
        let iters = 1_000_000u64;
        let t = Instant::now();
        unsafe {
            asm!("tilezero tmm0", "tilezero tmm1", "tilezero tmm2", "tilezero tmm3", "tilezero tmm4", "tilezero tmm5",
                 "2:", "tdpbssd tmm0, tmm4, tmm5", "tdpbssd tmm1, tmm4, tmm5", "tdpbssd tmm2, tmm4, tmm5", "tdpbssd tmm3, tmm4, tmm5",
                 "dec {n}", "jnz 2b", n = inout(reg) iters => _, options(nostack, nomem));
        }
        let dt = t.elapsed().as_secs_f64();
        amx::release();
        (iters * 4) as f64 * 16.0 * 16.0 * 64.0 * 2.0 / dt / 1e12
    };
    let nt = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    run();
    let one = run();
    let all: f64 = std::thread::scope(|s| {
        let hs: Vec<_> = (0..nt).map(|_| s.spawn(run)).collect();
        hs.into_iter().map(|h| h.join().unwrap()).sum()
    });
    println!("AMX INT8 TDPBSSD peak: 1 thread = {one:.2} TOPS, {nt} threads = {all:.2} TOPS");
    amx::configure();
    let iters = 1_000_000u64;
    let t = Instant::now();
    unsafe {
        asm!("tilezero tmm0", "tilezero tmm1", "tilezero tmm2", "tilezero tmm3", "tilezero tmm4", "tilezero tmm5",
             "2:", "tdpbf16ps tmm0, tmm4, tmm5", "tdpbf16ps tmm1, tmm4, tmm5", "tdpbf16ps tmm2, tmm4, tmm5", "tdpbf16ps tmm3, tmm4, tmm5",
             "dec {n}", "jnz 2b", n = inout(reg) iters => _, options(nostack, nomem));
    }
    let dt = t.elapsed().as_secs_f64();
    amx::release();
    println!("AMX BF16 TDPBF16PS peak: 1 thread = {:.2} TFLOPS", (iters * 4) as f64 * 16.0 * 16.0 * 32.0 * 2.0 / dt / 1e12);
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

fn i8gemm(sizes: &[usize]) {
    let nt = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    println!("| n | 1 thread TOPS | {nt} threads TOPS |\n|---|---|---|");
    for &n in sizes {
        let mut r = Rng(7);
        let a: Vec<i8> = (0..n * n).map(|_| (r.u() * 256.0) as i32 as i8).collect();
        let (ap, bp) = (amx::pack_a(n, n, &a, n), amx::pack_b(n, n, &a, n));
        let mut c = vec![0i32; n * n];
        let ops = 2.0 * (n as f64).powi(3);
        let t1 = best_of(0.5, || amx::gemm_packed(n, n, n, &ap, &bp, &mut c, 1));
        let tn = best_of(0.5, || amx::gemm_packed(n, n, n, &ap, &bp, &mut c, nt));
        println!("| {n} | {:.2} | {:.2} |", ops / t1 / 1e12, ops / tn / 1e12);
    }
}

fn accuracy(n: usize, k: usize) {
    println!("Max error over 3000 sampled entries, m = n = {n}, k = {k}.");
    println!("cw = |C - exact| / (|A||B|) (componentwise), rel = |C - exact| / |exact|.\n");
    let moduli = [6, 8, 10, 12, 13, 14, 15, 16];
    print!("| phi | native FP64 cw / rel |");
    for nm in moduli {
        print!(" Ozaki N={nm} (log2 M={:.0}) |", Crt::new(nm).log2_m());
    }
    println!("\n|---|---|{}", "---|".repeat(moduli.len()));
    for phi in [0.0, 0.5, 1.0, 2.0, 4.0] {
        let a = mat(n * k, phi, 11);
        let b = mat(k * n, phi, 12);
        let mut c = vec![0.0; n * n];
        native(1, n, n, k, &a, &b, &mut c);
        let (cw, rel) = sampled_error(n, n, k, &a, &b, &c, 3000, 99);
        print!("| {phi} | {cw:.1e} / {rel:.1e} |");
        let mut oz = Ozaki::new();
        for nm in moduli {
            let cfg = Config { moduli: nm, threads: 4, ..Default::default() };
            oz.dgemm(&cfg, n, n, k, &a, n, &b, k, &mut c, n);
            let (cw, rel) = sampled_error(n, n, k, &a, &b, &c, 3000, 99);
            print!(" {cw:.1e} / {rel:.1e} |");
        }
        println!();
    }
}

fn compare(threads: usize, sizes: &[usize]) {
    #[cfg(feature = "openblas")]
    openblas::set_threads(threads);
    println!("Effective FP64 GFLOPS (2n^3 / best time), {threads} thread(s). Ozaki breakdown: % of wall time in prep, and of the main phase's CPU time in INT8 GEMM / reduce (Y mod m) / CRT + conversion.\n");
    println!("| n | native (dgemm crate) | OpenBLAS | Ozaki N=12 | Ozaki N=14 | Ozaki N=16 | N=14 vs native | N=14 breakdown prep / gemm / reduce / crt |");
    println!("|---|---|---|---|---|---|---|---|");
    let mut oz = Ozaki::new();
    for &n in sizes {
        let a = mat(n * n, 0.0, 1);
        let b = mat(n * n, 0.0, 2);
        let mut c = vec![0.0; n * n];
        let flops = 2.0 * (n as f64).powi(3) / 1e9;
        let budget = 3.0;
        let t_nat = best_of(budget, || native(threads, n, n, n, &a, &b, &mut c));
        #[cfg(feature = "openblas")]
        let ob = format!("{:.1}", flops / best_of(budget, || openblas::dgemm(n, n, n, &a, &b, &mut c)));
        #[cfg(not(feature = "openblas"))]
        let ob = "-".to_string();
        let mut row = vec![];
        let mut st14 = Default::default();
        for nm in [12, 14, 16] {
            let cfg = Config { moduli: nm, threads, ..Default::default() };
            let mut best = (f64::INFINITY, Default::default());
            oz.dgemm(&cfg, n, n, n, &a, n, &b, n, &mut c, n);
            let start = Instant::now();
            while start.elapsed().as_secs_f64() < budget || best.0 == f64::INFINITY {
                let st = oz.dgemm(&cfg, n, n, n, &a, n, &b, n, &mut c, n);
                if st.total < best.0 {
                    best = (st.total, st);
                }
            }
            if nm == 14 {
                st14 = best.1;
            }
            row.push(best.0);
        }
        let s: ozaki::ozaki::Stats = st14;
        let cpu = s.gemm_cpu + s.fold_cpu + s.finalize_cpu;
        println!(
            "| {n} | {:.1} | {ob} | {:.1} | {:.1} | {:.1} | {:.2}x | {:.0}% / {:.0}% / {:.0}% / {:.0}% |",
            flops / t_nat,
            flops / row[0],
            flops / row[1],
            flops / row[2],
            t_nat / row[1],
            100.0 * s.prep / s.total,
            100.0 * s.gemm_cpu / cpu,
            100.0 * s.fold_cpu / cpu,
            100.0 * s.finalize_cpu / cpu
        );
    }
}

fn path_str(p: Path) -> String {
    match p {
        Path::Native => "native".into(),
        Path::Ozaki { moduli } => format!("N={moduli}"),
    }
}

/// Selection without the cost model: chosen path, guaranteed and measured errors,
/// and the oracle N (fewest moduli whose measured error meets tol).
fn auto_accuracy(n: usize) {
    let (m, k) = (n, n);
    let mut auto = Auto::new();
    let mut oz = Ozaki::new();
    let tols = [Tol::NativeBound, Tol::Value(1e-12), Tol::Value(1e-14), Tol::Value(1e-15)];
    println!("m = n = k = {n}, 1 thread, no cost model. Errors: max over 3000 sampled entries of |C - exact| / (|A||B|).");
    println!("Cell: chosen path (oracle N) / guaranteed bound / measured error. gamma_k = {:.1e}.\n", Tol::NativeBound.value(k));
    println!("| phi | ratio r | bound time | tol = gamma_k | tol = 1e-12 | tol = 1e-14 | tol = 1e-15 |\n|---|---|---|---|---|---|---|");
    for (s, phi) in [0.0, 0.5, 1.0, 2.0, 4.0].into_iter().enumerate() {
        let a = mat(m * k, phi, 100 + s as u64);
        let b = mat(k * n, phi, 200 + s as u64);
        let mut c = vec![0.0; m * n];
        // Measured error of every N (for the oracle).
        let errs: Vec<f64> = (1..=16)
            .map(|nm| {
                oz.dgemm(&Config { moduli: nm, ..Default::default() }, m, n, k, &a, m, &b, k, &mut c, m);
                sampled_error(m, n, k, &a, &b, &c, 3000, 9).0
            })
            .collect();
        let mut line = String::new();
        let mut head = String::new();
        for tol in tols {
            let policy = Policy { tol, threads: 1, cost_model: false };
            let d = auto.dgemm(&policy, m, n, k, &a, m, &b, k, &mut c, m);
            let err = sampled_error(m, n, k, &a, &b, &c, 3000, 9).0;
            let oracle = errs.iter().position(|&e| e <= d.tol).map_or("-".to_string(), |i| (i + 1).to_string());
            line += &format!(" {} ({oracle}) / {:.1e} / {:.1e} |", path_str(d.path), d.guaranteed, err);
            if head.is_empty() {
                head = format!("{} | {:.1} ms", d.ratio.map_or("-".into(), |r| format!("{r:.1e}")), d.t_bound * 1e3);
            }
        }
        println!("| {phi} | {head} |{line}");
    }
}

/// Where the pessimism of the bound comes from: r from the 7-bit lower bound
/// against the true r = min (|A||B|) / G (|A||B| in FP64), the entry that attains
/// it, and the r that the measured errors would need (oracle).
fn auto_r(n: usize) {
    let (m, k) = (n, n);
    let mut auto = Auto::new();
    let mut oz = Ozaki::new();
    let ce = |x: f64| x.log2().ceil();
    println!("| phi | r (7-bit bound) | r (true) | argmin: |A||B| / 2^c ||B_j||_1 / 2^d ||A_i||_1 | r needed by measured errors (N=10..16) |\n|---|---|---|---|---|");
    for (s, phi) in [0.0, 1.0, 2.0, 3.0, 4.0].into_iter().enumerate() {
        let a = mat(m * k, phi, 100 + s as u64);
        let b = mat(k * n, phi, 200 + s as u64);
        let d = auto.decide(&Policy { tol: Tol::Value(1e-300), threads: 1, cost_model: false }, m, n, k, &a, m, &b, k);
        let (aa, ba): (Vec<f64>, Vec<f64>) = (a.iter().map(|x| x.abs()).collect(), b.iter().map(|x| x.abs()).collect());
        let mut ab = vec![0.0; m * n];
        native(4, m, n, k, &aa, &ba, &mut ab);
        let ra: Vec<(f64, f64)> = (0..m).map(|i| {
            let (mut sq, mut n1) = (0.0, 0.0);
            for p in 0..k { sq += a[i + p * m] * a[i + p * m]; n1 += aa[i + p * m]; }
            (ce(sq.sqrt()).exp2(), n1)
        }).collect();
        let cb: Vec<(f64, f64)> = (0..n).map(|j| {
            let col = &b[j * k..][..k];
            (ce(col.iter().map(|x| x * x).sum::<f64>().sqrt()).exp2(), col.iter().map(|x| x.abs()).sum())
        }).collect();
        let (mut best, mut arg) = (f64::INFINITY, (0, 0));
        for j in 0..n {
            for i in 0..m {
                let g = ra[i].0 * cb[j].1 + cb[j].0 * ra[i].1;
                let r = ab[i + j * m] / g;
                if r < best { best = r; arg = (i, j); }
            }
        }
        let (i, j) = arg;
        let mut need = String::new();
        let mut c = vec![0.0; m * n];
        for nm in 10..=16 {
            oz.dgemm(&Config { moduli: nm, ..Default::default() }, m, n, k, &a, m, &b, k, &mut c, m);
            let err = sampled_error(m, n, k, &a, &b, &c, 3000, 9).0;
            let e = scale_exponent(nm);
            need += &format!(" {:.0e}", (-(e as f64)).exp2() / (err - (-51f64).exp2()).max(1e-300));
        }
        println!("| {phi} | {:.1e} | {best:.1e} | {:.1e} / {:.1e} / {:.1e} |{need} |", d.ratio.unwrap_or(0.0), ab[i + j * m], ra[i].0 * cb[j].1, cb[j].0 * ra[i].1);
    }
}

/// Cost model against measurements: native and Ozaki (N = 12, 14, 16) times.
fn auto_model(threads: usize, sizes: &[usize]) {
    let model = ozaki::auto::CostModel::default();
    let mut oz = Ozaki::new();
    println!("{threads} thread(s): measured / predicted (ms)\n\n| n | native | N=12 | N=14 | N=16 |\n|---|---|---|---|---|");
    for &n in sizes {
        let a = mat(n * n, 0.0, 1);
        let b = mat(n * n, 0.0, 2);
        let mut c = vec![0.0; n * n];
        let t_nat = best_of(1.5, || native(threads, n, n, n, &a, &b, &mut c));
        let mut row = format!("| {n} | {:.1} / {:.1} |", t_nat * 1e3, model.native(n, n, n, threads) * 1e3);
        for nm in [12, 14, 16] {
            let cfg = Config { moduli: nm, threads, ..Default::default() };
            let t = best_of(1.5, || {
                oz.dgemm(&cfg, n, n, n, &a, n, &b, n, &mut c, n);
            });
            row += &format!(" {:.1} / {:.1} |", t * 1e3, model.ozaki(nm, n, n, n, threads) * 1e3);
        }
        println!("{row}");
    }
}

/// Time of the bound alone (best of `reps`): packing and products.
fn bound_time(n: usize, phi: f64, threads: usize) {
    let a = mat(n * n, phi, 1);
    let b = mat(n * n, phi, 2);
    let mut auto = Auto::new();
    let policy = Policy { tol: Tol::Value(1e-300), threads, cost_model: false };
    let mut best = [f64::INFINITY; 2];
    for _ in 0..5 {
        let d = auto.decide(&policy, n, n, n, &a, n, &b, n);
        best = [best[0].min(d.t_bound_parts[0]), best[1].min(d.t_bound_parts[1])];
    }
    println!("n={n} phi={phi} bf16={}: pack {:.1} ms, products {:.1} ms", auto.bf16_bound, best[0] * 1e3, best[1] * 1e3);
}

/// With the cost model: decision, time of the automatic call (bound included)
/// against native, for well-scaled (phi = 0) and wide-range (phi = 2) inputs.
fn auto_speed(threads: usize, sizes: &[usize]) {
    println!("{threads} thread(s), tol = gamma_k. Time ratio = native time / automatic time (bound included); > 1 is faster.\n");
    println!("| n | phi | decision | reason | r (sampled r) | bound time (pack + products) | auto GFLOPS | native GFLOPS | ratio | predicted native / Ozaki (ms) |\n|---|---|---|---|---|---|---|---|---|---|");
    let mut auto = Auto::new();
    for &n in sizes {
        for phi in [0.0, 2.0] {
            let a = mat(n * n, phi, 1);
            let b = mat(n * n, phi, 2);
            let mut c = vec![0.0; n * n];
            let flops = 2.0 * (n as f64).powi(3) / 1e9;
            let policy = Policy { tol: Tol::NativeBound, threads, cost_model: true };
            let mut d = auto.decide(&policy, n, n, n, &a, n, &b, n);
            let t_auto = best_of(3.0, || {
                d = auto.dgemm(&policy, n, n, n, &a, n, &b, n, &mut c, n);
            });
            let t_nat = best_of(3.0, || native(threads, n, n, n, &a, &b, &mut c));
            println!(
                "| {n} | {phi} | {} | {:?} | {} | {:.1} ms ({:.1} + {:.1}) | {:.1} | {:.1} | {:.2}x | {:.1} / {} |",
                path_str(d.path),
                d.reason,
                d.ratio.map(|r| format!("{r:.1e}")).or(d.ratio_upper.map(|r| format!("({r:.1e})"))).unwrap_or("-".into()),
                d.t_bound * 1e3,
                d.t_bound_parts[0] * 1e3,
                d.t_bound_parts[1] * 1e3,
                flops / t_auto,
                flops / t_nat,
                t_nat / t_auto,
                d.predicted_native * 1e3,
                d.predicted_ozaki.map_or("-".into(), |t| format!("{:.1}", t * 1e3))
            );
        }
    }
}

fn tune(n: usize, threads: usize) {
    let a = mat(n * n, 0.0, 1);
    let b = mat(n * n, 0.0, 2);
    let mut c = vec![0.0; n * n];
    let mut oz = Ozaki::new();
    let flops = 2.0 * (n as f64).powi(3) / 1e9;
    println!("| mb | nb | kc | GFLOPS (N=14) | INT8 GEMM TOPS per thread |\n|---|---|---|---|---|");
    let mut rows = vec![];
    for mb in [256, 512, 1024] {
        for nb in [256, 512] {
            for kc in [256, 512, 1024] {
                let cfg = Config { moduli: 14, threads, mb, nb, kc };
                let mut gemm = f64::INFINITY;
                let t = best_of(0.5, || {
                    gemm = gemm.min(oz.dgemm(&cfg, n, n, n, &a, n, &b, n, &mut c, n).gemm_cpu);
                });
                rows.push((flops / t, flops * 14.0 / 1e3 / (gemm / threads as f64) / threads as f64, mb, nb, kc));
            }
        }
    }
    rows.sort_by(|x, y| y.0.total_cmp(&x.0));
    for (g, tops, mb, nb, kc) in rows {
        println!("| {mb} | {nb} | {kc} | {g:.1} | {tops:.2} |");
    }
}

fn main() {
    assert!(amx::available(), "this benchmark needs AMX-INT8");
    let args: Vec<String> = std::env::args().skip(1).collect();
    let nums = |from: usize| -> Vec<usize> { args.iter().skip(from).filter_map(|s| s.parse().ok()).collect() };
    match args.first().map(String::as_str) {
        Some("amx-peak") => amx_peak(),
        Some("kernel") => {
            // bench kernel <kt>: one micro-kernel call repeatedly on the same (cache-hot) panels.
            let kt = nums(1).first().copied().unwrap_or(8);
            let a = amx::Aligned::<i8>::zeroed((kt + 8) * 2048); // + slack for prefetches
            let b = amx::Aligned::<i8>::zeroed(kt * 2048);
            let mut c = amx::Aligned::<i32>::zeroed(32 * 32);
            amx::configure();
            let reps = 200_000_000 / (kt * 64 * 32 * 32 * 2 / 1000).max(1);
            let ops = reps as f64 * kt as f64 * 64.0 * 32.0 * 32.0 * 2.0;
            let variants: [(&str, unsafe fn(*const i8, *const i8, usize, *mut i32, usize, bool)); 4] =
                [("v1", amx::kernel), ("v2", amx::kernel_v2::<0>), ("v2+pf1", amx::kernel_v2::<1>), ("v2+pf4", amx::kernel_v2::<4>)];
            let mut line = format!("kt={kt:3} (A+B {:4} KiB):", kt * 4);
            for (name, f) in variants {
                let t = Instant::now();
                for _ in 0..reps {
                    unsafe { f(a.as_ptr(), b.as_ptr(), kt, c.as_mut_ptr(), 128, false) };
                }
                line += &format!("  {name} {:.2}", ops / t.elapsed().as_secs_f64() / 1e12);
            }
            println!("{line} TOPS");
            amx::release();
        }
        Some("i8gemm") => {
            let s = nums(1);
            i8gemm(if s.is_empty() { &[512, 1024, 2048, 4096] } else { &s });
        }
        Some("accuracy") => {
            let v = nums(1);
            accuracy(v.first().copied().unwrap_or(512), v.get(1).copied().unwrap_or(4096));
        }
        Some("compare") => {
            let v = nums(1);
            let threads = v.first().copied().unwrap_or(1);
            let sizes = if v.len() > 1 { v[1..].to_vec() } else { vec![512, 1024, 2048, 4096] };
            compare(threads, &sizes);
        }
        Some("auto") => {
            let v = nums(1);
            auto_accuracy(v.first().copied().unwrap_or(1024));
        }
        Some("auto-model") => {
            let v = nums(1);
            let threads = v.first().copied().unwrap_or(1);
            let sizes = if v.len() > 1 { v[1..].to_vec() } else { vec![1024, 2048, 4096] };
            auto_model(threads, &sizes);
        }
        Some("bound-time") => {
            let v = nums(1);
            let n = v.first().copied().unwrap_or(2048);
            let threads = v.get(1).copied().unwrap_or(1);
            bound_time(n, 0.0, threads);
            bound_time(n, 2.0, threads);
        }
        Some("auto-r") => {
            let v = nums(1);
            auto_r(v.first().copied().unwrap_or(1024));
        }
        Some("auto-speed") => {
            let v = nums(1);
            let threads = v.first().copied().unwrap_or(1);
            let sizes = if v.len() > 1 { v[1..].to_vec() } else { vec![512, 1024, 2048, 4096] };
            auto_speed(threads, &sizes);
        }
        Some("crt") => {
            // bench crt: ns per output element of the CRT combination alone (block 256 x 256).
            for nm in [12, 14, 16] {
                let (a, b) = (ozaki::ozaki::bench_crt(nm, 256, 256, false), ozaki::ozaki::bench_crt(nm, 256, 256, true));
                println!("N={nm}: {a:.2} ns/element (stride 64 KiB), {b:.2} ns/element (stride padded by 256 B)");
            }
        }
        Some("prep") => {
            // bench prep <n>: prep wall time (1 thread) against the number of moduli,
            // to separate the per-modulus residue cost from scaling and gathering.
            let n = nums(1).first().copied().unwrap_or(1024);
            let a: Vec<f64> = (0..n * n).map(|i| ((i * 2654435761) % 1000) as f64 / 999.0 - 0.5).collect();
            let mut c = vec![0.0; n * n];
            let mut oz = Ozaki::new();
            for nm in [1, 2, 7, 14] {
                let cfg = Config { moduli: nm, ..Default::default() };
                let best = (0..5).map(|_| oz.dgemm(&cfg, n, n, n, &a, n, &a, n, &mut c, n).prep).fold(f64::INFINITY, f64::min);
                println!("n={n} N={nm:2}: prep {:.2} ms = {:.2} ns per input element", best * 1e3, best * 1e9 / (2 * n * n) as f64);
            }
        }
        Some("blockloop") => {
            // bench blockloop <nrp> <ncp> <kct> <chunks>: the Ozaki main loop's kernel calls for one
            // block, with the panels of only `chunks` k chunks (cache resident when small).
            let v = nums(1);
            let (nrp, ncp, kct, chunks) = (v.first().copied().unwrap_or(8), v.get(1).copied().unwrap_or(8), v.get(2).copied().unwrap_or(8), v.get(3).copied().unwrap_or(1));
            let kt = kct * chunks;
            let pf_mode = v.get(4).copied().unwrap_or(0);
            let a = amx::Aligned::<i8>::zeroed(nrp * kt * 2048);
            let b = amx::Aligned::<i8>::zeroed(ncp * kt * 2048);
            let ldacc = ncp * 32;
            let mut acc = amx::Aligned::<i32>::zeroed(nrp * 32 * ldacc);
            amx::configure();
            let ops_block = (nrp * ncp * kt) as f64 * 64.0 * 32.0 * 32.0 * 2.0;
            let reps = (4e10 / ops_block).max(1.0) as usize;
            let t = Instant::now();
            for _ in 0..reps {
                for k0 in (0..kt).step_by(kct) {
                    for rpl in 0..nrp {
                        for cpl in 0..ncp {
                            unsafe {
                                amx::kernel(a[(rpl * kt + k0) * 2048..].as_ptr(), b[(cpl * kt + k0) * 2048..].as_ptr(), kct, acc.as_mut_ptr().add(rpl * 32 * ldacc + cpl * 32), ldacc * 4, k0 > 0)
                            };
                            // Optional: prefetch the next chunk's panels, spread over the calls.
                            if pf_mode > 0 && k0 + kct < kt {
                                let call = rpl * ncp + cpl;
                                let per = (nrp + ncp) * kct * 32 / (nrp * ncp); // lines per call
                                for x in call * per..(call + 1) * per {
                                    let (panel, line) = (x / (kct * 32), x % (kct * 32));
                                    let p = if panel < nrp { a[((panel * kt + k0 + kct) * 2048 + line * 64)..].as_ptr() } else { b[(((panel - nrp) * kt + k0 + kct) * 2048 + line * 64)..].as_ptr() };
                                    unsafe {
                                        use std::arch::x86_64::*;
                                        match pf_mode {
                                            1 => _mm_prefetch::<_MM_HINT_T0>(p),
                                            2 => _mm_prefetch::<_MM_HINT_T1>(p),
                                            _ => _mm_prefetch::<_MM_HINT_T2>(p),
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            amx::release();
            println!("nrp={nrp} ncp={ncp} kct={kct} chunks={chunks} pf={pf_mode} (A+B {} KiB, acc {} KiB): {:.2} TOPS", (a.len() + b.len()) / 1024, acc.len() / 256, ops_block * reps as f64 / t.elapsed().as_secs_f64() / 1e12);
        }
        Some("bw") => {
            // bench bw: read bandwidth over a 512 MiB buffer, 1 and 4 threads.
            let v = amx::Aligned::<u64>::zeroed(64 << 20);
            for threads in [1usize, 4] {
                let mut best = f64::INFINITY;
                for _ in 0..3 {
                    let t = Instant::now();
                    std::thread::scope(|s| {
                        for c in v.chunks(v.len() / threads) {
                            s.spawn(move || std::hint::black_box(c.iter().fold(0u64, |a, &x| a ^ x)));
                        }
                    });
                    best = best.min(t.elapsed().as_secs_f64());
                }
                println!("{threads} thread(s): {:.1} GB/s", (v.len() * 8) as f64 / best / 1e9);
            }
        }
        Some("tune") => {
            let v = nums(1);
            tune(v.first().copied().unwrap_or(2048), v.get(1).copied().unwrap_or(1));
        }
        _ => eprintln!("usage: bench amx-peak | i8gemm [sizes] | accuracy [n] [k] | compare <threads> [sizes] | tune <n> <threads> | crt | auto [n] | auto-speed <threads> [sizes] | auto-r [n] | auto-model <threads> [sizes] | bound-time <n> [threads]"),
    }
}

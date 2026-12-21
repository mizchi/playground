//! Usage:
//!   bench peak                      measured FMA peak (1 core / all cores)
//!   bench kernels [N]               every micro-kernel, single thread
//!   bench tune <kernel> [N]         sweep (mc, kc) for one kernel
//!   bench compare [st|mt] [sizes..] ours vs faer vs OpenBLAS (with --features openblas)

use dgemm::{Backend, Config, MatMut, MatRef, gemm, gemm_naive, kernels};
use std::time::Instant;

#[cfg(feature = "openblas")]
mod openblas {
    use std::ffi::{CStr, c_char, c_int};
    unsafe extern "C" {
        fn cblas_dgemm(order: c_int, ta: c_int, tb: c_int, m: c_int, n: c_int, k: c_int, alpha: f64, a: *const f64, lda: c_int, b: *const f64, ldb: c_int, beta: f64, c: *mut f64, ldc: c_int);
        fn openblas_set_num_threads(n: c_int);
        fn openblas_get_corename() -> *const c_char;
        fn openblas_get_config() -> *const c_char;
    }
    pub fn set_threads(n: usize) {
        unsafe { openblas_set_num_threads(n as c_int) }
    }
    pub fn info() -> String {
        unsafe {
            format!(
                "{} / core={}",
                CStr::from_ptr(openblas_get_config()).to_string_lossy(),
                CStr::from_ptr(openblas_get_corename()).to_string_lossy()
            )
        }
    }
    /// Column-major, no transpose.
    pub fn dgemm(n: usize, a: &[f64], b: &[f64], c: &mut [f64]) {
        let n = n as c_int;
        unsafe { cblas_dgemm(102, 111, 111, n, n, n, 1.0, a.as_ptr(), n, b.as_ptr(), n, 0.0, c.as_mut_ptr(), n) }
    }
}

fn rand_vec(n: usize, seed: u64) -> Vec<f64> {
    let mut s = seed;
    (0..n)
        .map(|_| {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((s >> 11) as f64 / (1u64 << 53) as f64) * 2.0 - 1.0
        })
        .collect()
}

/// Best-of GFLOPS for an n^3 GEMM, running for at least `budget` seconds.
fn measure(n: usize, budget: f64, mut f: impl FnMut()) -> f64 {
    f(); // warm-up (allocations, page faults, thread pool spin-up)
    let flops = 2.0 * (n as f64).powi(3);
    let start = Instant::now();
    let mut best = f64::INFINITY;
    let mut reps = 0;
    while reps < 3 || start.elapsed().as_secs_f64() < budget {
        let t = Instant::now();
        f();
        best = best.min(t.elapsed().as_secs_f64());
        reps += 1;
        if reps >= 200 {
            break;
        }
    }
    flops / best / 1e9
}

fn ours(cfg: &Config, n: usize, a: &[f64], b: &[f64], c: &mut [f64]) {
    gemm(cfg, 1.0, MatRef::col_major(a, n, n, n), MatRef::col_major(b, n, n, n), 0.0, MatMut::col_major(c, n, n, n));
}

fn faer_mm(n: usize, a: &[f64], b: &[f64], c: &mut [f64], par: faer::Par) {
    let a = faer::MatRef::from_column_major_slice(a, n, n);
    let b = faer::MatRef::from_column_major_slice(b, n, n);
    let c = faer::MatMut::from_column_major_slice_mut(c, n, n);
    faer::linalg::matmul::matmul(c, faer::Accum::Replace, a, b, 1.0, par);
}

fn max_rel_diff(x: &[f64], y: &[f64]) -> f64 {
    // f64::max drops NaN, so a NaN output would otherwise count as no error.
    if x.iter().chain(y).any(|v| !v.is_finite()) {
        return f64::INFINITY;
    }
    let scale = y.iter().fold(0.0f64, |m, v| m.max(v.abs())).max(1e-300);
    x.iter().zip(y).fold(0.0f64, |m, (p, q)| m.max((p - q).abs())) / scale
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx512f")]
unsafe fn fma_loop(iters: usize) -> f64 {
    use std::arch::x86_64::*;
    // 24 independent chains hide the 4-cycle FMA latency on 2 ports.
    let mut acc = [_mm512_set1_pd(1.0); 24];
    let x = _mm512_set1_pd(1.0000001);
    let y = _mm512_set1_pd(0.9999999);
    for _ in 0..iters {
        for a in acc.iter_mut() {
            *a = _mm512_fmadd_pd(*a, x, y);
        }
    }
    let mut s = _mm512_setzero_pd();
    for a in acc {
        s = _mm512_add_pd(s, a);
    }
    _mm512_reduce_add_pd(s)
}

fn peak() {
    #[cfg(target_arch = "x86_64")]
    {
        if !is_x86_feature_detected!("avx512f") {
            println!("AVX-512 FP64 FMA peak: unavailable (no avx512f)");
            return;
        }
        let iters = 20_000_000;
        let flops_per_thread = iters as f64 * 24.0 * 8.0 * 2.0;
        let run = |threads: usize| {
            let t = Instant::now();
            let s: f64 = std::thread::scope(|sc| {
                let hs: Vec<_> = (0..threads).map(|_| sc.spawn(|| unsafe { fma_loop(iters) })).collect();
                hs.into_iter().map(|h| h.join().unwrap()).sum()
            });
            std::hint::black_box(s);
            flops_per_thread * threads as f64 / t.elapsed().as_secs_f64() / 1e9
        };
        let nt = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
        run(1);
        println!("AVX-512 FP64 FMA peak: 1 thread = {:.1} GFLOPS, {nt} threads = {:.1} GFLOPS", run(1), run(nt));
    }
}

fn bench_kernels(n: usize) {
    let (a, b) = (rand_vec(n * n, 1), rand_vec(n * n, 2));
    let mut c = vec![0.0; n * n];
    println!("| kernel | mr x nr | GFLOPS (n={n}, 1 thread) |\n|---|---|---|");
    for kd in kernels::KERNELS.iter().filter(|k| (k.available)()) {
        // small_max(0): the direct path would bypass the kernel being measured.
        let cfg = Config::new(kd).small_max(0);
        let g = measure(n, 1.0, || ours(&cfg, n, &a, &b, &mut c));
        println!("| {} | {}x{} | {g:.1} |", kd.name, kd.mr, kd.nr);
    }
}

fn tune(name: &str, n: usize) {
    let kd = kernels::by_name(name).expect("unknown or unavailable kernel");
    let (a, b) = (rand_vec(n * n, 1), rand_vec(n * n, 2));
    let mut c = vec![0.0; n * n];
    let kcs = [128, 192, 256, 320, 384, 512];
    let mcs: [usize; 7] = [48, 96, 144, 192, 288, 384, 576];
    print!("| mc \\ kc |");
    for kc in kcs {
        print!(" {kc} |");
    }
    println!();
    println!("|---|{}", "---|".repeat(kcs.len()));
    for mc in mcs {
        let mc = mc.next_multiple_of(kd.mr);
        print!("| {mc} |");
        for kc in kcs {
            let cfg = Config::new(kd).blocking(mc, kc, kd.blocking.2).small_max(0);
            let g = measure(n, 0.5, || ours(&cfg, n, &a, &b, &mut c));
            print!(" {g:.1} |");
        }
        println!();
    }
}

/// Single thread: implementations run round-robin so that host noise (this is a
/// shared VM) hits all of them alike.
/// Multi thread: round-robin would be unfair, because a library that keeps its
/// workers spinning after a call (OpenBLAS, our pool) steals CPU from the next
/// one. So each implementation runs in its own block after an idle gap, and the
/// blocks are repeated for several rounds. Reports best / median GFLOPS.
fn compare(mt: bool, sizes: &[usize]) {
    let nt = if mt { std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1) } else { 1 };
    let cfg = Config::auto().threads(nt).backend(Backend::Pool);
    let cfg_rayon = cfg.backend(Backend::Rayon);
    let fpar = if mt { faer::Par::rayon(nt) } else { faer::Par::Seq };
    #[cfg(feature = "openblas")]
    {
        openblas::set_threads(nt);
        eprintln!("OpenBLAS: {}", openblas::info());
    }
    eprintln!("ours: kernel={} blocking={:?} threads={nt}", cfg.kernel.name, cfg.blocking);
    println!("GFLOPS, best / median ({nt} thread{})\n", if mt { "s, blocked runs with idle gaps" } else { ", interleaved rounds" });
    if mt {
        println!("| n | ours (pool) | ours (rayon) | faer | OpenBLAS | pool/OpenBLAS (median) | pool/rayon (median) |");
    } else {
        println!("| n | naive | ours ({}) | faer | OpenBLAS | ours/OpenBLAS (median) | max rel diff vs faer |", cfg.kernel.name);
    }
    println!("|---|---|---|---|---|---|---|");
    for &n in sizes {
        let (a, b) = (rand_vec(n * n, 1), rand_vec(n * n, 2));
        let mut c1 = vec![0.0; n * n];
        let mut c2 = vec![0.0; n * n];
        let mut c3 = vec![0.0; n * n];
        let mut c4 = vec![0.0; n * n];
        let naive = if n <= 512 && !mt {
            let mut c = vec![0.0; n * n];
            format!(
                "{:.2}",
                measure(n, 0.3, || gemm_naive(1.0, MatRef::col_major(&a, n, n, n), MatRef::col_major(&b, n, n, n), 0.0, MatMut::col_major(&mut c, n, n, n)))
            )
        } else {
            "-".into()
        };
        let mut impls: Vec<Box<dyn FnMut() + '_>> = vec![
            Box::new(|| ours(&cfg, n, &a, &b, &mut c1)),
            Box::new(|| faer_mm(n, &a, &b, &mut c2, fpar)),
        ];
        #[cfg(feature = "openblas")]
        impls.push(Box::new(|| openblas::dgemm(n, &a, &b, &mut c3)));
        #[cfg(not(feature = "openblas"))]
        let _ = &mut c3;
        if mt {
            impls.push(Box::new(|| ours(&cfg_rayon, n, &a, &b, &mut c4)));
        }
        let mut times: Vec<Vec<f64>> = vec![Vec::new(); impls.len()];
        let time = |f: &mut Box<dyn FnMut() + '_>, t: &mut Vec<f64>| {
            let s = Instant::now();
            f();
            t.push(s.elapsed().as_secs_f64());
        };
        if mt {
            for _round in 0..3 {
                for (f, t) in impls.iter_mut().zip(times.iter_mut()) {
                    std::thread::sleep(std::time::Duration::from_millis(400));
                    f(); // warm-up: wakes this library's threads
                    let start = Instant::now();
                    let first = t.len();
                    while t.len() - first < 3 || (start.elapsed().as_secs_f64() < 0.4 && t.len() - first < 200) {
                        time(f, t);
                    }
                }
            }
        } else {
            for f in impls.iter_mut() {
                f();
            }
            let start = Instant::now();
            while times[0].len() < 5 || (start.elapsed().as_secs_f64() < 3.0 && times[0].len() < 300) {
                for (f, t) in impls.iter_mut().zip(times.iter_mut()) {
                    time(f, t);
                }
            }
        }
        drop(impls);
        let flops = 2.0 * (n as f64).powi(3) / 1e9;
        let stat = |t: &mut Vec<f64>| -> (f64, f64) {
            t.sort_by(f64::total_cmp);
            (flops / t[0], flops / t[t.len() / 2])
        };
        let s: Vec<(f64, f64)> = times.iter_mut().map(stat).collect();
        let fmt = |x: (f64, f64)| format!("{:.1} / {:.1}", x.0, x.1);
        let has_ob = cfg!(feature = "openblas");
        let (g_ob, ratio) = if has_ob { (fmt(s[2]), format!("{:.2}", s[0].1 / s[2].1)) } else { ("-".into(), "-".into()) };
        if mt {
            let r = s[s.len() - 1];
            println!("| {n} | {} | {} | {} | {g_ob} | {ratio} | {:.2} |", fmt(s[0]), fmt(r), fmt(s[1]), s[0].1 / r.1);
            assert!(max_rel_diff(&c1, &c2) < 1e-12 && max_rel_diff(&c4, &c2) < 1e-12, "results differ");
        } else {
            println!("| {n} | {naive} | {} | {} | {g_ob} | {ratio} | {:.1e} |", fmt(s[0]), fmt(s[1]), max_rel_diff(&c1, &c2));
        }
    }
}

/// Round-trip latency of an empty parallel dispatch, back-to-back and after an
/// idle gap (where sleeping workers must be woken up).
fn forkjoin() {
    let nt = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    println!("| backend | back-to-back (median us) | after 10 ms idle (median us) |\n|---|---|---|");
    for backend in [Backend::Pool, Backend::Rayon] {
        // With one participant there is no parallel dispatch to time.
        if !dgemm::noop_dispatch(backend, nt) {
            println!("| {backend:?} | unavailable ({nt} thread) | unavailable |");
            continue;
        }
        let med = |gap: bool| {
            let mut t: Vec<f64> = (0..if gap { 50 } else { 2000 })
                .map(|_| {
                    if gap {
                        std::thread::sleep(std::time::Duration::from_millis(10));
                    }
                    let s = Instant::now();
                    assert!(dgemm::noop_dispatch(backend, nt));
                    s.elapsed().as_secs_f64() * 1e6
                })
                .collect();
            t.sort_by(f64::total_cmp);
            t[t.len() / 2]
        };
        println!("| {backend:?} | {:.2} | {:.2} |", med(false), med(true));
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let nums = |from: usize| -> Vec<usize> { args.iter().skip(from).filter_map(|s| s.parse().ok()).collect() };
    match args.first().map(String::as_str) {
        Some("peak") => peak(),
        Some("forkjoin") => forkjoin(),
        Some("kernels") => bench_kernels(nums(1).first().copied().unwrap_or(1024)),
        Some("one") => {
            // bench one <kernel> <mc> <kc> <n> <reps>: per-rep GFLOPS, to see run-to-run noise
            let v = nums(2);
            let kd = kernels::by_name(&args[1]).expect("kernel");
            let (n, reps) = (v[2], v[3]);
            let cfg = Config::new(kd).blocking(v[0], v[1], kd.blocking.2).small_max(0);
            let (a, b) = (rand_vec(n * n, 1), rand_vec(n * n, 2));
            let mut c = vec![0.0; n * n];
            ours(&cfg, n, &a, &b, &mut c);
            let g: Vec<String> = (0..reps)
                .map(|_| {
                    let t = Instant::now();
                    ours(&cfg, n, &a, &b, &mut c);
                    format!("{:.1}", 2.0 * (n as f64).powi(3) / t.elapsed().as_secs_f64() / 1e9)
                })
                .collect();
            println!("{} mc={} kc={} n={n}: {}", kd.name, v[0], v[1], g.join(" "));
        }
        Some("sweep") => {
            // bench sweep <n> <rounds>: all (kernel, mc, kc) configs round-robin, median GFLOPS
            let v = nums(1);
            let (n, rounds) = (v[0], v[1]);
            let (a, b) = (rand_vec(n * n, 1), rand_vec(n * n, 2));
            let mut c = vec![0.0; n * n];
            let mut cfgs = Vec::new();
            for kd in kernels::KERNELS.iter().filter(|k| (k.available)() && k.name.starts_with("avx512") && k.mr >= 16) {
                for mc in [96usize, 192, 288, 384] {
                    for kc in [128, 192, 256, 384] {
                        cfgs.push(Config::new(kd).blocking(mc.next_multiple_of(kd.mr), kc, kd.blocking.2).small_max(0));
                    }
                }
            }
            let mut times = vec![Vec::new(); cfgs.len()];
            for _ in 0..rounds {
                for (cfg, t) in cfgs.iter().zip(times.iter_mut()) {
                    let s = Instant::now();
                    ours(cfg, n, &a, &b, &mut c);
                    t.push(s.elapsed().as_secs_f64());
                }
            }
            let flops = 2.0 * (n as f64).powi(3) / 1e9;
            let mut rows: Vec<(f64, String)> = cfgs
                .iter()
                .zip(times.iter_mut())
                .map(|(cfg, t)| {
                    t.sort_by(f64::total_cmp);
                    let med = flops / t[t.len() / 2];
                    (med, format!("| {} | {} | {} | {:.1} | {:.1} |", cfg.kernel.name, cfg.blocking.mc, cfg.blocking.kc, med, flops / t[0]))
                })
                .collect();
            rows.sort_by(|x, y| y.0.total_cmp(&x.0));
            println!("| kernel | mc | kc | median | best |\n|---|---|---|---|---|");
            for (_, r) in rows {
                println!("{r}");
            }
        }
        Some("tune") => tune(&args[1], nums(2).first().copied().unwrap_or(1024)),
        Some("compare") => {
            let mt = args.get(1).map(String::as_str) == Some("mt");
            let mut sizes = nums(1);
            if sizes.is_empty() {
                sizes = vec![64, 128, 256, 512, 768, 1024, 1536, 2048, 3072, 4096];
            }
            compare(mt, &sizes);
        }
        _ => eprintln!("usage: bench peak | kernels [n] | tune <kernel> [n] | compare [st|mt] [sizes..]"),
    }
}

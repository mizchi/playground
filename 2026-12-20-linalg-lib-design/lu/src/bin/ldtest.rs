//! ldtest <threads> <m> <n> <k> <ld>...: one GEMM C = A B with leading dimension
//! ld (A, B and C inside larger buffers, as the blocks of an LU), by MKL and by
//! the Ozaki selection, to see the cost of power-of-two strides.
use ozaki::auto::{Auto, Policy};
use ozaki::cblas::Cblas;
use std::sync::Arc;
use std::time::Instant;

fn main() {
    let v: Vec<usize> = std::env::args().skip(1).map(|s| s.parse().unwrap()).collect();
    let (t, m, n, k) = (v[0], v[1], v[2], v[3]);
    let path = std::env::var("MKL").expect("MKL=path of libmkl_rt");
    let mkl = Arc::new(Cblas::load("mkl", &path).unwrap());
    let mut auto = Auto::new();
    auto.set_native(mkl.clone());
    auto.calibrate_native(t);
    let policy = Policy { threads: t, ..Default::default() };
    for &ld in &v[4..] {
        let mut s = 1u64;
        let mut rnd = |len: usize| -> Vec<f64> {
            (0..len)
                .map(|_| {
                    s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                    2.0 * ((s >> 11) as f64 / (1u64 << 53) as f64) - 1.0
                })
                .collect()
        };
        let a = rnd(ld * k);
        let b = rnd(ld * n);
        let mut c = vec![0.0; ld * n];
        mkl.set_threads(t);
        let mut best = (f64::INFINITY, f64::INFINITY);
        let mut last = String::new();
        for _ in 0..3 {
            let s0 = Instant::now();
            mkl.dgemm(m, n, k, &a, ld, &b, ld, &mut c, ld);
            best.0 = best.0.min(s0.elapsed().as_secs_f64());
            std::thread::sleep(std::time::Duration::from_millis(300));
            let s0 = Instant::now();
            let d = auto.dgemm(&Policy { cost_model: false, ..policy }, m, n, k, &a, ld, &b, ld, &mut c, ld);
            let el = s0.elapsed().as_secs_f64();
            // Keep the path and bound time of the fastest repetition.
            if el < best.1 {
                best.1 = el;
                last = format!("{:?}, bound {:.1} ms", d.path, d.t_bound * 1e3);
            }
            std::thread::sleep(std::time::Duration::from_millis(300));
        }
        let gf = |s: f64| 2.0 * (m * n * k) as f64 / s / 1e9;
        println!("{m}x{n}x{k} ld={ld}: MKL {:.1} ms ({:.0} GFLOPS), Ozaki {:.1} ms ({:.0} GFLOPS; {last})", best.0 * 1e3, gf(best.0), best.1 * 1e3, gf(best.1));
    }
}

//! Accurate reference dot products (Ogita-Rump-Oishi Dot2: as if computed in
//! twice the working precision, then rounded).

#[inline]
fn two_sum(a: f64, b: f64) -> (f64, f64) {
    let s = a + b;
    let bb = s - a;
    (s, (a - (s - bb)) + (b - bb))
}

/// Returns (accurate sum_p x_p y_p, sum_p |x_p y_p|).
pub fn dot2(len: usize, x: impl Fn(usize) -> f64, y: impl Fn(usize) -> f64) -> (f64, f64) {
    let (mut s, mut c, mut abs) = (0.0f64, 0.0f64, 0.0f64);
    for p in 0..len {
        let (a, b) = (x(p), y(p));
        let prod = a * b;
        let ep = a.mul_add(b, -prod);
        let (t, es) = two_sum(s, prod);
        s = t;
        c += ep + es;
        abs += prod.abs();
    }
    (s + c, abs)
}

/// Max over sampled entries of |C_ij - exact_ij| / (|A||B|)_ij, plus the max
/// plain relative error |C_ij - exact_ij| / |exact_ij|. A, B, C column-major.
pub fn sampled_error(m: usize, n: usize, k: usize, a: &[f64], b: &[f64], c: &[f64], samples: usize, seed: u64) -> (f64, f64) {
    let mut s = seed;
    let mut next = || {
        s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (s >> 33) as usize
    };
    let (mut cw, mut rel) = (0.0f64, 0.0f64);
    for _ in 0..samples {
        let (i, j) = (next() % m, next() % n);
        let (exact, abs) = dot2(k, |p| a[i + p * m], |p| b[p + j * k]);
        let d = (c[i + j * m] - exact).abs();
        // f64::max drops NaN, so a NaN (e.g. unwritten) entry would count as exact;
        // and a nonzero entry where the exact product is zero is an infinite error.
        if d.is_nan() {
            return (f64::INFINITY, f64::INFINITY);
        }
        cw = cw.max(if abs > 0.0 { d / abs } else if d > 0.0 { f64::INFINITY } else { 0.0 });
        rel = rel.max(if exact != 0.0 { d / exact.abs() } else if d > 0.0 { f64::INFINITY } else { 0.0 });
    }
    (cw, rel)
}

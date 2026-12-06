// Recursive local functions are lifted to generated top-level functions (their
// captured variables become parameters); differentiable callees may write their
// array arguments (reverse mode snapshots them around the call).

priv struct Qr {
  a : Double
  b : Double
}

#autodiff.reverse(d_rec_mix, Active, Duplicated, Active)
#autodiff.forward(t_rec_mix, Dual, Dual, Dual)
pub fn rec_mix(x : Double, xs : Array[Double]) -> Double {
  let k = 0.5
  // power by recursion, capturing `k`
  fn pw(b : Double, n : Int) -> Double {
    if n == 0 { 1.0 } else { k * b * pw(b, n - 1) }
  }
  // recursive sum over an array, capturing `xs` and `x`
  fn sum_from(i : Int) -> Double {
    if i >= xs.length() { 0.0 } else { @math.sin(xs[i] * x) + sum_from(i + 1) }
  }
  pw(x, 3) + sum_from(0) + pw(xs[1], 2)
}

#autodiff.reverse(d_rec_walk, Active, Active)
#autodiff.forward(t_rec_walk, Dual, Dual)
pub fn rec_walk(x : Double) -> Double {
  let q = { a: x, b: x * x }
  // inferred parameter types, struct capture, writes into a captured array
  let acc = [0.0]
  fn walk(n, y) {
    if n > 0 {
      acc[0] += y * q.b
      walk(n - 1, y * q.a)
    }
  }
  walk(3, 1.0)
  let ys = [1.0, 2.0, 3.0].map(fn(v) { v })
  fn fib(n : Int) -> Double { if n < 2 { x } else { fib(n - 1) * 0.5 + fib(n - 2) } }
  acc[0] + fib(5) + ys[0]
}

#autodiff.differentiable
fn smooth_in_place(a : Array[Double], w : Double) -> Unit {
  for i in 1..<(a.length() - 1) {
    a[i] = (1.0 - w) * a[i] + 0.5 * w * (a[i - 1] + a[i + 1]) * a[i]
  }
}

#autodiff.differentiable
fn scale_all(m : Array[Array[Double]], k : Double) -> Double {
  let mut s = 0.0
  for r in m {
    for j in 0..<r.length() {
      r[j] = r[j] * k
      s += r[j]
    }
  }
  s
}

#autodiff.reverse(d_inplace, Duplicated, Active, Active)
#autodiff.forward(t_inplace, Dual, Dual, Dual)
pub fn inplace(xs : Array[Double], w : Double) -> Double {
  let a = xs.copy()
  let mut s = 0.0
  for it in 0..<3 {
    smooth_in_place(a, w)
    s += a[1] * a[2] + it.to_double() * a[0]
  }
  smooth_in_place(xs, w * 0.5)
  let m = [a, xs]
  s + scale_all(m, w) + m[0][1] * xs[2]
}

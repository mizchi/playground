///|
/// Extended Rosenbrock: one loop, O(n) work.
#autodiff.reverse(d_rosen, Duplicated, Active)
#autodiff.forward(t_rosen, Dual, Dual)
fn rosen(xs : Array[Double]) -> Double {
  let mut s = 0.0
  for i in 0..<(xs.length() - 1) {
    let a = 1.0 - xs[i]
    let b = xs[i + 1] - xs[i] * xs[i]
    s = s + a * a + 100.0 * b * b
  }
  s
}

///|
/// Dense layer + loss: L(W) = sum_i tanh((W x)_i)^2, W is m*n row-major.
#autodiff.reverse(d_layer, Duplicated, Const, Active)
fn layer(w : Array[Double], x : Array[Double]) -> Double {
  let n = x.length()
  let m = w.length() / n
  let mut loss = 0.0
  for i in 0..<m {
    let mut z = 0.0
    for j in 0..<n {
      z = z + w[i * n + j] * x[j]
    }
    let t = @math.tanh(z)
    loss = loss + t * t
  }
  loss
}

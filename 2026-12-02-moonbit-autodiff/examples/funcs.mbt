// Functions annotated with `#autodiff.*`. The derivatives are generated into
// `funcs.g.mbt` by the pre-build rule in `moon.pkg`.

///|
/// Scalar function: forward (JVP w.r.t. x) and reverse (full gradient).
#autodiff.forward(d_f_dx, Dual, Const, Dual)
#autodiff.reverse(d_f, Active, Active, Active)
pub fn f(x : Double, y : Double) -> Double {
  let z = x * x + @math.sin(y)
  z * @math.exp(x) / y
}

///|
/// Rosenbrock function over an array; gradient via a Duplicated shadow array.
#autodiff.reverse(d_rosenbrock, Duplicated, Active)
#autodiff.forward(jvp_rosenbrock, Dual, Dual)
pub fn rosenbrock(xs : Array[Double]) -> Double {
  let mut s = 0.0
  for i in 0..<(xs.length() - 1) {
    let a = 1.0 - xs[i]
    let b = xs[i + 1] - xs[i] * xs[i]
    s = s + a * a + 100.0 * b * b
  }
  s
}

///|
/// Differentiating *through* an iterative algorithm: Newton's method for sqrt.
/// d/da my_sqrt(a) should equal 0.5 / sqrt(a).
#autodiff.reverse(d_my_sqrt, Active, ActiveOnly)
#autodiff.forward(t_my_sqrt, Dual, DualOnly)
pub fn my_sqrt(a : Double) -> Double {
  let mut x = a
  let mut k = 0
  while k < 30 {
    x = 0.5 * (x + a / x)
    k = k + 1
  }
  x
}

///|
/// Control flow: piecewise function with an if-expression.
#autodiff.reverse(d_piecewise, Active, Active)
#autodiff.forward(t_piecewise, Dual, Dual)
pub fn piecewise(x : Double) -> Double {
  let y = if x > 1.0 { @math.ln(x) + 1.0 } else { x * x * 0.5 + 0.5 }
  y * @math.tanh(x)
}

///|
/// Differentiable helper called from other differentiable functions.
#autodiff.differentiable
fn sigmoid(x : Double) -> Double {
  1.0 / (1.0 + @math.exp(-x))
}

///|
/// Logistic-regression loss over a dataset; calls `sigmoid`.
/// Gradient w.r.t. the weight vector `w` and the bias `b`; the data is Const.
#autodiff.reverse(d_logreg_loss, Duplicated, Active, Const, Const, Active)
#autodiff.forward(t_logreg_loss_db, Const, Dual, Const, Const, DualOnly)
pub fn logreg_loss(
  w : Array[Double],
  b : Double,
  xs : Array[Double],
  ys : Array[Double],
) -> Double {
  let d = w.length()
  let n = ys.length()
  let mut loss = 0.0
  for i in 0..<n {
    let mut z = b
    for j in 0..<d {
      z = z + w[j] * xs[i * d + j]
    }
    let p = sigmoid(z)
    loss = loss - (ys[i] * @math.ln(p) + (1.0 - ys[i]) * @math.ln(1.0 - p))
  }
  loss / n.to_double()
}

///|
/// In-place update with an output array (Unit return): ys[i] = a * xs[i]^2 + ys[i].
/// Reverse mode seeds come from the shadow of `ys`, exactly like Enzyme's
/// Duplicated arguments.
#autodiff.reverse(d_axpy_sq, Active, Duplicated, Duplicated)
#autodiff.forward(t_axpy_sq, Dual, Dual, Dual)
pub fn axpy_sq(a : Double, xs : Array[Double], ys : Array[Double]) -> Unit {
  for i in 0..<xs.length() {
    ys[i] += a * xs[i] * xs[i]
  }
}

///|
/// Local scratch array + C-style loop + many intrinsics.
#autodiff.reverse(d_smooth, Duplicated, Active)
pub fn smooth(xs : Array[Double]) -> Double {
  let n = xs.length()
  let tmp = Array::make(n, 0.0)
  for i = 0; i < n; i = i + 1 {
    tmp[i] = @math.sinh(xs[i]) +
      @math.atan(xs[i]) +
      xs[i].abs() +
      @math.pow(xs[i] * xs[i] + 1.0, 1.5) +
      @math.hypot(xs[i], 2.0)
  }
  let mut acc = 0.0
  for i in 1..<n {
    acc = acc + tmp[i] * tmp[i - 1] + @math.atan2(tmp[i], 3.0 + xs[0] * xs[0])
  }
  @math.ln_1p(acc * acc).sqrt()
}

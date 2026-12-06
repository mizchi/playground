// Second-order derivatives: a function that calls a generated derivative can
// itself be annotated, so derivatives compose (like Enzyme / std::autodiff).
// The generated code is in `nested.g.mbt`.

///|
/// g(x, y) = x²y + sin(xy); `grad_g` returns (g, ∂g/∂x, ∂g/∂y).
#autodiff.reverse(grad_g, Active, Active, Active)
pub fn g(x : Double, y : Double) -> Double {
  x * x * y + @math.sin(x * y)
}

///|
/// ∇g as a function. Forward mode over it gives Hessian-vector products:
/// `hvp_g(x, vx, y, vy)` returns (∇g, H·v)  (forward-over-reverse).
/// Reverse mode over the first component gives a row of the Hessian
/// (reverse-over-reverse; possible here because `grad_g` needs no tape).
#autodiff.forward(hvp_g, Dual, Dual, Dual)
pub fn grad_g_xy(x : Double, y : Double) -> (Double, Double) {
  let (_, gx, gy) = grad_g(x, y, 1.0)
  (gx, gy)
}

///|
#autodiff.reverse(hess_row_x, Active, Active, ActiveOnly)
pub fn grad_g_x(x : Double, y : Double) -> Double {
  let (_, gx, _) = grad_g(x, y, 1.0)
  gx
}

///|
/// k(x) = eˣ sin x, k'(x) via forward mode, k''(x) = 2eˣ cos x via
/// forward-over-forward.
#autodiff.forward(dk, Dual, DualOnly)
pub fn k(x : Double) -> Double {
  @math.exp(x) * @math.sin(x)
}

///|
#autodiff.forward(d2k, Dual, DualOnly)
pub fn k_prime(x : Double) -> Double {
  dk(x, 1.0)
}

///|
/// Rosenbrock over an array, with both a gradient and a JVP.
#autodiff.reverse(grad_rosen, Duplicated, ActiveOnly)
#autodiff.forward(jvp_rosen, Dual, DualOnly)
pub fn rosen(xs : Array[Double]) -> Double {
  let mut s = 0.0
  for i in 0..<(xs.length() - 1) {
    let a = 1.0 - xs[i]
    let b = xs[i + 1] - xs[i] * xs[i]
    s = s + a * a + 100.0 * b * b
  }
  s
}

///|
/// Accumulates ∇rosen(xs) into `g`. Forward mode over it pushes a direction
/// through the whole reverse sweep (including its tape):
/// `hvp_rosen(xs, v, g, hv)` adds ∇rosen into g and H·v into hv.
#autodiff.forward(hvp_rosen, Dual, Dual)
pub fn grad_rosen_into(xs : Array[Double], g : Array[Double]) -> Unit {
  grad_rosen(xs, g, 1.0)
}

///|
/// Directional derivative ∇rosen(xs)·v. Its gradient w.r.t. xs is H·v
/// (reverse-over-forward).
#autodiff.reverse(hvp_rosen_rev, Duplicated, Const, ActiveOnly)
pub fn rosen_dir(xs : Array[Double], v : Array[Double]) -> Double {
  jvp_rosen(xs, v)
}

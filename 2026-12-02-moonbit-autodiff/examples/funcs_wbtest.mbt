///|
let h : Double = 1.0e-6

///|
fn close(
  name : String,
  got : Double,
  want : Double,
  tol~ : Double = 1.0e-5,
) -> Unit raise {
  let scale = if want.abs() > 1.0 { want.abs() } else { 1.0 }
  if (got - want).abs() > tol * scale {
    fail("\{name}: got \{got}, want \{want}")
  }
}

///|
/// Central finite difference of `f` w.r.t. xs[i].
fn fd_array(
  f : (Array[Double]) -> Double,
  xs : Array[Double],
  i : Int32,
) -> Double {
  let p = xs.copy()
  let m = xs.copy()
  p[i] += h
  m[i] -= h
  (f(p) - f(m)) / (2.0 * h)
}

///|
test "f: forward and reverse agree with finite differences" {
  let x = 0.7
  let y = 1.3
  let dfdx = (f(x + h, y) - f(x - h, y)) / (2.0 * h)
  let dfdy = (f(x, y + h) - f(x, y - h)) / (2.0 * h)
  let (v, gx, gy) = d_f(x, y, 1.0)
  close("value", v, f(x, y))
  close("df/dx (rev)", gx, dfdx)
  close("df/dy (rev)", gy, dfdy)
  let (v2, t) = d_f_dx(x, 1.0, y)
  close("value (fwd)", v2, f(x, y))
  close("df/dx (fwd)", t, dfdx)
  // seed scales the gradient linearly
  let (_, gx3, _) = d_f(x, y, 2.5)
  close("seeded", gx3, 2.5 * dfdx)
}

///|
test "rosenbrock: gradient via Duplicated shadow" {
  let xs = [-1.2, 1.0, 0.5, 2.0, -0.3]
  let shadow = Array::make(xs.length(), 0.0)
  let v = d_rosenbrock(xs, shadow, 1.0)
  close("value", v, rosenbrock(xs))
  for i in 0..<xs.length() {
    close("dR/dx\{i}", shadow[i], fd_array(rosenbrock, xs, i))
  }
  // the minimum (1, 1, ..., 1) has zero gradient
  let ones = Array::make(4, 1.0)
  let g = Array::make(4, 0.0)
  ignore(d_rosenbrock(ones, g, 1.0))
  for gi in g {
    close("grad at minimum", gi, 0.0)
  }
  // forward mode: directional derivative == <grad, dir>
  let dir = [0.3, -1.0, 2.0, 0.1, 0.5]
  let (_, jvp) = jvp_rosenbrock(xs, dir)
  let mut dot = 0.0
  for i in 0..<xs.length() {
    dot += shadow[i] * dir[i]
  }
  close("jvp", jvp, dot)
}

///|
test "my_sqrt: differentiate through Newton iterations" {
  for a in [0.25, 2.0, 9.0, 100.0] {
    close("value", my_sqrt(a), a.sqrt())
    close("rev", d_my_sqrt(a, 1.0), 0.5 / a.sqrt())
    close("fwd", t_my_sqrt(a, 1.0), 0.5 / a.sqrt())
  }
}

///|
test "piecewise: both branches" {
  for x in [-0.8, 0.4, 1.5, 3.0] {
    let want = (piecewise(x + h) - piecewise(x - h)) / (2.0 * h)
    let (v, g) = d_piecewise(x, 1.0)
    close("value", v, piecewise(x))
    close("rev at \{x}", g, want)
    let (_, t) = t_piecewise(x, 1.0)
    close("fwd at \{x}", t, want)
  }
}

///|
test "logreg_loss: gradient through a differentiable callee, and training" {
  let xs = [0.5, 1.0, -1.5, 0.3, 2.0, -0.7, -0.4, -1.2, 1.1, 0.9]
  let ys = [1.0, 0.0, 1.0, 0.0, 1.0]
  let w = [0.1, -0.2]
  let b = 0.05
  let gw = [0.0, 0.0]
  let (v, gb) = d_logreg_loss(w, gw, b, xs, ys, 1.0)
  close("value", v, logreg_loss(w, b, xs, ys))
  for j in 0..<2 {
    close(
      "dL/dw\{j}",
      gw[j],
      fd_array(fn(ws) { logreg_loss(ws, b, xs, ys) }, w, j),
    )
  }
  close(
    "dL/db",
    gb,
    (logreg_loss(w, b + h, xs, ys) - logreg_loss(w, b - h, xs, ys)) / (2.0 * h),
  )
  close("dL/db (fwd)", t_logreg_loss_db(w, b, 1.0, xs, ys), gb)
  // a few steps of gradient descent should reduce the loss
  let w = [0.0, 0.0]
  let mut b = 0.0
  let initial = logreg_loss(w, b, xs, ys)
  for _ in 0..<200 {
    let gw = [0.0, 0.0]
    let (_, gb) = d_logreg_loss(w, gw, b, xs, ys, 1.0)
    for j in 0..<2 {
      w[j] -= 0.5 * gw[j]
    }
    b -= 0.5 * gb
  }
  assert_true(logreg_loss(w, b, xs, ys) < initial * 0.8)
}

///|
test "axpy_sq: in-place output array (Unit return)" {
  let a = 1.7
  let xs = [0.5, -2.0, 3.0]
  let ys = [1.0, 1.0, 1.0]
  // reverse: seed the output shadow with dL/dys = [1, 2, 3]
  // L = sum_i c_i * (a * x_i^2 + y_i)  =>  dL/da = sum c_i x_i^2,
  // dL/dx_i = 2 a c_i x_i, dL/dy_i(before) = c_i
  let xs_b = [0.0, 0.0, 0.0]
  let ys_b = [1.0, 2.0, 3.0]
  let ys_run = ys.copy()
  let ga = d_axpy_sq(a, xs, xs_b, ys_run, ys_b)
  let mut want_ga = 0.0
  for i in 0..<3 {
    want_ga += ys_b_seed(i) * xs[i] * xs[i]
    close("ys after", ys_run[i], ys[i] + a * xs[i] * xs[i])
    close("dL/dx\{i}", xs_b[i], 2.0 * a * ys_b_seed(i) * xs[i])
    close("dL/dy\{i}", ys_b[i], ys_b_seed(i))
  }
  close("dL/da", ga, want_ga)
  // forward: tangent of a only
  let ys2 = ys.copy()
  let ys2_d = [0.0, 0.0, 0.0]
  t_axpy_sq(a, 1.0, xs, [0.0, 0.0, 0.0], ys2, ys2_d)
  for i in 0..<3 {
    close("fwd dy\{i}/da", ys2_d[i], xs[i] * xs[i])
  }
}

///|
fn ys_b_seed(i : Int32) -> Double {
  (i + 1).to_double()
}

///|
test "smooth: scratch arrays, C-style loops, many intrinsics" {
  let xs = [0.3, -0.9, 1.4, 0.2, -0.5]
  let g = Array::make(xs.length(), 0.0)
  let v = d_smooth(xs, g, 1.0)
  close("value", v, smooth(xs))
  for i in 0..<xs.length() {
    close("dS/dx\{i}", g[i], fd_array(smooth, xs, i), tol=1.0e-4)
  }
}

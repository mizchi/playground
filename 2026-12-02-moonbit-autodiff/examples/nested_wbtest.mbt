///|
fn near(name : String, got : Double, want : Double) -> Unit raise {
  let scale = if want.abs() > 1.0 { want.abs() } else { 1.0 }
  if (got - want).abs() > 1.0e-6 * scale {
    fail("\{name}: got \{got}, want \{want}")
  }
}

///|
test "forward-over-reverse: Hessian-vector product of a scalar function" {
  let (x, y) = (0.8, -1.3)
  let s = @math.sin(x * y)
  let c = @math.cos(x * y)
  let hxx = 2.0 * y - y * y * s
  let hxy = 2.0 * x + c - x * y * s
  let hyy = -x * x * s
  let (vx, vy) = (0.3, 2.0)
  let (gx, gy, hvx, hvy) = hvp_g(x, vx, y, vy)
  near("gx", gx, 2.0 * x * y + y * c)
  near("gy", gy, x * x + x * c)
  near("(Hv)x", hvx, hxx * vx + hxy * vy)
  near("(Hv)y", hvy, hxy * vx + hyy * vy)
}

///|
test "reverse-over-reverse: a row of the Hessian" {
  let (x, y) = (0.8, -1.3)
  let s = @math.sin(x * y)
  let (hxx, hxy) = hess_row_x(x, y, 1.0)
  near("Hxx", hxx, 2.0 * y - y * y * s)
  near("Hxy", hxy, 2.0 * x + @math.cos(x * y) - x * y * s)
}

///|
test "forward-over-forward: second derivative" {
  for x in [-1.0, 0.0, 0.5, 2.0] {
    near("k'", dk(x, 1.0), @math.exp(x) * (@math.sin(x) + @math.cos(x)))
    near("k''", d2k(x, 1.0), 2.0 * @math.exp(x) * @math.cos(x))
  }
}

///|
/// H·v of rosen by central differences of the (reverse-mode) gradient.
fn rosen_hv_fd(xs : Array[Double], v : Array[Double]) -> Array[Double] {
  let eps = 1.0e-5
  let p = xs.mapi(fn(i, x) { x + eps * v[i] })
  let m = xs.mapi(fn(i, x) { x - eps * v[i] })
  let gp = Array::make(xs.length(), 0.0)
  let gm = Array::make(xs.length(), 0.0)
  grad_rosen(p, gp, 1.0)
  grad_rosen(m, gm, 1.0)
  gp.mapi(fn(i, a) { (a - gm[i]) / (2.0 * eps) })
}

///|
test "array Hessian-vector products: forward-over-reverse and reverse-over-forward" {
  let xs = [0.5, -1.2, 0.9, 1.4, -0.3]
  let v = [1.0, 0.5, -2.0, 0.25, 3.0]
  let want = rosen_hv_fd(xs, v)
  // forward-over-reverse: tangent of the gradient
  let g = Array::make(xs.length(), 0.0)
  let hv = Array::make(xs.length(), 0.0)
  hvp_rosen(xs, v, g, hv)
  // reverse-over-forward: gradient of the directional derivative
  let hv2 = Array::make(xs.length(), 0.0)
  hvp_rosen_rev(xs, hv2, v, 1.0)
  let g_ref = Array::make(xs.length(), 0.0)
  grad_rosen(xs, g_ref, 1.0)
  for i in 0..<xs.length() {
    near("grad[\{i}]", g[i], g_ref[i])
    near("fwd-over-rev Hv[\{i}]", hv[i], want[i])
    near("rev-over-fwd Hv[\{i}]", hv2[i], want[i])
  }
}

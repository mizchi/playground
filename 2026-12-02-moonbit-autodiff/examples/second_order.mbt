// Second derivatives through derivatives with struct interfaces: the
// generated `d_spring_e` takes and returns `Spring`s, and is itself
// differentiated (forward over reverse) to get a Hessian-vector product.

///|
pub(all) struct Spring {
  sx : Double
  sy : Double
}

///|
/// Energy of a nonlinear spring at position `(sx, sy)`.
#autodiff.reverse(d_spring_e, Active, Active)
pub fn spring_e(s : Spring) -> Double {
  let r2 = s.sx * s.sx + s.sy * s.sy
  0.5 * r2 * r2 + @math.sin(s.sx) * s.sy
}

///|
/// The gradient as a `Spring`, then projected on a direction.
#autodiff.forward(t_spring_gdir, Dual, Dual, Const, Const, Dual)
pub fn spring_gdir(x : Double, y : Double, dx : Double, dy : Double) -> Double {
  let (_, g) = d_spring_e({ sx: x, sy: y }, 1.0)
  g.sx * dx + g.sy * dy
}

///|
/// Hessian-vector product `H(x, y) · (vx, vy)` (row `(dx, dy)`):
/// forward mode over the reverse-mode gradient.
pub fn spring_hvp(
  x : Double,
  y : Double,
  vx : Double,
  vy : Double,
  dx : Double,
  dy : Double,
) -> Double {
  t_spring_gdir(x, vx, y, vy, dx, dy).1
}

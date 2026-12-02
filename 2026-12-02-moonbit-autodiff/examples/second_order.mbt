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

///|
pub(all) struct Bead {
  mut bx : Double
  mut bk : Double
}

///|
/// Energy of a chain of beads (an array of structs).
#autodiff.reverse(d_beads_e, Duplicated, Active)
pub fn beads_e(bs : Array[Bead]) -> Double {
  let mut s = 0.0
  for i in 0..<bs.length() {
    s = s + bs[i].bk * bs[i].bx * bs[i].bx * bs[i].bx
  }
  s
}

///|
/// d/dx of the gradient of `beads_e` at beads placed at `x` and `2x`.
#autodiff.forward(t_beads_g, Dual, Dual)
pub fn beads_g(x : Double) -> Double {
  let bs = [{ bx: x, bk: 1.5 }, { bx: 2.0 * x, bk: 0.5 }]
  let sh = [{ bx: 0.0, bk: 0.0 }, { bx: 0.0, bk: 0.0 }]
  let _ = d_beads_e(bs, sh, 1.0)
  sh[0].bx + sh[1].bx + sh[1].bk
}

///|
fn spring_grad_fd(x : Double, y : Double) -> (Double, Double) {
  let h = 1.0e-6
  let ex = (spring_e({ sx: x + h, sy: y }) - spring_e({ sx: x - h, sy: y })) /
    (2.0 * h)
  let ey = (spring_e({ sx: x, sy: y + h }) - spring_e({ sx: x, sy: y - h })) /
    (2.0 * h)
  (ex, ey)
}

///|
test "spring: Hessian-vector product through a struct gradient" {
  let (x, y) = (0.6, -0.8)
  let h = 1.0e-4
  for v in [(1.0, 0.0), (0.0, 1.0), (0.3, -0.7)] {
    let (vx, vy) = v
    // H·v by central differences of the gradient
    let (gpx, gpy) = spring_grad_fd(x + h * vx, y + h * vy)
    let (gmx, gmy) = spring_grad_fd(x - h * vx, y - h * vy)
    let hx = (gpx - gmx) / (2.0 * h)
    let hy = (gpy - gmy) / (2.0 * h)
    let ax = spring_hvp(x, y, vx, vy, 1.0, 0.0)
    let ay = spring_hvp(x, y, vx, vy, 0.0, 1.0)
    if (ax - hx).abs() > 1.0e-3 || (ay - hy).abs() > 1.0e-3 {
      fail("H·v: (\{ax}, \{ay}) vs (\{hx}, \{hy})")
    }
  }
}

///|
test "beads: forward over a reverse gradient of an array of structs" {
  let h = 1.0e-5
  for x in [0.4, -0.9] {
    let fd = (beads_g(x + h) - beads_g(x - h)) / (2.0 * h)
    let (v, t) = t_beads_g(x, 1.0)
    if (v - beads_g(x)).abs() > 1.0e-9 || (t - fd).abs() > 1.0e-4 * (1.0 + fd.abs()) {
      fail("beads \{x}: \{t} vs \{fd}")
    }
  }
}

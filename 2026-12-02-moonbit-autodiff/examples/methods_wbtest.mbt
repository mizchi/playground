test {
  let v = { vx: 1.5, vy: -0.7 }
  let vb = { vx: 0.0, vy: 0.0 }
  let r = v.d_norm2(vb, 1.0)
  let f = fn(x : Double, y : Double) { { vx: x, vy: y }.norm2() }
  let h = 1.0e-6
  let gx = (f(1.5 + h, -0.7) - f(1.5 - h, -0.7)) / (2.0 * h)
  let gy = (f(1.5, -0.7 + h) - f(1.5, -0.7 - h)) / (2.0 * h)
  inspect((r - v.norm2()).abs() < 1.0e-9, content="true")
  inspect((vb.vx - gx).abs() < 1.0e-5 && (vb.vy - gy).abs() < 1.0e-5, content="true")
  let (_, t) = v.t_norm2( { vx: 1.0, vy: 0.0 })
  inspect((t - gx).abs() < 1.0e-5, content="true")
}

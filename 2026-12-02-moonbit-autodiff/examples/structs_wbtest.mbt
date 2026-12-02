///|
fn body(px : Double, py : Double, vx : Double, vy : Double, m : Double) -> Body {
  { pos: { x: px, y: py }, vel: { x: vx, y: vy }, mass: m }
}

///|
fn body_vec(b : Body) -> Array[Double] {
  [b.pos.x, b.pos.y, b.vel.x, b.vel.y, b.mass]
}

///|
fn body_of(a : Array[Double]) -> Body {
  body(a[0], a[1], a[2], a[3], a[4])
}

///|
test "simulate: struct locals, struct results of calls, nested fields" {
  let b0 = [0.6, -0.3, 0.2, 0.9, 1.7]
  let dt = 0.15
  let bb = body(0.0, 0.0, 0.0, 0.0, 0.0)
  let (v, gdt) = d_simulate(body_of(b0), bb, dt, 1.0)
  approx("value", v, simulate(body_of(b0), dt))
  approx("d/ddt", gdt, fd1(fn(t) { simulate(body_of(b0), t) }, dt))
  let want = fd_grad(fn(a) { simulate(body_of(a), dt) }, b0)
  let got = body_vec(bb)
  for i in 0..<5 {
    approx("d/db[\{i}]", got[i], want[i])
  }
  // forward: direction (b0 -> e_4 (mass), dt -> 1)
  let (_, t) = t_simulate(body_of(b0), body(0.0, 0.0, 0.0, 0.0, 1.0), dt, 1.0)
  approx("jvp", t, want[4] + gdt)
}

///|
test "polar: struct result" {
  let (r, th) = (1.4, 0.7)
  let (p, dp) = t_polar(r, 1.0, th, 0.0)
  approx("x", p.x, r * @math.cos(th))
  approx("dx/dr", dp.x, @math.cos(th))
  approx("dy/dr", dp.y, @math.sin(th))
  // reverse: seed (sx, sy) gives (sx cos - ..., ...)
  let (p2, gr, gth) = d_polar(r, th, { x: 0.3, y: -0.8 })
  approx("value", p2.y, r * @math.sin(th))
  approx("grad r", gr, 0.3 * @math.cos(th) - 0.8 * @math.sin(th))
  approx("grad th", gth, -0.3 * r * @math.sin(th) - 0.8 * r * @math.cos(th))
}

///|
test "step: writes to a struct parameter" {
  let b0 = [0.6, -0.3, 0.2, 0.9, 1.7]
  let dt = 0.25
  let c = [0.5, -1.0, 2.0, 0.3, 0.7] // seed on the outputs
  let f = fn(a : Array[Double], t : Double) {
    let b = body_of(a)
    step(b, t)
    let o = body_vec(b)
    let mut s = 0.0
    for i in 0..<5 {
      s += c[i] * o[i]
    }
    s
  }
  // primal side effect
  let b = body_of(b0)
  let bb = body_of(c)
  let gdt = d_step(b, bb, dt)
  let b1 = body_of(b0)
  step(b1, dt)
  assert_eq(body_vec(b), body_vec(b1))
  // the shadow now holds the gradient of <c, outputs> w.r.t. the inputs
  let want = fd_grad(fn(a) { f(a, dt) }, b0)
  let got = body_vec(bb)
  for i in 0..<5 {
    approx("grad[\{i}]", got[i], want[i])
  }
  approx("d/ddt", gdt, fd1(fn(t) { f(b0, t) }, dt))
  // forward: tangent of pos.x and dt
  let b2 = body_of(b0)
  let bd = body(1.0, 0.0, 0.0, 0.0, 0.0)
  t_step(b2, bd, dt, 1.0)
  assert_eq(body_vec(b2), body_vec(b1))
  let fo = fn(k : Int, a : Array[Double], t : Double) {
    let b = body_of(a)
    step(b, t)
    body_vec(b)[k]
  }
  let tv = body_vec(bd)
  for k in 0..<5 {
    let want = fd_array(fn(a) { fo(k, a, dt) }, b0, 0) +
      fd1(fn(t) { fo(k, b0, t) }, dt)
    approx("jvp[\{k}]", tv[k], want)
  }
}

///|
test "mixed: callee writes a local struct, struct-valued if, spread literal" {
  for a in [0.8, -0.6] {
    let (v, g) = d_mixed(a, 1.0)
    approx("value", v, mixed(a))
    approx("rev", g, fd1(mixed, a))
    let (_, t) = t_mixed(a, 1.0)
    approx("fwd", t, fd1(mixed, a))
  }
}

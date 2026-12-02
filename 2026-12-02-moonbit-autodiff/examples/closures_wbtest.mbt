///|
test "poly: lambdas, captures, map / fold / eachi" {
  let x = 0.7
  let cs = [0.5, -1.2, 2.0]
  let cs_b = Array::make(3, 0.0)
  let (v, gx) = d_poly(x, cs, cs_b, 1.0)
  approx("value", v, poly(x, cs))
  approx("d/dx", gx, fd1(fn(t) { poly(t, cs) }, x))
  let want = fd_grad(fn(a) { poly(x, a) }, cs)
  for i in 0..<3 {
    approx("d/dcs[\{i}]", cs_b[i], want[i])
  }
  let (_, t) = t_poly(x, 1.0, cs, [0.0, 0.0, 1.0])
  approx("jvp", t, gx + want[2])
}

///|
test "softmax_dot: fold / map / makei" {
  let xs = [0.3, 1.5, -0.4, 0.9]
  let ws = [1.0, -2.0, 0.5, 3.0]
  let xs_b = Array::make(4, 0.0)
  let ws_b = Array::make(4, 0.0)
  let (v, _) = (d_softmax_dot(xs, xs_b, ws, ws_b, 1.0), ())
  ignore(v)
  let want = fd_grad(fn(a) { softmax_dot(a, ws) }, xs)
  for i in 0..<4 {
    approx("d/dxs[\{i}]", xs_b[i], want[i])
  }
  let want_w = fd_grad(fn(a) { softmax_dot(xs, a) }, ws)
  for i in 0..<4 {
    approx("d/dws[\{i}]", ws_b[i], want_w[i])
  }
  let (_, t) = t_softmax_dot(xs, [0.0, 1.0, 0.0, 0.0], ws)
  approx("jvp", t, want[1])
}

///|
test "soft_clip: local fn with early return, closure taking a closure" {
  for x in [0.3, 0.8, 2.5, -3.0] {
    let (v, g) = d_soft_clip(x, 1.0)
    approx("value", v, soft_clip(x))
    approx("rev", g, fd1(soft_clip, x))
    let (_, t) = t_soft_clip(x, 1.0)
    approx("fwd", t, fd1(soft_clip, x))
  }
}

///|
fn near_h(a : Double, b : Double, what : String) -> Unit raise {
  if (a - b).abs() > 1.0e-4 * (1.0 + b.abs()) {
    fail("\{what}: \{a} vs \{b}")
  }
}

///|
test "hof_net: every activation, both modes" {
  let h = 1.0e-6
  for kind in 0..<3 {
    let x = 0.4
    let w = [0.8, -0.3]
    let wb = [0.0, 0.0]
    let (v, xb) = d_hof_net(x, w, wb, kind, 1.0)
    near_h(v, hof_net(x, w, kind), "value")
    let fd = (hof_net(x + h, w, kind) - hof_net(x - h, w, kind)) / (2.0 * h)
    near_h(xb, fd, "x \{kind}")
    let (_, t) = t_hof_net(x, 1.0, w, [0.0, 0.0], kind)
    near_h(t, fd, "fwd x \{kind}")
    for i in 0..<2 {
      let p = w.copy()
      p[i] += h
      let m = w.copy()
      m[i] -= h
      let fdw = (hof_net(x, p, kind) - hof_net(x, m, kind)) / (2.0 * h)
      near_h(wb[i], fdw, "w\{i} \{kind}")
    }
  }
}

///|
test "hof_basis: array of functions" {
  let h = 1.0e-6
  let x = 0.9
  let c = [0.5, -1.0, 2.0, 0.25]
  let cb = [0.0, 0.0, 0.0, 0.0]
  let (_, xb) = d_hof_basis(x, c, cb, 1.0)
  near_h(xb, (hof_basis(x + h, c) - hof_basis(x - h, c)) / (2.0 * h), "x")
  // the gradient with respect to the coefficients is the basis itself
  near_h(cb[0], 1.0, "c0")
  near_h(cb[1], x, "c1")
  near_h(cb[2], @math.sin(x), "c2")
  near_h(cb[3], hof_softplus(x), "c3")
  let (_, t) = t_hof_basis(x, 0.0, c, [0.0, 0.0, 1.0, 0.0])
  near_h(t, @math.sin(x), "fwd c2")
}

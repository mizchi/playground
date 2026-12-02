fn near_r(a : Double, b : Double, what : String) -> Unit raise {
  if (a - b).abs() > 1.0e-4 * (1.0 + b.abs()) { fail("\{what}: \{a} vs \{b}") }
}

test "rec_mix" {
  let x = 0.7
  let xs = [0.3, -1.2, 0.8]
  let xb = [0.0, 0.0, 0.0]
  let (v, gx) = d_rec_mix(x, xs, xb, 1.0)
  near_r(v, rec_mix(x, xs), "value")
  let h = 1.0e-6
  let fd = (rec_mix(x + h, xs) - rec_mix(x - h, xs)) / (2.0 * h)
  near_r(gx, fd, "x")
  let (_, t) = t_rec_mix(x, 1.0, xs, [0.0, 0.0, 0.0])
  near_r(t, fd, "fwd x")
  for i in 0..<3 {
    let p = xs.copy(); p[i] += h
    let m = xs.copy(); m[i] -= h
    near_r(xb[i], (rec_mix(x, p) - rec_mix(x, m)) / (2.0 * h), "xs \{i}")
  }
}

test "rec_walk" {
  let h = 1.0e-6
  let fd = (rec_walk(0.6 + h) - rec_walk(0.6 - h)) / (2.0 * h)
  let (v, gx) = d_rec_walk(0.6, 1.0)
  near_r(v, rec_walk(0.6), "value")
  near_r(gx, fd, "rev")
  let (_, t) = t_rec_walk(0.6, 1.0)
  near_r(t, fd, "fwd")
}


test "inplace" {
  let x0 = [0.3, -0.7, 1.1, 0.5]
  let xs = x0.copy()
  let xb = [0.0, 0.0, 0.0, 0.0]
  let (v, gw) = d_inplace(xs, xb, 0.4, 1.0)
  let x1 = x0.copy()
  near_r(v, inplace(x1, 0.4), "value")
  for i in 0..<4 { near_r(xs[i], x1[i], "final") }
  let e = 1.0e-6
  near_r(gw, (inplace(x0.copy(), 0.4 + e) - inplace(x0.copy(), 0.4 - e)) / (2.0 * e), "w")
  for i in 0..<4 {
    let p = x0.copy(); p[i] += e
    let m = x0.copy(); m[i] -= e
    let fd = (inplace(p, 0.4) - inplace(m, 0.4)) / (2.0 * e)
    near_r(xb[i], fd, "x \{i}")
    let d = [0.0, 0.0, 0.0, 0.0]; d[i] = 1.0
    let (_, t) = t_inplace(x0.copy(), d, 0.4, 0.0)
    near_r(t, fd, "fwd \{i}")
  }
}

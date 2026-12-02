fn near_m(a : Double, b : Double, what : String) -> Unit raise {
  if (a - b).abs() > 1.0e-4 * (1.0 + b.abs()) { fail("\{what}: \{a} vs \{b}") }
}

fn deep_m(m : Array[Array[Double]]) -> Array[Array[Double]] { m.map(fn(r) { r.copy() }) }

test "quad" {
  let m = [[1.0, 0.5, -0.3], [0.2, 2.0, 0.7], [-1.1, 0.4, 1.5]]
  let x = [0.3, -0.8, 1.2]
  let mb = m.map(fn(r) { r.map(fn(_) { 0.0 }) })
  let xb = [0.0, 0.0, 0.0]
  let v = d_quad(m, mb, x, xb, 1.0)
  near_m(v, quad(m, x), "value")
  let h = 1.0e-6
  for i in 0..<3 {
    for j in 0..<3 {
      let p = deep_m(m); p[i][j] += h
      let q = deep_m(m); q[i][j] -= h
      near_m(mb[i][j], (quad(p, x) - quad(q, x)) / (2.0 * h), "m \{i} \{j}")
      let md = m.map(fn(r) { r.map(fn(_) { 0.0 }) })
      md[i][j] = 1.0
      let (_, t) = t_quad(m, md, x, [0.0, 0.0, 0.0])
      near_m(t, (quad(p, x) - quad(q, x)) / (2.0 * h), "fwd m")
    }
    let p = x.copy(); p[i] += h
    let q = x.copy(); q[i] -= h
    near_m(xb[i], (quad(m, p) - quad(m, q)) / (2.0 * h), "x \{i}")
  }
}

test "build" {
  let x = [0.3, -0.8, 1.2]
  let xb = [0.0, 0.0, 0.0]
  let v = d_build(x, xb, 1.0)
  near_m(v, build(x), "value")
  let h = 1.0e-6
  for i in 0..<3 {
    let p = x.copy(); p[i] += h
    let q = x.copy(); q[i] -= h
    let fd = (build(p) - build(q)) / (2.0 * h)
    near_m(xb[i], fd, "x \{i}")
    let d = [0.0, 0.0, 0.0]; d[i] = 1.0
    let (_, t) = t_build(x, d)
    near_m(t, fd, "fwd \{i}")
  }
}

test "relax" {
  let g0 = [[1.0, 0.5], [0.2, 2.0], [-1.1, 0.4], [0.3, 0.9]]
  let k = 0.7
  let g = deep_m(g0)
  let gb = g0.map(fn(r) { r.map(fn(_) { 0.0 }) })
  let (v, kb) = d_relax(g, gb, k, 1.0)
  let g1 = deep_m(g0)
  near_m(v, relax(g1, k), "value")
  // the parameter ends up as relax leaves it
  for i in 0..<4 { for j in 0..<2 { near_m(g[i][j], g1[i][j], "final") } }
  let h = 1.0e-6
  near_m(kb, (relax(deep_m(g0), k + h) - relax(deep_m(g0), k - h)) / (2.0 * h), "k")
  for i in 0..<4 {
    for j in 0..<2 {
      let p = deep_m(g0); p[i][j] += h
      let q = deep_m(g0); q[i][j] -= h
      let fd = (relax(p, k) - relax(q, k)) / (2.0 * h)
      near_m(gb[i][j], fd, "g \{i} \{j}")
      let gd = g0.map(fn(r) { r.map(fn(_) { 0.0 }) })
      gd[i][j] = 1.0
      let (_, t) = t_relax(deep_m(g0), gd, k, 0.0)
      near_m(t, fd, "fwd g")
    }
  }
}

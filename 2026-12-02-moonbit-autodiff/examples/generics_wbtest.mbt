test {
  let xs = [0.3, -1.2, 2.0]
  let g = [0.0, 0.0, 0.0]
  let r = d_gen_f(xs, g, 1.0)
  inspect((r - gen_f(xs)).abs() < 1.0e-12, content="true")
  let h = 1.0e-6
  for i in 0..<3 {
    let p = xs.copy()
    p[i] += h
    let m = xs.copy()
    m[i] -= h
    let fd = (gen_f(p) - gen_f(m)) / (2.0 * h)
    inspect((g[i] - fd).abs() < 1.0e-5, content="true")
    let dx = [0.0, 0.0, 0.0]
    dx[i] = 1.0
    let (_, t) = t_gen_f(xs, dx)
    inspect((t - fd).abs() < 1.0e-5, content="true")
  }
  let (_, gs) = d_sq(1.7, 1.0)
  inspect((gs - 3.0 * 1.7 * 1.7).abs() < 1.0e-9, content="true")
  let (_, ts) = t_sq(1.7, 1.0)
  inspect((ts - 3.0 * 1.7 * 1.7).abs() < 1.0e-9, content="true")
  let (_, gv) = d_tn({ u: 1.5, w: -0.5 }, 1.0)
  inspect((gv.u - 6.0).abs() < 1.0e-9 && (gv.w + 6.0).abs() < 1.0e-9, content="true")
}

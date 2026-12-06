fn near_p(a : Double, b : Double, what : String) -> Unit raise {
  if (a - b).abs() > 1.0e-4 * (1.0 + b.abs()) { fail("\{what}: \{a} vs \{b}") }
}

fn ps0_p() -> Array[Particle] {
  [{ x: 0.3, y: -0.5, id: 1 }, { x: 1.1, y: 0.7, id: 2 }, { x: -0.4, y: 0.2, id: 3 }]
}

fn zeros_pp() -> Array[Particle] { ps0_p().map(fn(p) { { x: 0.0, y: 0.0, id: p.id } }) }

fn bump_p(ps : Array[Particle], i : Int, f : Int, h : Double) -> Array[Particle] {
  let q = ps.map(fn(p) { { ..p } })
  if f == 0 { q[i].x += h } else { q[i].y += h }
  q
}

test "pair_energy" {
  let ps = ps0_p()
  let pb = zeros_pp()
  let (v, kb) = d_pair_energy(ps, pb, 0.8, 1.0)
  near_p(v, pair_energy(ps0_p(), 0.8), "value")
  let h = 1.0e-6
  near_p(kb, (pair_energy(ps0_p(), 0.8 + h) - pair_energy(ps0_p(), 0.8 - h)) / (2.0 * h), "k")
  for i in 0..<3 {
    for f in 0..<2 {
      let fd = (pair_energy(bump_p(ps0_p(), i, f, h), 0.8) - pair_energy(bump_p(ps0_p(), i, f, -h), 0.8)) / (2.0 * h)
      near_p(if f == 0 { pb[i].x } else { pb[i].y }, fd, "rev \{i} \{f}")
      let pd = bump_p(zeros_pp(), i, f, 1.0)
      let (_, t) = t_pair_energy(ps0_p(), pd, 0.8, 0.0)
      near_p(t, fd, "fwd \{i} \{f}")
    }
  }
}

test "advance" {
  let ps = ps0_p()
  let pb = zeros_pp()
  let v = d_advance(ps, pb, 0.1, 1.0)
  let want = ps0_p()
  near_p(v, advance(want, 0.1), "value")
  for i in 0..<3 { near_p(ps[i].x, want[i].x, "final x"); near_p(ps[i].y, want[i].y, "final y") }
  inspect(ps[1].id, content="7")
  let h = 1.0e-6
  for i in 0..<3 {
    for f in 0..<2 {
      let fd = (advance(bump_p(ps0_p(), i, f, h), 0.1) - advance(bump_p(ps0_p(), i, f, -h), 0.1)) / (2.0 * h)
      near_p(if f == 0 { pb[i].x } else { pb[i].y }, fd, "rev \{i} \{f}")
      let pd = bump_p(zeros_pp(), i, f, 1.0)
      let (_, t) = t_advance(ps0_p(), pd, 0.1)
      near_p(t, fd, "fwd \{i} \{f}")
    }
  }
}

test "dense" {
  let l = { w: [0.3, -0.2, 0.5], b: 0.1 }
  let x = [1.0, 0.4, -0.6]
  let xb = [0.0, 0.0, 0.0]
  let (v, lb) = d_dense(l, x, xb, 1.0)
  near_p(v, dense(l, x), "value")
  let h = 1.0e-6
  near_p(lb.b, (dense({ ..l, b: 0.1 + h }, x) - dense({ ..l, b: 0.1 - h }, x)) / (2.0 * h), "b")
  for i in 0..<3 {
    let wp = l.w.copy(); wp[i] += h
    let wm = l.w.copy(); wm[i] -= h
    let fd = (dense({ ..l, w: wp }, x) - dense({ ..l, w: wm }, x)) / (2.0 * h)
    near_p(lb.w[i], fd, "w \{i}")
    let wd = [0.0, 0.0, 0.0]; wd[i] = 1.0
    let (_, t) = t_dense(l, { w: wd, b: 0.0 }, x, [0.0, 0.0, 0.0])
    near_p(t, fd, "fwd w")
    let xp = x.copy(); xp[i] += h
    let xm = x.copy(); xm[i] -= h
    near_p(xb[i], (dense(l, xp) - dense(l, xm)) / (2.0 * h), "x \{i}")
  }
}

test "wave" {
  let (_, g) = d_wave(ps0_p(), 1.0)
  let h = 1.0e-6
  for i in 0..<3 {
    near_p(g[i].x, (wave(bump_p(ps0_p(), i, 0, h)) - wave(bump_p(ps0_p(), i, 0, -h))) / (2.0 * h), "gx")
    near_p(g[i].y, (wave(bump_p(ps0_p(), i, 1, h)) - wave(bump_p(ps0_p(), i, 1, -h))) / (2.0 * h), "gy")
    inspect(g[i].id == ps0_p()[i].id, content="true")
  }
}

test "local" {
  let x = [0.3, -0.7, 1.1]
  let xb = [0.0, 0.0, 0.0]
  let v = d_soa_mixed(x, xb, 1.0)
  near_p(v, soa_mixed(x), "value")
  let h = 1.0e-6
  for i in 0..<3 {
    let xp = x.copy(); xp[i] += h
    let xm = x.copy(); xm[i] -= h
    let fd = (soa_mixed(xp) - soa_mixed(xm)) / (2.0 * h)
    near_p(xb[i], fd, "x \{i}")
    let d = [0.0, 0.0, 0.0]; d[i] = 1.0
    let (_, t) = t_soa_mixed(x, d)
    near_p(t, fd, "fwd \{i}")
  }
}

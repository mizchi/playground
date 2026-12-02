// Arrays of structs are split into one array per field (`ps[i].x` is `ps_x[i]`);
// the wrappers project `Array[Particle]` parameters into those arrays and copy
// written fields and gradients back. Struct fields may be arrays (`Dense.w`).

pub(all) struct Particle {
  mut x : Double
  mut y : Double
  id : Int
}

pub(all) struct Dense {
  w : Array[Double]
  b : Double
}

#autodiff.reverse(d_pair_energy, Duplicated, Active, Active)
#autodiff.forward(t_pair_energy, Dual, Dual, Dual)
pub fn pair_energy(ps : Array[Particle], k : Double) -> Double {
  let mut e = 0.0
  for i in 0..<ps.length() {
    for j in 0..<i {
      let dx = ps[i].x - ps[j].x
      let dy = ps[i].y - ps[j].y
      e += k / (dx * dx + dy * dy + 1.0)
    }
  }
  for p in ps {
    e += p.x * p.x * p.id.to_double()
  }
  e
}

#autodiff.reverse(d_advance, Duplicated, Const, Active)
#autodiff.forward(t_advance, Dual, Const, Dual)
pub fn advance(ps : Array[Particle], dt : Double) -> Double {
  for i in 0..<ps.length() {
    ps[i].x += dt * ps[i].y
    ps[i].y = ps[i].y * 0.9
  }
  let q = ps[0]
  ps[1] = { x: q.y, y: q.x * q.x, id: 7 }
  ps[0].x * 2.0 + ps[1].y
}

#autodiff.reverse(d_dense, Active, Duplicated, Active)
#autodiff.forward(t_dense, Dual, Dual, Dual)
pub fn dense(l : Dense, x : Array[Double]) -> Double {
  let mut s = l.b
  for i in 0..<x.length() {
    s += l.w[i] * x[i]
  }
  @math.tanh(s)
}

#autodiff.reverse(d_wave, Active, Active)
pub fn wave(ps : Array[Particle]) -> Double {
  let mut s = 0.0
  for p in ps {
    s += @math.sin(p.x) * p.y
  }
  s
}

#autodiff.reverse(d_soa_mixed, Duplicated, Active)
#autodiff.forward(t_soa_mixed, Dual, Dual)
pub fn soa_mixed(x : Array[Double]) -> Double {
  let ps : Array[Particle] = Array::makei(x.length(), fn(i) { { x: x[i], y: x[i] * x[i], id: i } })
  let l = { w: x.copy(), b: 0.5 }
  l.w[0] = l.w[0] * 3.0
  let mut s = dense(l, x)
  s += pair_energy(ps, 0.3)
  let two = [{ x: x[1], y: 1.0, id: 1 }, ps[2]]
  s + two[0].x * two[1].y
}

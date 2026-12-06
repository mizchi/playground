fn chk_mix(x : Double, y : Double) -> Unit raise {
  let h = 1.0e-6
  let (v, gx, gy) = d_mix(x, y, 1.0)
  let fx = (mix(x + h, y) - mix(x - h, y)) / (2.0 * h)
  let fy = (mix(x, y + h) - mix(x, y - h)) / (2.0 * h)
  if (v - mix(x, y)).abs() > 1.0e-9 { fail("value") }
  if (gx - fx).abs() > 1.0e-4 || (gy - fy).abs() > 1.0e-4 { fail("rev \{gx} \{fx} \{gy} \{fy}") }
  let (_, t) = t_mix(x, 1.0, y, 0.0)
  if (t - fx).abs() > 1.0e-4 { fail("fwd") }
}

test {
  chk_mix(0.3, 0.7)
  chk_mix(0.6, -0.3)
  chk_mix(0.9, -0.3)
  chk_mix(1.3, 0.2)
  chk_mix(-0.8, 1.1)
}

fn near_e(a : Double, b : Double) -> Unit raise {
  if (a - b).abs() > 1.0e-4 * (1.0 + b.abs()) { fail("\{a} vs \{b}") }
}

fn payload(s : Shape) -> Array[Double] {
  match s { Circle(r) => [r]; Rect(w, h) => [w, h]; Poly(side~, ..) => [side]; Empty => [] }
}

test "energy" {
  let h = 1.0e-6
  for s in [Circle(0.7), Rect(0.4, 1.3), Poly(n=5, side=0.9), Empty] {
    let b = { shape: s, mass: 1.7 }
    let (v, gb, gk) = d_energy(b, 0.6, 1.0)
    near_e(v, energy(b, 0.6))
    near_e(gk, (energy(b, 0.6 + h) - energy(b, 0.6 - h)) / (2.0 * h))
    near_e(gb.mass, (energy({ ..b, mass: 1.7 + h }, 0.6) - energy({ ..b, mass: 1.7 - h }, 0.6)) / (2.0 * h))
    let ps = payload(s)
    let gs = payload(gb.shape)
    for i in 0..<ps.length() {
      let bump = fn(e : Double) {
        let q = ps.copy()
        q[i] += e
        let s2 = match s { Circle(_) => Circle(q[0]); Rect(_, _) => Rect(q[0], q[1]); Poly(n~, ..) => Poly(n~, side=q[0]); Empty => Empty }
        energy({ ..b, shape: s2 }, 0.6)
      }
      near_e(gs[i], (bump(h) - bump(-h)) / (2.0 * h))
    }
    // forward along the mass
    let (_, t) = t_energy(b, { shape: Empty, mass: 1.0 }, 0.6, 0.0)
    near_e(t, (energy({ ..b, mass: 1.7 + h }, 0.6) - energy({ ..b, mass: 1.7 - h }, 0.6)) / (2.0 * h))
  }
}

test "grow" {
  let h = 1.0e-6
  let s = Rect(0.4, 1.3)
  // reverse with a seed on the width
  let (v, gs, gk) = d_grow(s, 0.6, Rect(1.0, 0.0))
  inspect(payload(v) == payload(grow(s, 0.6)), content="true")
  near_e(gk, (payload(grow(s, 0.6 + h))[0] - payload(grow(s, 0.6 - h))[0]) / (2.0 * h))
  near_e(payload(gs)[0], 0.6)
  near_e(payload(gs)[1], 0.0)
  let (v2, t) = t_grow(Poly(n=3, side=0.5), Poly(n=0, side=0.0), 0.6, 1.0)
  inspect(v2 is Poly(n=4, ..), content="true")
  near_e(payload(t)[0], 2.0 * 0.5 * 0.6)
}

test "arrays of enums" {
  let h = 1.0e-6
  let (v, g) = d_total(0.7, 1.0)
  inspect((v - total(0.7)).abs() < 1.0e-9, content="true")
  let fd = (total(0.7 + h) - total(0.7 - h)) / (2.0 * h)
  inspect((g - fd).abs() < 1.0e-4, content="true")
  let (_, t) = t_total(0.7, 1.0)
  inspect((t - fd).abs() < 1.0e-4, content="true")
  let ss = [Circle(0.4), Rect(1.5, 0.5), Empty]
  let (_, gs) = d_sum_areas(ss, 1.0)
  inspect(gs[0] is Circle(c) && (c - @math.cos(0.4)).abs() < 1.0e-9, content="true")
  inspect(gs[1] is Rect(a, b) && (a - 0.5).abs() < 1.0e-9 && (b - 1.5).abs() < 1.0e-9, content="true")
  inspect(gs[2] is Empty, content="true")
}

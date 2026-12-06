// User enums and `match`: an enum value is split into a tag and one variable
// per payload field; patterns become conditions on them.

pub(all) enum Shape {
  Circle(Double)
  Rect(Double, Double)
  Poly(n~ : Int, side~ : Double)
  Empty
}

pub(all) struct Piece {
  shape : Shape
  mass : Double
}

#autodiff.differentiable
fn area(s : Shape) -> Double {
  match s {
    Circle(r) => 3.0 * r * r
    Rect(w, h) => w * h
    Poly(n~, side~) => n.to_double() * side * side * 0.25
    Empty => 0.0
  }
}

#autodiff.reverse(d_energy, Active, Active, Active)
#autodiff.forward(t_energy, Dual, Dual, Dual)
pub fn energy(b : Piece, k : Double) -> Double {
  b.mass * area(b.shape) * k + @math.sin(k * b.mass)
}

#autodiff.reverse(d_grow, Active, Active, Active)
#autodiff.forward(t_grow, Dual, Dual, Dual)
pub fn grow(s : Shape, k : Double) -> Shape {
  match s {
    Circle(r) => Circle(r * k)
    Rect(w, h) => Rect(w * k, h + k)
    Poly(n~, side~) => Poly(n=n + 1, side=side * k * k)
    Empty => Empty
  }
}

priv struct Pt {
  px : Double
  py : Double
}

#autodiff.reverse(d_mix, Active, Active, Active)
#autodiff.forward(t_mix, Dual, Dual, Dual)
pub fn mix(x : Double, y : Double) -> Double {
  let mut total = 0.0
  for k in 0..<4 {
    let s = if k == 0 { Circle(x * y) } else if k == 1 { Rect(x, y + 1.0) } else if k == 2 { Poly(n=k + 3, side=x) } else { Empty }
    total += match s {
      Circle(r) => 3.0 * r * r
      Rect(w, h) if w > h => w * h
      Rect(w, _) => w + 1.0
      Poly(n~, side~) => n.to_double() * side * side * 0.25
      Empty => 0.0
    }
  }
  let q = { px: y, py: x * 2.0 }
  let c = match q {
    { px, py: 0.0 } => px
    { px, py } => px * py
  }
  let d = match (k_of(x), y > 0.0) {
    (0, true) => @math.sin(x)
    (1 | 2, _) => @math.cos(y)
    (n, false) => n.to_double() * x
    _ => x * x * y
  }
  let e = match k_of(y) {
    0..<2 => y * 2.0
    lo as v => v.to_double() * x + lo.to_double()
  }
  total + c + d + e
}

fn k_of(x : Double) -> Int {
  (x.abs() * 2.0).to_int()
}

// arrays of enums
#autodiff.reverse(d_total, Active, Active)
#autodiff.forward(t_total, Dual, Dual)
pub fn total(x : Double) -> Double {
  let shapes = [Circle(x), Rect(x, x + 1.0), Empty, Circle(2.0 * x)]
  let mut s = 0.0
  for sh in shapes {
    s += area(sh)
  }
  s + area(shapes[1]) * x
}

#autodiff.reverse(d_sum_areas, Active, Active)
pub fn sum_areas(ss : Array[Shape]) -> Double {
  let mut s = 0.0
  for i in 0..<ss.length() {
    s += match ss[i] {
      Circle(r) => @math.sin(r)
      other => area(other)
    }
  }
  s
}

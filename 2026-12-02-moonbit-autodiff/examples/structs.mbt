// Struct values: literals, locals, results, nested structs, field writes.
// Internally every struct is split into one variable per field; the generated
// public functions take and return the structs themselves.
// The generated code is in `structs.g.mbt`.

///|
pub(all) struct Vec2 {
  mut x : Double
  mut y : Double
}

///|
/// `Duplicated` needs every Double field to be writable (a `mut` field, or
/// inside one), so that gradients can be accumulated into the shadow.
pub(all) struct Body {
  mut pos : Vec2
  mut vel : Vec2
  mut mass : Double
}

///|
#autodiff.differentiable
fn vadd(a : Vec2, b : Vec2) -> Vec2 {
  { x: a.x + b.x, y: a.y + b.y }
}

///|
#autodiff.differentiable
fn vscale(a : Vec2, k : Double) -> Vec2 {
  Vec2::{ x: a.x * k, y: a.y * k }
}

///|
#autodiff.differentiable
fn dot(a : Vec2, b : Vec2) -> Double {
  a.x * b.x + a.y * b.y
}

///|
/// Struct locals that are reassigned in a loop, calls returning structs,
/// nested field reads.
#autodiff.reverse(d_simulate, Duplicated, Active, Active)
#autodiff.forward(t_simulate, Dual, Dual, Dual)
pub fn simulate(b : Body, dt : Double) -> Double {
  let mut p = b.pos
  let mut v = b.vel
  for k in 0..<10 {
    let acc = vscale(p, -1.0 / b.mass)
    v = vadd(v, vscale(acc, dt))
    p = vadd(p, vscale(v, dt * (1.0 + 0.01 * k.to_double())))
  }
  dot(p, p) + 0.5 * b.mass * dot(v, v)
}

///|
/// A struct result: forward returns `(value, tangent)` structs, reverse takes
/// a struct seed.
#autodiff.forward(t_polar, Dual, Dual, Dual)
#autodiff.reverse(d_polar, Active, Active, Active)
pub fn polar(r : Double, th : Double) -> Vec2 {
  Vec2::{ x: r * @math.cos(th), y: r * @math.sin(th) }
}

///|
/// Writes to a struct parameter (nested fields and a whole sub-struct).
/// Like arrays, the shadow holds the seed on entry and the gradient on exit.
#autodiff.reverse(d_step, Duplicated, Active)
#autodiff.forward(t_step, Dual, Dual)
pub fn step(b : Body, dt : Double) -> Unit {
  b.vel.x = b.vel.x - b.pos.x * dt / b.mass
  b.vel.y -= b.pos.y * dt / b.mass
  b.pos = vadd(b.pos, vscale(b.vel, dt))
}

///|
#autodiff.differentiable
fn push_right(v : Vec2, k : Double) -> Unit {
  v.x = v.x + k
}

///|
/// A callee writing a local struct, a struct-valued `if`, `{ ..w, y: e }`.
#autodiff.reverse(d_mixed, Active, Active)
#autodiff.forward(t_mixed, Dual, Dual)
pub fn mixed(a : Double) -> Double {
  let w = Vec2::{ x: a, y: a * a }
  push_right(w, 2.0 * a)
  let q = if a > 0.0 { { ..w, y: @math.exp(a) } } else { w }
  let mut acc = Vec2::{ x: 0.0, y: 0.0 }
  for i in 0..<3 {
    acc = vadd(acc, vscale(q, i.to_double() + a))
  }
  acc.x * acc.y + q.y
}

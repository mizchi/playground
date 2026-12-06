// Syntax coverage: control flow, loops over arrays, constants, local arrays,
// recursion, non-differentiable helpers and struct parameters.
// The generated code is in `syntax.g.mbt`.

///|
const SCALE : Double = 2.5

///|
let weights : Array[Double] = [0.5, -1.0, 2.0]

///|
/// Gradients accumulate into the Double fields of a `Duplicated` struct, so
/// they must be `mut`; other fields are left alone.
pub(all) struct Params {
  mut a : Double
  mut b : Double
  n : Int
}

///|
/// An ordinary function: no derivative flows through an `Int` result, so it can
/// be called from differentiated code without an annotation.
fn clip_index(i : Int, n : Int) -> Int {
  if i < 0 {
    0
  } else if i >= n {
    n - 1
  } else {
    i
  }
}

///|
/// `for x in xs`, `continue`, `break`, `guard`, early `return`, `max`.
#autodiff.reverse(d_search, Active, Duplicated, Active)
#autodiff.forward(t_search, Dual, Dual, Dual)
pub fn search(x : Double, xs : Array[Double]) -> Double {
  if x < -10.0 {
    return 0.0
  }
  let mut s = 0.0
  for v in xs {
    if v < 0.0 {
      continue
    }
    s = s + v * x
    if s > 100.0 {
      break
    }
  }
  for i, v in xs {
    s = s + i.to_double() * v.max(x)
  }
  guard s > 0.0 else { return x * x }
  @math.sin(s) * SCALE
}

///|
#autodiff.differentiable
fn norm2(xs : Array[Double]) -> Double {
  let mut s = 0.0
  for v in xs {
    s += v * v
  }
  s
}

///|
/// `.copy()`, a loop condition that calls a function, `&&`.
#autodiff.reverse(d_shrink, Duplicated, Active)
#autodiff.forward(t_shrink, Dual, Dual)
pub fn shrink(xs : Array[Double]) -> Double {
  let ys = xs.copy()
  let mut k = 0
  while norm2(ys) > 1.0 && k < 50 {
    for i in 0..<ys.length() {
      ys[i] = ys[i] * 0.9
    }
    k += 1
  }
  norm2(ys) + k.to_double()
}

///|
/// Array literal, allocation inside a loop (with an active initial value),
/// a global array, `@math.PI`.
#autodiff.reverse(d_conv, Active, Active)
#autodiff.forward(t_conv, Dual, Dual)
pub fn conv(x : Double) -> Double {
  let k = [1.0, x, x * x]
  let mut acc = 0.0
  for r in 0..<3 {
    let tmp = Array::make(3, x)
    for j in 0..<3 {
      tmp[j] = tmp[j] * k[j] + weights[j]
    }
    acc = acc + tmp[r] * @math.cos(@math.PI * x / 4.0)
  }
  acc
}

///|
/// Early `return` from inside nested loops.
#autodiff.reverse(d_first_big, Duplicated, Const, Active)
#autodiff.forward(t_first_big, Dual, Const, Dual)
pub fn first_big(xs : Array[Double], t : Double) -> Double {
  let mut acc = 0.0
  for i in 0..<xs.length() {
    for j in 0..<xs.length() {
      let p = xs[i] * xs[j]
      if p > t {
        return acc + p
      }
      acc += 0.1 * p
    }
  }
  acc
}

///|
/// Recursion.
#autodiff.reverse(d_power, Active, Const, Active)
#autodiff.forward(t_power, Dual, Const, Dual)
pub fn power(x : Double, n : Int) -> Double {
  if n == 0 {
    return 1.0
  }
  x * power(x, n - 1)
}

///|
/// Mutual recursion.
#autodiff.differentiable
fn even_part(x : Double, n : Int) -> Double {
  if n <= 0 {
    x
  } else {
    @math.sin(odd_part(x, n - 1))
  }
}

///|
#autodiff.reverse(d_odd, Active, Const, Active)
#autodiff.forward(t_odd, Dual, Const, Dual)
pub fn odd_part(x : Double, n : Int) -> Double {
  if n <= 0 {
    x * x
  } else {
    even_part(x, n - 1) * 1.5
  }
}

///|
/// A struct parameter, a tuple `let`, `min` / `@cmp.maximum` / `signum`,
/// `floor().to_int()` and a call to a non-differentiable helper.
#autodiff.reverse(d_model, Duplicated, Active, Active)
#autodiff.forward(t_model, Dual, Dual, Dual)
pub fn model(p : Params, x : Double) -> Double {
  let (u, v) = (p.a * x, p.b + x)
  let i = clip_index(x.floor().to_int(), p.n)
  u.min(v) + @cmp.maximum(u, 0.0) * i.to_double() + v.signum() * v
}

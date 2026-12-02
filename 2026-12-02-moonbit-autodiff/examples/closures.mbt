// Closures: local functions and lambdas are inlined at each call, so they may
// capture (and mutate) variables of the enclosing function, return early, and
// take other closures as arguments. Array methods taking a closure are
// expanded into loops.
// The generated code is in `closures.g.mbt`.

///|
/// `fn` lambdas, arrow functions, captures (also of a later-shadowed name),
/// `map` / `fold` / `eachi` and a closure that mutates a captured variable.
#autodiff.reverse(d_poly, Active, Duplicated, Active)
#autodiff.forward(t_poly, Dual, Dual, Dual)
pub fn poly(x : Double, cs : Array[Double]) -> Double {
  let sq = fn(t : Double) { t * t }
  let scale = 2.0
  let f = fn(t) { scale * sq(t) + @math.sin(t) }
  let scale = 100.0 // `f` still sees the first `scale`
  let ys = cs.map(c => c * f(x))
  let total = ys.fold(init=0.0, fn(acc, y) { acc + y })
  let mut extra = 0.0
  if x > -10.0 {
    // a method call as the last item of a block is a statement
    cs.eachi(fn(i, c) { extra = extra + i.to_double() * c * x })
  }
  total + extra + scale * 0.0
}

///|
/// A numerically stable softmax with `fold` for the maximum, `map` and
/// `Array::makei`.
#autodiff.reverse(d_softmax_dot, Duplicated, Duplicated, Active)
#autodiff.forward(t_softmax_dot, Dual, Const, Dual)
pub fn softmax_dot(xs : Array[Double], ws : Array[Double]) -> Double {
  let m = xs.fold(init=xs[0], (a, b) => if a > b { a } else { b })
  let es = xs.map(x => @math.exp(x - m))
  let z = es.fold(init=0.0, (a, b) => a + b)
  let ps = Array::makei(xs.length(), i => es[i] / z)
  let mut s = 0.0
  for i, p in ps {
    s += p * ws[i]
  }
  s
}

///|
/// A local named function with an early `return`, and a closure that takes
/// another closure.
#autodiff.reverse(d_soft_clip, Active, Active)
#autodiff.forward(t_soft_clip, Dual, Dual)
pub fn soft_clip(x : Double) -> Double {
  fn huber(t : Double, d : Double) -> Double {
    if t.abs() <= d {
      return 0.5 * t * t
    }
    d * (t.abs() - 0.5 * d)
  }

  let twice = fn(g, t) { g(g(t)) }
  let h = fn(t) { huber(t, 1.0) + 0.1 * t }
  twice(h, x) + huber(x, 0.5)
}

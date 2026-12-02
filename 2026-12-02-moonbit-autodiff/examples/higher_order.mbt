// Function values: higher-order functions, functions returning closures,
// closures chosen at run time (`if` / `match`) and arrays of functions.
// Calls of function values are inlined, so the derivatives are plain code.

///|
/// Apply `f` to every element and sum (a higher-order helper).
fn hof_sum_map(xs : Array[Double], f : (Double) -> Double) -> Double {
  let mut s = 0.0
  for x in xs {
    s = s + f(x)
  }
  s
}

///|
fn hof_compose(
  f : (Double) -> Double,
  g : (Double) -> Double,
) -> (Double) -> Double {
  fn(x) { f(g(x)) }
}

///|
/// An activation function selected by a run-time code.
fn hof_activation(kind : Int) -> (Double) -> Double {
  match kind {
    0 => fn(x) { @math.tanh(x) }
    1 => fn(x) { 1.0 / (1.0 + @math.exp(-x)) }
    _ => hof_softplus
  }
}

///|
#autodiff.differentiable
fn hof_softplus(x : Double) -> Double {
  @math.ln(1.0 + @math.exp(x))
}

///|
/// A tiny network whose activation is a run-time parameter.
#autodiff.reverse(d_hof_net, Active, Duplicated, Const, Active)
#autodiff.forward(t_hof_net, Dual, Dual, Const, Dual)
pub fn hof_net(x : Double, w : Array[Double], kind : Int) -> Double {
  let act = hof_activation(kind)
  let scaled = fn(t : Double) { w[0] * t + w[1] }
  let layer = hof_compose(act, scaled)
  layer(x) + hof_sum_map(w, fn(v) { 0.01 * v * v })
}

///|
/// A sum of basis functions held in an array.
#autodiff.reverse(d_hof_basis, Active, Duplicated, Active)
#autodiff.forward(t_hof_basis, Dual, Dual, Dual)
pub fn hof_basis(x : Double, c : Array[Double]) -> Double {
  let basis = [
    fn(t : Double) { 1.0 + 0.0 * t },
    fn(t : Double) { t },
    fn(t : Double) { @math.sin(t) },
    hof_softplus,
  ]
  let mut s = 0.0
  for i in 0..<basis.length() {
    s = s + c[i] * basis[i](x)
  }
  s
}

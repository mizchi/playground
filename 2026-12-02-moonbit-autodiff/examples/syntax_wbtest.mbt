///|
fn approx(name : String, got : Double, want : Double) -> Unit raise {
  let scale = if want.abs() > 1.0 { want.abs() } else { 1.0 }
  if (got - want).abs() > 1.0e-5 * scale {
    fail("\{name}: got \{got}, want \{want}")
  }
}

///|
fn fd1(f : (Double) -> Double, x : Double) -> Double {
  (f(x + h) - f(x - h)) / (2.0 * h)
}

///|
/// Gradient of `f` w.r.t. each element of `xs` by central differences.
fn fd_grad(f : (Array[Double]) -> Double, xs : Array[Double]) -> Array[Double] {
  xs.mapi(fn(i, _) { fd_array(f, xs, i) })
}

///|
test "search: continue / break / guard / early return / for-each" {
  let cases : Array[(Double, Array[Double])] = [
    (0.7, [0.3, -0.2, 1.1, 0.5]), // no break
    (3.0, [10.0, -1.0, 20.0, 5.0]), // breaks out of the first loop
    (-0.5, [-1.0, -2.0]), // guard fails: returns x * x
    (-11.0, [1.0, 2.0]), // early return
  ]
  for c in cases {
    let (x, xs) = c
    let xs_b = Array::make(xs.length(), 0.0)
    let (v, gx) = d_search(x, xs, xs_b, 1.0)
    approx("value", v, search(x, xs))
    approx("d/dx", gx, fd1(fn(t) { search(t, xs) }, x))
    let want = fd_grad(fn(ys) { search(x, ys) }, xs)
    for i in 0..<xs.length() {
      approx("d/dxs[\{i}]", xs_b[i], want[i])
    }
    // forward: direction (1, e_0)
    let dir = xs.mapi(fn(i, _) { if i == 0 { 1.0 } else { 0.0 } })
    let (_, t) = t_search(x, 1.0, xs, dir)
    approx("jvp", t, gx + want[0])
  }
}

///|
test "shrink: copy() and a loop condition that calls a function" {
  let xs = [0.8, 0.9, 0.5]
  let xs_b = Array::make(3, 0.0)
  let (v, _) = (d_shrink(xs, xs_b, 1.0), ())
  ignore(v)
  let want = fd_grad(shrink, xs)
  for i in 0..<3 {
    approx("grad[\{i}]", xs_b[i], want[i])
  }
  assert_eq(xs, [0.8, 0.9, 0.5]) // the input is not modified
  let (_, t) = t_shrink(xs, [0.0, 1.0, 0.0])
  approx("jvp", t, want[1])
}

///|
test "conv: array literal, allocation inside a loop, globals, PI" {
  for x in [0.6, -1.3] {
    let (v, g) = d_conv(x, 1.0)
    approx("value", v, conv(x))
    approx("rev", g, fd1(conv, x))
    let (_, t) = t_conv(x, 1.0)
    approx("fwd", t, fd1(conv, x))
  }
}

///|
test "first_big: early return from nested loops" {
  for xs in [[0.5, 1.2, 0.8], [0.1, 0.2, 0.3]] {
    let xs_b = Array::make(3, 0.0)
    let (v, _) = (d_first_big(xs, xs_b, 0.9, 1.0), ())
    ignore(v)
    let want = fd_grad(fn(ys) { first_big(ys, 0.9) }, xs)
    for i in 0..<3 {
      approx("grad[\{i}]", xs_b[i], want[i])
    }
    let (_, t) = t_first_big(xs, [1.0, 1.0, 1.0], 0.9)
    approx("jvp", t, want[0] + want[1] + want[2])
  }
}

///|
test "recursion and mutual recursion" {
  let x = 1.3
  let (v, g) = d_power(x, 5, 1.0)
  approx("x^5", v, @math.pow(x, 5.0))
  approx("5x^4", g, 5.0 * @math.pow(x, 4.0))
  approx("fwd", t_power(x, 1.0, 5).1, 5.0 * @math.pow(x, 4.0))
  for n in [0, 1, 4, 7] {
    let (_, g) = d_odd(x, n, 1.0)
    approx("odd rev n=\{n}", g, fd1(fn(t) { odd_part(t, n) }, x))
    approx("odd fwd n=\{n}", t_odd(x, 1.0, n).1, fd1(fn(t) { odd_part(t, n) }, x))
  }
}

///|
test "model: struct parameter, tuple let, min/max/signum, Int helper" {
  let p : Params = { a: 1.3, b: -0.4, n: 4 }
  let x = 2.3
  let f = fn(a : Double, b : Double, x : Double) {
    model({ a, b, n: 4 }, x)
  }
  let pb : Params = { a: 0.0, b: 0.0, n: 4 }
  let (v, gx) = d_model(p, pb, x, 1.0)
  approx("value", v, model(p, x))
  approx("d/dx", gx, fd1(fn(t) { f(1.3, -0.4, t) }, x))
  approx("d/da", pb.a, fd1(fn(t) { f(t, -0.4, x) }, 1.3))
  approx("d/db", pb.b, fd1(fn(t) { f(1.3, t, x) }, -0.4))
  // forward: tangent of `a` only
  let (_, t) = t_model(p, { a: 1.0, b: 0.0, n: 0 }, x, 0.0)
  approx("jvp a", t, pb.a)
}

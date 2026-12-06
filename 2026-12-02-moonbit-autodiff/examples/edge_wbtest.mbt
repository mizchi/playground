///|
fn ok(name : String, got : Double, want : Double) -> Unit raise {
  let s = if want.abs() > 1.0 { want.abs() } else { 1.0 }
  if (got - want).abs() > 1.0e-5 * s {
    fail("\{name}: got \{got}, want \{want}")
  }
}

///|
test "edge cases" {
  let h = 1.0e-6
  let xs : FixedArray[Double] = [0.5, -1.0, 2.0]
  let g : FixedArray[Double] = [0.0, 0.0, 0.0]
  ignore(d_e1(xs, g, 1.0))
  for i in 0..<3 {
    ok("e1 rev", g[i], 3.0 * xs[i] * xs[i])
  }
  let (_, t) = t_e1(xs, [1.0, 0.0, 0.0])
  ok("e1 fwd", t, 0.75)
  for n in [0, 1, 5, 8] {
    let x = 0.6
    let want = (e2(x + h, n) - e2(x - h, n)) / (2.0 * h)
    let (_, gx) = d_e2(x, n, 1.0)
    ok("e2 rev n=\{n}", gx, want)
    let (_, tx) = t_e2(x, 1.0, n)
    ok("e2 fwd n=\{n}", tx, want)
  }
  let x = 0.4
  let want = (e3(x + h) - e3(x - h)) / (2.0 * h)
  let (_, g3) = d_e3(x, 1.0)
  ok("e3 rev", g3, want)
  let (_, t3) = t_e3(x, 1.0)
  ok("e3 fwd", t3, want)
}

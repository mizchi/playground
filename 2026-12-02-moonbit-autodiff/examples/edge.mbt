// Edge cases: FixedArray, ..=, data-dependent while, else-if chains, block
// expressions, trailing return, nested differentiable calls.

///|
#autodiff.reverse(d_e1, Duplicated, Active)
#autodiff.forward(t_e1, Dual, Dual)
pub fn e1(xs : FixedArray[Double]) -> Double {
  let mut s = 0.0
  for i in 0..<=(xs.length() - 1) {
    s += xs[i] * xs[i] * xs[i]
  }
  s
}

///|
#autodiff.reverse(d_e2, Active, Const, Active)
#autodiff.forward(t_e2, Dual, Const, Dual)
pub fn e2(x : Double, n : Int32) -> Double {
  let mut y = x
  let mut k = 0
  while k < n {
    if k % 3 == 0 {
      y = y * x - 0.1
    } else if k % 3 == 1 {
      y = -y + @math.cos(y)
    } else {
      y = y / (1.0 + x * x)
    }
    k += 1
  }
  let r = {
    let t = y * 2
    t + 1
  }
  return r * r
}

///|
#autodiff.differentiable
fn inner(a : Double, b : Double) -> Double {
  a * @math.exp(b)
}

///|
#autodiff.differentiable
fn mid(a : Double) -> Double {
  inner(a, a) + inner(1.0, a)
}

///|
#autodiff.reverse(d_e3, Active, Active)
#autodiff.forward(t_e3, Dual, Dual)
pub fn e3(x : Double) -> Double {
  mid(x * x) * mid(x)
}

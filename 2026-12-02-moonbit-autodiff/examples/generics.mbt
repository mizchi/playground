// Generic functions are monomorphized: each type instance used becomes an
// ordinary function. Type arguments of an attributed generic function are
// given as strings (`"T=Gv"`); missing ones are `Double`.

pub(all) struct Gv {
  u : Double
  w : Double
}

pub(open) trait HasNorm {
  norm2(Self) -> Double
}

#autodiff.differentiable
fn Gv::norm2(self : Gv) -> Double {
  self.u * self.u + 3.0 * self.w * self.w
}

pub impl HasNorm for Gv with norm2(self) { self.norm2() }

#autodiff.differentiable
fn[T : Add + Mul + Default] gdot(a : Array[T], b : Array[T]) -> T {
  let mut s : T = Default::default()
  for i in 0..<a.length() {
    s = s + a[i] * b[i]
  }
  s
}

#autodiff.reverse(d_gen_f, Duplicated, Active)
#autodiff.forward(t_gen_f, Dual, Dual)
pub fn gen_f(xs : Array[Double]) -> Double {
  gdot(xs, xs) + @math.sin(xs[0])
}

#autodiff.reverse(d_sq, Active, Active)
#autodiff.forward(t_sq, Dual, Dual)
pub fn[T : Mul] sq(x : T) -> T {
  x * x * x
}

#autodiff.reverse(d_tn, Active, Active, "T=Gv")
pub fn[T : HasNorm] twice_norm(v : T) -> Double {
  2.0 * v.norm2()
}

// Methods: `fn T::m(self : T, ..)` definitions and `x.m(..)` calls. An
// attribute on a method generates a method (`V::d_norm2`, `V::t_norm2`).

pub(all) struct V {
  mut vx : Double
  mut vy : Double
}

#autodiff.differentiable
fn V::dot(self : V, o : V) -> Double {
  self.vx * o.vx + self.vy * o.vy
}

#autodiff.differentiable
fn V::scale(self : V, k : Double) -> V {
  { vx: self.vx * k, vy: self.vy * k }
}

#autodiff.differentiable
fn V::bump(self : V, k : Double) -> Unit {
  self.vx += k * self.vy
}

#autodiff.reverse(d_norm2, Duplicated, Active)
#autodiff.forward(t_norm2, Dual, Dual)
pub fn V::norm2(self : V) -> Double {
  let w = self.scale(2.0)
  w.bump(0.5)
  w.dot(self) + V::dot(self, self)
}

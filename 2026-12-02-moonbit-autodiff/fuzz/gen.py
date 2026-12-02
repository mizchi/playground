#!/usr/bin/env python3
"""Generate random differentiable MoonBit functions plus finite-difference
checks for them. Usage: gen.py <out_dir> <seed> <count>

Every generated function has the signature
    fn fN(x : Double, y : Double, xs : Array[Double]) -> Double
and gets both `#autodiff.reverse(..., Active, Active, Duplicated, Active)` and
`#autodiff.forward(..., Dual, Dual, Dual, Dual)`. The test checks the reverse
gradient against central differences, and the forward JVP against <grad, dir>.
"""
import random
import sys

N_XS = 4


class Gen:
    def __init__(self, rng):
        self.rng = rng
        self.counter = 0

    def fresh(self, base):
        self.counter += 1
        return f"{base}{self.counter}"

    # -- expressions ---------------------------------------------------------
    def idx(self, scope):
        r = self.rng
        if scope["ints"] and r.random() < 0.6:
            return r.choice(scope["ints"])
        return str(r.randrange(N_XS))

    def leaf(self, scope):
        r = self.rng
        k = r.random()
        if k < 0.45:
            return r.choice(scope["dbl"])
        if k < 0.7:
            return f"xs[{self.idx(scope)}]"
        if k < 0.8 and scope["tmp"]:
            return f"tmp[{self.idx(scope)}]"
        return r.choice(["0.5", "1.5", "2.0", "0.25", "3.0"])

    def expr(self, scope, depth):
        r = self.rng
        if depth <= 0 or r.random() < 0.25:
            return self.leaf(scope)
        a = lambda: self.expr(scope, depth - 1)
        k = r.randrange(17)
        if k == 0:
            return f"{a()} + {a()}"
        if k == 1:
            return f"{a()} - {a()}"
        if k == 2:
            return f"({a()}) * ({a()})"
        if k == 3:
            b = a()
            return f"({a()}) / (1.0 + ({b}) * ({b}))"
        if k == 4:
            return f"@math.sin({a()})"
        if k == 5:
            return f"@math.cos({a()})"
        if k == 6:
            return f"@math.tanh({a()})"
        if k == 7:
            return f"@math.exp(@math.tanh({a()}))"
        if k == 8:
            b = a()
            return f"(({b}) * ({b}) + 1.0).sqrt()"
        if k == 9:
            b = a()
            return f"@math.ln(({b}) * ({b}) + 1.0)"
        if k == 10:
            return f"@math.atan({a()})"
        if k == 11:
            b = a()
            p = r.choice(["0.5", "1.5", "2.0", "3"])
            return f"@math.pow(({b}) * ({b}) + 1.0, {p})"
        if k == 12:
            return f"-({a()})"
        if k == 13:
            return f"(if {a()} > {a()} {{ {a()} }} else {{ {a()} }})"
        if k == 14:
            return f"helper({a()}, {a()})"
        if k == 15:
            return f"@math.hypot({a()}, 1.0 + ({a()}) * ({a()}))"
        return f"@math.atan2({a()}, 2.0 + @math.tanh({a()}))"

    # -- statements ----------------------------------------------------------
    def stmts(self, scope, depth, n, ind):
        out = []
        for _ in range(n):
            out += self.stmt(scope, depth, ind)
        return out

    def stmt(self, scope, depth, ind):
        r = self.rng
        p = "  " * ind
        k = r.random()
        e = lambda d=2: self.expr(scope, d)
        if k < 0.25 or depth <= 0:
            v = self.fresh("v")
            if r.random() < 0.5:
                scope["muts"].append(v)
                line = f"{p}let mut {v} = {e()}"
            else:
                line = f"{p}let {v} = {e()}"
            scope["dbl"].append(v)
            return [line]
        if k < 0.45 and scope["muts"]:
            v = r.choice(scope["muts"])
            op = r.choice(["=", "+=", "-=", "*="])
            rhs = f"@math.tanh({e()})" if op in ("=", "*=") else f"0.5 * @math.sin({e()})"
            return [f"{p}{v} {op} {rhs}"]
        if k < 0.55 and scope["tmp"]:
            return [f"{p}tmp[{self.idx(scope)}] {r.choice(['=', '+='])} @math.tanh({e()})"]
        if k < 0.7:
            i = self.fresh("i")
            inner = dict(scope, ints=scope["ints"] + [i], dbl=list(scope["dbl"]), muts=list(scope["muts"]))
            body = self.stmts(inner, depth - 1, r.randrange(1, 3), ind + 1)
            hi = r.choice(["<", "<="])
            rng = f"0..<{N_XS}" if hi == "<" else f"0..<={N_XS - 1}"
            return [f"{p}for {i} in {rng} {{"] + body + [f"{p}}}"]
        if k < 0.8:
            inner_t = dict(scope, dbl=list(scope["dbl"]), muts=list(scope["muts"]))
            inner_e = dict(scope, dbl=list(scope["dbl"]), muts=list(scope["muts"]))
            t = self.stmts(inner_t, depth - 1, r.randrange(1, 3), ind + 1)
            el = self.stmts(inner_e, depth - 1, r.randrange(1, 3), ind + 1)
            return (
                [f"{p}if {e(1)} > {e(1)} {{"] + t + [f"{p}}} else {{"] + el + [f"{p}}}"]
            )
        if k < 0.9:
            c = self.fresh("k")
            inner = dict(scope, dbl=list(scope["dbl"]), muts=list(scope["muts"]))
            body = self.stmts(inner, depth - 1, r.randrange(1, 3), ind + 1)
            lim = r.randrange(0, 4)
            return (
                [f"{p}let mut {c} = 0", f"{p}while {c} < {lim} {{"]
                + body
                + [f"{p}  {c} = {c} + 1", f"{p}}}"]
            )
        v = self.fresh("v")
        lines = [f"{p}let {v} = {{", f"{p}  let w = {e()}", f"{p}  w * 0.5 + {e(1)}", f"{p}}}"]
        scope["dbl"].append(v)
        return lines

    def function(self, name):
        r = self.rng
        use_tmp = r.random() < 0.5
        scope = {"dbl": ["x", "y"], "muts": [], "ints": [], "tmp": use_tmp}
        body = []
        if use_tmp:
            body.append(f"  let tmp = Array::make({N_XS}, 0.0)")
        body += self.stmts(scope, 2, r.randrange(2, 6), 1)
        last = self.expr(scope, 3)
        if use_tmp:
            last = f"{last} + tmp[{r.randrange(N_XS)}]"
        ret = f"  return {last}" if r.random() < 0.3 else f"  {last}"
        return (
            [
                "///|",
                f"#autodiff.reverse(r_{name}, Active, Active, Duplicated, Active)",
                f"#autodiff.forward(t_{name}, Dual, Dual, Dual, Dual)",
                f"pub fn {name}(x : Double, y : Double, xs : Array[Double]) -> Double {{",
            ]
            + body
            + [ret, "}"]
        )


HELPER = """///|
#autodiff.differentiable
fn helper(a : Double, b : Double) -> Double {
  @math.tanh(a * b) + @math.sin(a) * 0.5
}
"""

TEST_HEAD = """///|
let pt_x : Double = 0.37

///|
let pt_y : Double = -0.81

///|
fn pt_xs() -> Array[Double] {
  [0.3, -0.7, 1.1, 0.45]
}

///|
fn check(
  name : String,
  f : (Double, Double, Array[Double]) -> Double,
  rev : (Double, Double, Array[Double], Array[Double], Double) -> (Double, Double, Double),
  fwd : (Double, Double, Double, Double, Array[Double], Array[Double]) -> (Double, Double),
) -> Unit raise {
  let xs = pt_xs()
  let gxs = [0.0, 0.0, 0.0, 0.0]
  let (v, gx, gy) = rev(pt_x, pt_y, xs, gxs, 1.0)
  let v0 = f(pt_x, pt_y, pt_xs())
  fn near(what : String, got : Double, want : Double) -> Unit raise {
    let s = if want.abs() > 1.0 { want.abs() } else { 1.0 }
    if !((got - want).abs() <= 1.0e-4 * s) {
      fail("\\{name} \\{what}: got \\{got}, want \\{want}")
    }
  }
  near("value", v, v0)
  for i in 0..<4 {
    near("xs unchanged", xs[i], pt_xs()[i])
  }
  // central differences; retry with a smaller step for wildly oscillating
  // functions where h = 1e-6 has a large truncation error
  fn fd(g : (Double) -> Double) -> Array[Double] {
    [1.0e-6, 1.0e-8].map(fn(h) { (g(h) - g(-h)) / (2.0 * h) })
  }
  fn near_fd(what : String, got : Double, wants : Array[Double]) -> Unit raise {
    for w in wants {
      let s = if w.abs() > 1.0 { w.abs() } else { 1.0 }
      if (got - w).abs() <= 1.0e-4 * s {
        return
      }
    }
    fail("\\{name} \\{what}: got \\{got}, want \\{wants}")
  }
  near_fd("d/dx", gx, fd(fn(e) { f(pt_x + e, pt_y, pt_xs()) }))
  near_fd("d/dy", gy, fd(fn(e) { f(pt_x, pt_y + e, pt_xs()) }))
  for i in 0..<4 {
    near_fd(
      "d/dxs[\\{i}]",
      gxs[i],
      fd(fn(e) {
        let p = pt_xs()
        p[i] += e
        f(pt_x, pt_y, p)
      }),
    )
  }
  let dir_xs = [0.2, 0.5, -0.3, 0.7]
  let (v2, jvp) = fwd(pt_x, 0.6, pt_y, -0.4, pt_xs(), dir_xs)
  near("fwd value", v2, v0)
  let mut dot = 0.6 * gx - 0.4 * gy
  for i in 0..<4 {
    dot += gxs[i] * dir_xs[i]
  }
  near("jvp", jvp, dot)
}
"""


def main():
    out_dir, seed, count = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    rng = random.Random(seed)
    src = ["// Generated by fuzz/gen.py (seed=%d)." % seed, "", HELPER]
    tests = [TEST_HEAD]
    for n in range(count):
        g = Gen(rng)
        name = f"f{n}"
        src += g.function(name) + [""]
        tests.append(
            f'///|\ntest "{name}" {{\n  check("{name}", {name}, r_{name}, t_{name})\n}}\n'
        )
    with open(f"{out_dir}/cases.mbt", "w") as fh:
        fh.write("\n".join(src))
    with open(f"{out_dir}/cases_wbtest.mbt", "w") as fh:
        fh.write("\n".join(tests))


if __name__ == "__main__":
    main()

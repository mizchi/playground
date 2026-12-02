#!/usr/bin/env python3
"""Generate random differentiable MoonBit functions plus finite-difference
checks for them. Usage: gen.py <out_dir> <seed> <count> [ext|full]

With `ext`, the functions also use the syntax added later: break / continue /
early return / guard, for-each loops, local array literals, allocation inside
loops, `.copy()`, min / max / abs, global constants and `@math.PI`.
`full` adds closures (lambdas, arrow functions, local `fn`s with an early
return, `map` / `fold` / `eachi`, mutation of captured variables), function
values (higher-order functions, closures returned from functions or chosen
by `if` / `match`, arrays of closures) and struct
values (literals, locals, field reads / writes, calls returning or writing a
struct).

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
    def __init__(self, rng, ext=False, full=False):
        self.rng = rng
        self.counter = 0
        self.ext = ext or full
        self.full = full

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
            if self.ext and scope["arrs"] and r.random() < 0.5:
                return f"{r.choice(scope['arrs'])}[{self.idx(scope)}]"
            return f"xs[{self.idx(scope)}]"
        if k < 0.8 and scope["tmp"]:
            return f"tmp[{self.idx(scope)}]"
        if self.full and scope["structs"] and r.random() < 0.4:
            return f"{r.choice(scope['structs'])}.{r.choice(['a', 'b'])}"
        if self.ext and r.random() < 0.4:
            return r.choice(["G1", f"garr[{self.idx(scope)}]", "@math.PI"])
        return r.choice(["0.5", "1.5", "2.0", "0.25", "3.0"])

    def expr(self, scope, depth):
        r = self.rng
        if depth <= 0 or r.random() < 0.25:
            return self.leaf(scope)
        a = lambda: self.expr(scope, depth - 1)
        if self.full and scope["fns"] and r.random() < 0.15:
            f, arity = r.choice(scope["fns"])
            return f"{f}({', '.join(a() for _ in range(arity))})"
        k = r.randrange(21 if self.ext else 17)
        if k == 17:
            return f"({a()}).max({a()})"
        if k == 18:
            return f"@cmp.minimum({a()}, {a()})"
        if k == 19:
            return f"({a()}).abs()"
        if k == 20:
            return f"({a()}).min(0.5 * ({a()}))"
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

    def inner(self, scope, **kw):
        d = dict(
            scope,
            dbl=list(scope["dbl"]),
            muts=list(scope["muts"]),
            arrs=list(scope["arrs"]),
            fns=list(scope["fns"]),
            structs=list(scope["structs"]),
        )
        d.update(kw)
        return d

    def stmt(self, scope, depth, ind):
        r = self.rng
        p = "  " * ind
        e = lambda d=2: self.expr(scope, d)
        if self.ext and r.random() < 0.35:
            out = self.ext_stmt(scope, depth, ind)
            if out:
                return out
        k = r.random()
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
            inner = self.inner(scope, ints=scope["ints"] + [i], loop="for")
            body = self.stmts(inner, depth - 1, r.randrange(1, 3), ind + 1)
            hi = r.choice(["<", "<="])
            rng = f"0..<{N_XS}" if hi == "<" else f"0..<={N_XS - 1}"
            return [f"{p}for {i} in {rng} {{"] + body + [f"{p}}}"]
        if k < 0.8:
            inner_t = self.inner(scope)
            inner_e = self.inner(scope)
            t = self.stmts(inner_t, depth - 1, r.randrange(1, 3), ind + 1)
            el = self.stmts(inner_e, depth - 1, r.randrange(1, 3), ind + 1)
            return (
                [f"{p}if {e(1)} > {e(1)} {{"] + t + [f"{p}}} else {{"] + el + [f"{p}}}"]
            )
        if k < 0.9:
            c = self.fresh("k")
            inner = self.inner(scope, loop="while")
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

    def ext_stmt(self, scope, depth, ind):
        r = self.rng
        p = "  " * ind
        e = lambda d=2: self.expr(scope, d)
        k = r.randrange(17 if self.full else 8)
        if k >= 8:
            return self.full_stmt(scope, depth, ind, k)
        if k == 0 and scope.get("loop") == "for":
            return [f"{p}if {e(1)} > {e(1)} {{", f"{p}  continue", f"{p}}}"]
        if k == 1 and scope.get("loop"):
            # `continue` would skip a while loop's counter update
            return [f"{p}if {e(1)} > {e(1)} {{", f"{p}  break", f"{p}}}"]
        if k == 2 and r.random() < 0.5:
            return [f"{p}if {e(1)} > {e(1)} {{", f"{p}  return {e()}", f"{p}}}"]
        if k == 3 and r.random() < 0.5:
            return [f"{p}guard {e(1)} < {e(1)} + 2.0 else {{ return {e()} }}"]
        if k == 4 and depth > 0:
            v = self.fresh("el")
            if r.random() < 0.5:
                head = f"{p}for {v} in xs {{"
                inner = self.inner(scope, loop="for")
            else:
                i = self.fresh("j")
                head = f"{p}for {i}, {v} in xs {{"
                inner = self.inner(scope, ints=scope["ints"] + [i], loop="for")
            inner["dbl"].append(v)
            body = self.stmts(inner, depth - 1, r.randrange(1, 3), ind + 1)
            return [head] + body + [f"{p}}}"]
        if k == 5:
            a = self.fresh("arr")
            line = f"{p}let {a} = [{e(1)}, {e(1)}, {e(1)}, {e(1)}]"
            scope["arrs"].append(a)
            return [line]
        if k == 6:
            a = self.fresh("arr")
            if r.random() < 0.5:
                line = f"{p}let {a} = xs.copy()"
            else:
                line = f"{p}let {a} = Array::make({N_XS}, {e(1)})"
            scope["arrs"].append(a)
            return [line, f"{p}{a}[{self.idx(scope)}] += @math.tanh({e()})"]
        if k == 7 and scope["arrs"]:
            a = r.choice(scope["arrs"])
            return [f"{p}{a}[{self.idx(scope)}] = @math.sin({e()})"]
        return None

    def body_scope(self, scope, params):
        """Scope of a closure body: captures everything, plus its parameters."""
        inner = self.inner(scope, loop=None)
        inner["dbl"] += params
        return inner

    def full_stmt(self, scope, depth, ind, k):
        r = self.rng
        p = "  " * ind
        e = lambda d=2: self.expr(scope, d)
        if k == 8:
            f = self.fresh("cl")
            body = self.expr(self.body_scope(scope, ["t"]), 2)
            form = r.randrange(3)
            if form == 0:
                line = f"{p}let {f} = fn(t : Double) {{ {body} }}"
            elif form == 1:
                line = f"{p}let {f} = (t : Double) => {body}"
            else:
                # MoonBit cannot always infer an unannotated parameter, so
                # the untyped forms are only exercised through `map` / `fold`
                line = f"{p}let {f} = fn(t : Double) -> Double {{ {body} }}"
            scope["fns"].append((f, 1))
            return [line]
        if k == 9:
            f = self.fresh("lf")
            bs = self.body_scope(scope, ["t", "u"])
            lines = [
                f"{p}fn {f}(t : Double, u : Double) -> Double {{",
                f"{p}  if {self.expr(bs, 1)} > {self.expr(bs, 1)} {{",
                f"{p}    return {self.expr(bs, 2)}",
                f"{p}  }}",
                f"{p}  {self.expr(bs, 2)}",
                f"{p}}}",
            ]
            scope["fns"].append((f, 2))
            return lines
        if k == 10:
            s = self.fresh("st")
            form = r.randrange(3)
            if form == 0 or not scope["structs"]:
                line = f"{p}let {s} = Pt::{{ a: {e(1)}, b: {e(1)} }}"
            elif form == 1:
                line = f"{p}let {s} = pt_mix({r.choice(scope['structs'])}, {e(1)})"
            else:
                line = f"{p}let {s} = {{ ..{r.choice(scope['structs'])}, b: {e(1)} }}"
            scope["structs"].append(s)
            return [line]
        if k == 11 and scope["structs"]:
            s = r.choice(scope["structs"])
            if r.random() < 0.5:
                return [f"{p}pt_push({s}, {e(1)})"]
            op = r.choice(["=", "+="])
            return [f"{p}{s}.{r.choice(['a', 'b'])} {op} @math.tanh({e()})"]
        if k == 12:
            if r.random() < 0.5:
                a = self.fresh("arr")
                body = self.expr(self.body_scope(scope, ["t"]), 2)
                scope["arrs"].append(a)
                return [f"{p}let {a} = xs.map(t => {body})"]
            v = self.fresh("v")
            body = self.expr(self.body_scope(scope, ["t"]), 2)
            line = f"{p}let {v} = xs.fold(init={e(1)}, (acc, t) => acc * 0.5 + {body})"
            scope["dbl"].append(v)
            return [line]
        if k == 14:
            # a function value chosen at run time
            g = self.fresh("fv")
            a, b = self.fn_value(scope), self.fn_value(scope)
            if r.random() < 0.5:
                line = f"{p}let {g} = if {e(1)} > {e(1)} {{ {a} }} else {{ {b} }}"
            else:
                line = f"{p}let {g} = match {self.idx(scope)} {{ 0 => {a}; 1 => {b}; _ => {self.fn_value(scope)} }}"
            scope["fns"].append((g, 1))
            return [line]
        if k == 15:
            # an array of function values, indexed and iterated
            fs = self.fresh("fs")
            n = r.randrange(2, 4)
            items = ", ".join(self.fn_value(scope) for _ in range(n))
            v = self.fresh("v")
            lines = [f"{p}let {fs} = [{items}]"]
            if scope["muts"] and r.random() < 0.5:
                m = r.choice(scope["muts"])
                lines += [
                    f"{p}for fe in {fs} {{",
                    f"{p}  {m} = {m} * 0.5 + fe({e(1)})",
                    f"{p}}}",
                ]
            lines.append(f"{p}let {v} = {fs}[{self.idx(scope)} % {n}]({e()})")
            scope["dbl"].append(v)
            return lines
        if k == 16:
            # higher-order top-level functions
            v = self.fresh("v")
            if r.random() < 0.5:
                line = f"{p}let {v} = hof_apply({self.fn_value(scope)}, {e()})"
                scope["dbl"].append(v)
            else:
                line = f"{p}let {v} = hof_compose({self.fn_value(scope)}, {self.fn_value(scope)})"
                scope["fns"].append((v, 1))
            return [line]
        if k == 13 and scope["muts"]:
            m = r.choice(scope["muts"])
            body = self.expr(self.body_scope(scope, ["t"]), 2)
            return [f"{p}xs.eachi(fn(ii, t) {{ {m} = {m} * 0.5 + 0.1 * ii.to_double() * {body} }})"]
        return None

    def fn_value(self, scope):
        """An expression denoting a `(Double) -> Double`."""
        r = self.rng
        unary = [f for f, n in scope["fns"] if n == 1]
        k = r.randrange(5)
        if k == 0 and unary:
            return r.choice(unary)
        if k == 1:
            return "fn_sq"
        if k == 2:
            return f"hof_scale({self.expr(scope, 1)})"
        body = self.expr(self.body_scope(scope, ["t"]), 2)
        return f"fn(t : Double) {{ {body} }}"

    def function(self, name):
        r = self.rng
        use_tmp = r.random() < 0.5
        scope = {
            "dbl": ["x", "y"],
            "muts": [],
            "ints": [],
            "tmp": use_tmp,
            "arrs": [],
            "loop": None,
            "fns": [],
            "structs": [],
        }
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


GLOBALS = """///|
const G1 : Double = 0.65

///|
let garr : Array[Double] = [0.25, -0.5, 1.5, 0.125]
"""

STRUCTS = """///|
pub(all) struct Pt {
  mut a : Double
  mut b : Double
}

///|
#autodiff.differentiable
fn pt_mix(s : Pt, k : Double) -> Pt {
  { a: s.a * k + s.b, b: @math.sin(s.a) }
}

///|
#autodiff.differentiable
fn pt_push(s : Pt, k : Double) -> Unit {
  s.a = s.a + @math.tanh(k * s.b)
}

///|
#autodiff.differentiable
fn fn_sq(t : Double) -> Double {
  t * @math.tanh(t)
}

///|
fn hof_apply(f : (Double) -> Double, x : Double) -> Double {
  f(x) + 0.5 * f(0.5 * x)
}

///|
fn hof_scale(k : Double) -> (Double) -> Double {
  fn(t) { @math.tanh(k) * t }
}

///|
fn hof_compose(f : (Double) -> Double, g : (Double) -> Double) -> (Double) -> Double {
  fn(t) { f(0.5 * g(t)) }
}
"""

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
      // plus the rounding error of the difference quotient itself
      // (eps * |f| / h), which dominates when |f| is huge
      if (got - w).abs() <= 1.0e-4 * s + 1.0e-9 * v0.abs() {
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
    mode = sys.argv[4] if len(sys.argv) > 4 else ""
    ext = mode in ("ext", "full")
    full = mode == "full"
    rng = random.Random(seed)
    src = ["// Generated by fuzz/gen.py (seed=%d)." % seed, "", HELPER, GLOBALS]
    if full:
        src.append(STRUCTS)
    tests = [TEST_HEAD]
    for n in range(count):
        g = Gen(rng, ext, full)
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

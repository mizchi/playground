///|
priv struct FwdGen {
  lf : LFn
  fns : Map[String, FnDecl]
  em : Emitter
  has_tan : Set[String]
  callees : Set[String]
}

///|
fn opt_add(a : String?, b : String?) -> String? {
  match (a, b) {
    (None, x) | (x, None) => x
    (Some(x), Some(y)) => Some("(\{x} + \{y})")
  }
}

///|
fn opt_sub(a : String?, b : String?) -> String? {
  match (a, b) {
    (x, None) => x
    (None, Some(y)) => Some("(-\{y})")
    (Some(x), Some(y)) => Some("(\{x} - \{y})")
  }
}

///|
fn opt_mul(a : String?, k : String) -> String? {
  a.map(fn(x) { "(\{x} * \{k})" })
}

///|
fn intr_call(name : String, args : Array[String]) -> String {
  match name {
    "sqrt" | "abs" => "Double::\{name}(\{args[0]})"
    "to_double" => "\{args[0]}.to_double()"
    _ => "@math.\{name}(\{args.join(", ")})"
  }
}

///|
/// d/dx f(x) for a unary intrinsic, given the argument atom `x` and the result
/// atom `r`. `None` means the derivative is identically zero.
fn unary_partial(name : String, x : String, r : String) -> String? {
  match name {
    "sin" => Some("@math.cos(\{x})")
    "cos" => Some("(-@math.sin(\{x}))")
    "tan" => Some("(1.0 + \{r} * \{r})")
    "asin" => Some("(1.0 / Double::sqrt(1.0 - \{x} * \{x}))")
    "acos" => Some("(-1.0 / Double::sqrt(1.0 - \{x} * \{x}))")
    "atan" => Some("(1.0 / (1.0 + \{x} * \{x}))")
    "sinh" => Some("@math.cosh(\{x})")
    "cosh" => Some("@math.sinh(\{x})")
    "tanh" => Some("(1.0 - \{r} * \{r})")
    "asinh" => Some("(1.0 / Double::sqrt(\{x} * \{x} + 1.0))")
    "acosh" => Some("(1.0 / Double::sqrt(\{x} * \{x} - 1.0))")
    "atanh" => Some("(1.0 / (1.0 - \{x} * \{x}))")
    "exp" => Some(r)
    "expm1" => Some("(\{r} + 1.0)")
    "ln" => Some("(1.0 / \{x})")
    "ln_1p" => Some("(1.0 / (1.0 + \{x}))")
    "log2" => Some("(1.0 / (\{x} * 0.6931471805599453))")
    "log10" => Some("(1.0 / (\{x} * 2.302585092994046))")
    "sqrt" => Some("(0.5 / \{r})")
    "cbrt" => Some("(1.0 / (3.0 * \{r} * \{r}))")
    "abs" => Some("(if \{x} >= 0.0 { 1.0 } else { -1.0 })")
    _ => None // floor, ceil, round, trunc, to_double
  }
}

///|
/// Partials of binary intrinsics w.r.t. (a, b).
fn binary_partials(
  name : String,
  a : String,
  b : String,
  r : String,
) -> (String, String) {
  match name {
    "pow" => ("(\{b} * @math.pow(\{a}, \{b} - 1.0))", "(\{r} * @math.ln(\{a}))")
    "atan2" =>
      // atan2(y = a, x = b)
      (
        "(\{b} / (\{a} * \{a} + \{b} * \{b}))",
        "(-\{a} / (\{a} * \{a} + \{b} * \{b}))",
      )
    _ => ("(\{a} / \{r})", "(\{b} / \{r})") // hypot
  }
}

///|
fn FwdGen::ty(self : FwdGen, e : IExpr) -> Ty {
  ity(self.lf.types, self.fns, e)
}

///|
fn FwdGen::tan_var(self : FwdGen, v : String) -> String? {
  if self.has_tan.contains(v) {
    Some(v + "__d")
  } else {
    None
  }
}

///|
fn FwdGen::bind(self : FwdGen, prefix : String, rhs : String) -> String {
  let n = self.em.fresh(prefix)
  self.em.line("let \{n} = \{rhs}")
  n
}

///|
/// Emit code computing `e` and its tangent; returns (value atom, tangent atom).
fn FwdGen::expr(self : FwdGen, e : IExpr) -> (String, String?) {
  if self.ty(e) != TDouble {
    return (render(e), None)
  }
  match e {
    INum(_) => (render(e), None)
    IVar(v) => (v, self.tan_var(v))
    IIndex(a, i) => {
      let ri = render(i)
      ("\{a}[\{ri}]", self.tan_var(a).map(fn(t) { "\{t}[\{ri}]" }))
    }
    IUn(op, a) => {
      let (va, ta) = self.expr(a)
      let v = self.bind("__v", "(\{op}\{va})")
      (v, ta.map(fn(t) { self.bind("__d", "(-\{t})") }))
    }
    IBin(op, a, b) => {
      let (va, ta) = self.expr(a)
      let (vb, tb) = self.expr(b)
      let v = self.bind("__v", "(\{va} \{op} \{vb})")
      let t = match op {
        "+" => opt_add(ta, tb)
        "-" => opt_sub(ta, tb)
        "*" => opt_add(opt_mul(ta, vb), opt_mul(tb, va))
        "/" => opt_sub(ta, opt_mul(tb, v)).map(fn(n) { "(\{n} / \{vb})" })
        _ => ta // `%`: derivative w.r.t. the dividend only
      }
      (v, t.map(fn(t) { self.bind("__d", t) }))
    }
    IIntr(name, [a]) => {
      let (va, ta) = self.expr(a)
      let v = self.bind("__v", intr_call(name, [va]))
      let t = match (ta, unary_partial(name, va, v)) {
        (Some(t), Some(p)) => Some(self.bind("__d", "(\{t} * \{p})"))
        _ => None
      }
      (v, t)
    }
    IIntr(name, [a, b]) => {
      let (va, ta) = self.expr(a)
      let (vb, tb) = self.expr(b)
      let v = self.bind("__v", intr_call(name, [va, vb]))
      let (pa, pb) = binary_partials(name, va, vb, v)
      let t = opt_add(opt_mul(ta, pa), opt_mul(tb, pb))
      (v, t.map(fn(t) { self.bind("__d", t) }))
    }
    IIntr(_, _) => (render(e), None)
    ICall(f, args) => {
      self.callees.insert(f)
      let d = self.fns.get(f).unwrap()
      let parts = []
      for i, arg in args {
        let pty = d.params[i].1
        if pty.is_array() {
          let a = render(arg)
          parts.push(a)
          let ta = match arg {
            IVar(x) => self.tan_var(x)
            _ => None
          }
          parts.push(ta.unwrap_or(zeros_like(pty, a)))
        } else {
          let (va, ta) = self.expr(arg)
          parts.push(va)
          parts.push(ta.unwrap_or("0.0"))
        }
      }
      let v = self.em.fresh("__v")
      let t = self.em.fresh("__d")
      self.em.line(
        "let (\{v}, \{t}) = \{fwd_helper_name(f)}(\{parts.join(", ")})",
      )
      (v, Some(t))
    }
    IBool(_) => (render(e), None)
  }
}

///|
fn FwdGen::stmts(self : FwdGen, ss : Array[IStmt]) -> Unit {
  for s in ss {
    self.stmt(s)
  }
}

///|
fn FwdGen::stmt(self : FwdGen, s : IStmt) -> Unit {
  match s {
    IAssign(v, e) =>
      if self.lf.types.get(v) == Some(TDouble) {
        let (val, tan) = self.expr(e)
        self.em.line("\{v}__d = \{tan.unwrap_or("0.0")}")
        self.em.line("\{v} = \{val}")
      } else {
        self.em.line("\{v} = \{render(e)}")
      }
    IStore(a, i, e) => {
      let k = self.bind("__k", render(i))
      let (val, tan) = self.expr(e)
      if self.tan_var(a) is Some(ta) {
        self.em.line("\{ta}[\{k}] = \{tan.unwrap_or("0.0")}")
      }
      self.em.line("\{a}[\{k}] = \{val}")
    }
    IIf(c, t, e) => {
      self.em.open("if \{render(c)} {")
      self.stmts(t)
      if e.length() > 0 {
        self.em.close("} else {")
        self.em.indent += 1
        self.stmts(e)
      }
      self.em.close("}")
    }
    IWhile(c, b) => {
      self.em.open("while \{render(c)} {")
      self.stmts(b)
      self.em.close("}")
    }
    IAlloc(a, n, init) => {
      let ty = self.lf.types.get(a).unwrap()
      let k = self.bind("__k", render(n))
      self.em.line("\{a} = \{alloc_expr(ty, k, render(init))}")
      if self.tan_var(a) is Some(ta) {
        self.em.line("\{ta} = \{alloc_expr(ty, k, "0.0")}")
      }
    }
  }
}

///|
fn fwd_helper_name(f : String) -> String {
  "__ad_fwd_" + f
}

///|
/// Generate a forward-mode derivative of `lf`.
/// `acts` holds one activity per parameter (`Const` / `Dual`) and `ret_act` the
/// return activity (`Const` / `Dual` / `DualOnly`, ignored for Unit).
fn gen_forward(
  lf : LFn,
  fns : Map[String, FnDecl],
  name : String,
  vis : String,
  acts : Array[String],
  ret_act : String,
  callees : Set[String],
) -> String raise ParseError {
  let d = lf.decl
  let g : FwdGen = { lf, fns, em: Emitter::new(), has_tan: Set([]), callees, }
  let params = []
  for i, p in d.params {
    let (pn, pty) = p
    params.push("\{pn} : \{pty.to_moonbit()}")
    match acts[i] {
      "Const" => ()
      "Dual" =>
        if pty == TDouble || is_double_array(pty) {
          g.has_tan.insert(pn)
          params.push("\{pn}__d : \{pty.to_moonbit()}")
        } else {
          raise ParseError(
            "fn `\{d.name}`: `Dual` is not valid for parameter `\{pn} : \{pty.to_moonbit()}`",
          )
        }
      a =>
        raise ParseError(
          "fn `\{d.name}`: activity `\{a}` is not valid in forward mode (use Const or Dual)",
        )
    }
  }
  for l in lf.locals {
    if l.1 == TDouble || is_double_array(l.1) {
      g.has_tan.insert(l.0)
    }
  }
  // body
  for l in lf.locals {
    g.em.line("let mut \{l.0} : \{l.1.to_moonbit()} = \{default_value(l.1)}")
    if g.has_tan.contains(l.0) {
      g.em.line(
        "let mut \{l.0}__d : \{l.1.to_moonbit()} = \{default_value(l.1)}",
      )
    }
  }
  g.stmts(lf.body)
  let (ret_ty, ret_expr) = match lf.ret_var {
    None => ("Unit", None)
    Some(r) =>
      match ret_act {
        "Const" => ("Double", Some(r))
        "Dual" => ("(Double, Double)", Some("(\{r}, \{r}__d)"))
        "DualOnly" => ("Double", Some("\{r}__d"))
        a =>
          raise ParseError(
            "fn `\{d.name}`: return activity `\{a}` is not valid in forward mode (use Const, Dual or DualOnly)",
          )
      }
  }
  if ret_expr is Some(r) {
    g.em.line(r)
  }
  let head = "\{vis}fn \{name}(\{params.join(", ")}) -> \{ret_ty} {"
  head + "\n" + g.em.to_string() + "\n}"
}

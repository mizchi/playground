///|
priv struct RevGen {
  lf : LFn
  fns : Map[String, FnDecl]
  written : Map[String, Set[String]] // fn -> array params it writes
  em : Emitter
  has_adj : Set[String]
  callees : Set[String]
  mut used_sd : Bool
  mut used_si : Bool
  mut used_sb : Bool
  mut cache : Map[String, String]
}

///|
fn RevGen::ty(self : RevGen, e : IExpr) -> Ty {
  ity(self.lf.types, self.fns, e)
}

///|
fn RevGen::bind(self : RevGen, prefix : String, rhs : String) -> String {
  let n = self.em.fresh(prefix)
  self.em.line("let \{n} = \{rhs}")
  n
}

///|
fn RevGen::stack(self : RevGen, t : Ty) -> String {
  match t {
    TDouble => {
      self.used_sd = true
      "__sd"
    }
    TBool => {
      self.used_sb = true
      "__sb"
    }
    _ => {
      self.used_si = true
      "__si"
    }
  }
}

///|
fn RevGen::active(self : RevGen, e : IExpr) -> Bool {
  match e {
    IVar(v) => self.lf.types.get(v) == Some(TDouble) && self.has_adj.contains(v)
    IIndex(a, _) =>
      self.has_adj.contains(a) && is_double_array(self.lf.types.get(a).unwrap())
    IBin(_, a, b) => self.active(a) || self.active(b)
    IUn(_, a) => self.active(a)
    IIntr("to_double" | "length", _) => false
    IIntr(_, args) | ICall(_, args) => args.iter().any(fn(a) { self.active(a) })
    INum(_) | IBool(_) => false
  }
}

///|
/// Primal value of `e` (in the current, restored state) as an atom.
fn RevGen::val(self : RevGen, e : IExpr) -> String {
  match e {
    INum(_) | IBool(_) | IVar(_) | IIndex(_, _) => render(e)
    _ if self.ty(e) != TDouble => render(e)
    _ => {
      let key = render(e)
      if self.cache.get(key) is Some(t) {
        return t
      }
      let rhs = match e {
        IBin(op, a, b) => "(\{self.val(a)} \{op} \{self.val(b)})"
        IUn(op, a) => "(\{op}\{self.val(a)})"
        IIntr(name, args) => intr_call(name, args.map(fn(a) { self.val(a) }))
        ICall(f, args) => "\{f}(\{args.map(fn(a) { self.val(a) }).join(", ")})"
        _ => key
      }
      let t = self.bind("__v", rhs)
      self.cache.set(key, t)
      t
    }
  }
}

///|
let needs_result : Array[String] = [
  "tan", "tanh", "exp", "expm1", "sqrt", "cbrt",
]

///|
/// Accumulate `g * de/dx` into the adjoint of every active leaf x of `e`.
fn RevGen::bp(self : RevGen, e : IExpr, g : String) -> Unit raise ParseError {
  if !self.active(e) {
    return
  }
  match e {
    IVar(v) => self.em.line("\{v}__b += \{g}")
    IIndex(a, i) => self.em.line("\{a}__b[\{render(i)}] += \{g}")
    IUn(_, a) => self.bp(a, self.bind("__g", "(-\{g})"))
    IBin(op, a, b) =>
      match op {
        "+" => {
          self.bp(a, g)
          self.bp(b, g)
        }
        "-" => {
          self.bp(a, g)
          if self.active(b) {
            self.bp(b, self.bind("__g", "(-\{g})"))
          }
        }
        "*" => {
          if self.active(a) {
            self.bp(a, self.bind("__g", "(\{g} * \{self.val(b)})"))
          }
          if self.active(b) {
            self.bp(b, self.bind("__g", "(\{g} * \{self.val(a)})"))
          }
        }
        "/" => {
          if self.active(a) {
            self.bp(a, self.bind("__g", "(\{g} / \{self.val(b)})"))
          }
          if self.active(b) {
            let r = self.val(e)
            self.bp(b, self.bind("__g", "(-(\{g} * \{r}) / \{self.val(b)})"))
          }
        }
        _ => self.bp(a, g)
      }
    IIntr(name, [a]) => {
      let x = self.val(a)
      let r = if needs_result.contains(name) { self.val(e) } else { "" }
      if unary_partial(name, x, r) is Some(p) {
        self.bp(a, self.bind("__g", "(\{g} * \{p})"))
      }
    }
    IIntr(name, [a, b]) => {
      let va = self.val(a)
      let vb = self.val(b)
      let need_r = name == "hypot" || (name == "pow" && self.active(b))
      let r = if need_r { self.val(e) } else { "" }
      let (pa, pb) = binary_partials(name, va, vb, r)
      if self.active(a) {
        self.bp(a, self.bind("__g", "(\{g} * \{pa})"))
      }
      if self.active(b) {
        self.bp(b, self.bind("__g", "(\{g} * \{pb})"))
      }
    }
    IIntr(_, _) => ()
    ICall(f, args) => {
      if self.written.get(f) is Some(w) && w.length() > 0 {
        raise ParseError(
          "fn `\{self.lf.decl.name}`: reverse mode cannot call `\{f}` because it writes to its array arguments",
        )
      }
      self.callees.insert(f)
      let d = self.fns.get(f).unwrap()
      let parts = []
      let outs = ["_"]
      let pending = []
      for i, arg in args {
        let pty = d.params[i].1
        if pty.is_array() {
          let a = render(arg)
          parts.push(a)
          let adj = match arg {
            IVar(x) if self.has_adj.contains(x) => "\{x}__b"
            _ => zeros_like(pty, a)
          }
          parts.push(adj)
        } else {
          parts.push(self.val(arg))
          if self.active(arg) {
            let gi = self.em.fresh("__g")
            outs.push(gi)
            pending.push((arg, gi))
          } else {
            outs.push("_")
          }
        }
      }
      parts.push(g)
      let lhs = if outs.length() == 1 {
        "_"
      } else {
        "(" + outs.join(", ") + ")"
      }
      self.em.line("let \{lhs} = \{rev_helper_name(f)}(\{parts.join(", ")})")
      for p in pending {
        self.bp(p.0, p.1)
      }
    }
    _ => ()
  }
}

///|
fn RevGen::fwd_sweep(self : RevGen, ss : Array[IStmt]) -> Unit {
  for s in ss {
    match s {
      IAssign(v, e) => {
        if self.lf.saved.contains(v) {
          let st = self.stack(self.lf.types.get(v).unwrap())
          self.em.line("\{st}.push(\{v})")
        }
        self.em.line("\{v} = \{render(e)}")
      }
      IStore(a, i, e) => {
        let elem = match self.lf.types.get(a) {
          Some(TArray(t)) | Some(TFixedArray(t)) => t
          _ => TDouble
        }
        let k = self.bind("__k", render(i))
        self.em.line("\{self.stack(elem)}.push(\{a}[\{k}])")
        self.em.line("\{a}[\{k}] = \{render(e)}")
      }
      IIf(c, t, e) => {
        let st = self.stack(TBool)
        self.em.open("if \{render(c)} {")
        self.fwd_sweep(t)
        self.em.line("\{st}.push(true)")
        self.em.close("} else {")
        self.em.indent += 1
        self.fwd_sweep(e)
        self.em.line("\{st}.push(false)")
        self.em.close("}")
      }
      IWhile(c, b) => {
        let n = self.em.fresh("__n")
        self.em.line("let mut \{n} = 0")
        self.em.open("while \{render(c)} {")
        self.fwd_sweep(b)
        self.em.line("\{n} = \{n} + 1")
        self.em.close("}")
        self.em.line("\{self.stack(TInt)}.push(\{n})")
      }
      IAlloc(a, n, init) => {
        let ty = self.lf.types.get(a).unwrap()
        let k = self.bind("__k", render(n))
        self.em.line("\{a} = \{alloc_expr(ty, k, render(init))}")
        if self.has_adj.contains(a) {
          self.em.line("\{a}__b = \{alloc_expr(ty, k, "0.0")}")
        }
      }
    }
  }
}

///|
fn RevGen::rev_sweep(self : RevGen, ss : Array[IStmt]) -> Unit raise ParseError {
  for idx = ss.length() - 1; idx >= 0; idx = idx - 1 {
    self.cache = Map([])
    match ss[idx] {
      IAssign(v, e) => {
        let t = self.lf.types.get(v).unwrap()
        if t == TDouble {
          let g = if self.active(e) {
            Some(self.bind("__g", "\{v}__b"))
          } else {
            None
          }
          self.em.line("\{v}__b = 0.0")
          if self.lf.saved.contains(v) {
            self.em.line("\{v} = \{self.stack(t)}.pop().unwrap()")
          }
          if g is Some(g) {
            self.bp(e, g)
          }
        } else if self.lf.saved.contains(v) {
          self.em.line("\{v} = \{self.stack(t)}.pop().unwrap()")
        }
      }
      IStore(a, i, e) => {
        let elem = match self.lf.types.get(a) {
          Some(TArray(t)) | Some(TFixedArray(t)) => t
          _ => TDouble
        }
        let k = self.bind("__k", render(i))
        let adj = self.has_adj.contains(a) && elem == TDouble
        let g = if adj && self.active(e) {
          Some(self.bind("__g", "\{a}__b[\{k}]"))
        } else {
          None
        }
        if adj {
          self.em.line("\{a}__b[\{k}] = 0.0")
        }
        self.em.line("\{a}[\{k}] = \{self.stack(elem)}.pop().unwrap()")
        if g is Some(g) {
          self.bp(e, g)
        }
      }
      IIf(_, t, e) => {
        self.em.open("if \{self.stack(TBool)}.pop().unwrap() {")
        self.rev_sweep(t)
        self.em.close("} else {")
        self.em.indent += 1
        self.rev_sweep(e)
        self.em.close("}")
      }
      IWhile(_, b) => {
        let n = self.bind("__n", "\{self.stack(TInt)}.pop().unwrap()")
        self.em.open("for _ in 0..<\{n} {")
        self.rev_sweep(b)
        self.em.close("}")
      }
      IAlloc(_, _, _) => ()
    }
  }
}

///|
fn rev_helper_name(f : String) -> String {
  "__ad_rev_" + f
}

///|
/// Generate a reverse-mode derivative of `lf`.
/// Parameter activities: Double -> `Const` / `Active`, arrays -> `Const` /
/// `Duplicated`. Return activity: `Const` / `Active` / `ActiveOnly`.
fn gen_reverse(
  lf : LFn,
  fns : Map[String, FnDecl],
  written : Map[String, Set[String]],
  name : String,
  vis : String,
  acts : Array[String],
  ret_act : String,
  callees : Set[String],
) -> String raise ParseError {
  let d = lf.decl
  let g : RevGen = {
    lf,
    fns,
    written,
    em: Emitter::new(),
    has_adj: Set([]),
    callees,
    used_sd: false,
    used_si: false,
    used_sb: false,
    cache: Map([]),
  }
  let params = []
  let grads = []
  for i, p in d.params {
    let (pn, pty) = p
    params.push("\{pn} : \{pty.to_moonbit()}")
    match (acts[i], pty) {
      ("Const", TDouble) => g.has_adj.insert(pn)
      ("Const", _) => ()
      ("Active", TDouble) => {
        g.has_adj.insert(pn)
        grads.push("\{pn}__b")
      }
      ("Duplicated", t) if is_double_array(t) => {
        g.has_adj.insert(pn)
        params.push("\{pn}__b : \{pty.to_moonbit()}")
      }
      (a, t) =>
        raise ParseError(
          "fn `\{d.name}`: activity `\{a}` is not valid for parameter `\{pn} : \{t.to_moonbit()}` in reverse mode",
        )
    }
  }
  for l in lf.locals {
    if l.1 == TDouble || is_double_array(l.1) {
      g.has_adj.insert(l.0)
    }
  }
  // forward sweep, then reverse sweep
  g.fwd_sweep(lf.body)
  let outs = []
  match lf.ret_var {
    Some(r) =>
      match ret_act {
        "Active" | "ActiveOnly" => {
          params.push("__seed : Double")
          g.em.line("\{r}__b = __seed")
          if ret_act == "Active" {
            outs.push(r)
          }
        }
        "Const" => outs.push(r)
        a =>
          raise ParseError(
            "fn `\{d.name}`: return activity `\{a}` is not valid in reverse mode (use Const, Active or ActiveOnly)",
          )
      }
    None => ()
  }
  // the reverse sweep rewinds array writes; keep the primal results of written
  // array parameters so callers observe the same side effects as `f` itself
  let finals = []
  for p in d.params {
    if lf.written_params.contains(p.0) {
      let fin = g.bind("__final", "\{p.0}.copy()")
      finals.push((p.0, fin))
    }
  }
  g.rev_sweep(lf.body)
  for pf in finals {
    g.em.open("for __i in 0..<\{pf.0}.length() {")
    g.em.line("\{pf.0}[__i] = \{pf.1}[__i]")
    g.em.close("}")
  }
  for x in grads {
    outs.push(x)
  }
  if outs.length() > 0 {
    g.em.line(tuple_of(outs))
  }
  // declarations
  let decl = Emitter::new()
  for p in d.params {
    if p.1 == TDouble {
      decl.line("let mut \{p.0}__b = 0.0")
    }
  }
  for l in lf.locals {
    decl.line("let mut \{l.0} : \{l.1.to_moonbit()} = \{default_value(l.1)}")
    if g.has_adj.contains(l.0) {
      decl.line(
        "let mut \{l.0}__b : \{l.1.to_moonbit()} = \{default_value(l.1)}",
      )
    }
  }
  if g.used_sd {
    decl.line("let __sd : Array[Double] = []")
  }
  if g.used_si {
    decl.line("let __si : Array[Int] = []")
  }
  if g.used_sb {
    decl.line("let __sb : Array[Bool] = []")
  }
  let head = "\{vis}fn \{name}(\{params.join(", ")}) -> \{tuple_type(outs.length())} {"
  head + "\n" + decl.to_string() + "\n" + g.em.to_string() + "\n}"
}

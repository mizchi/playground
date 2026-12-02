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
fn expr_reads(e : IExpr, out : Set[String]) -> Unit {
  match e {
    IVar(v) => out.insert(v)
    IIndex(a, i) => {
      out.insert(a)
      expr_reads(i, out)
    }
    IBin(_, a, b) => {
      expr_reads(a, out)
      expr_reads(b, out)
    }
    IUn(_, a) => expr_reads(a, out)
    IIntr(_, args) | ICall(_, args) =>
      for a in args {
        expr_reads(a, out)
      }
    INum(_) | IBool(_) => ()
  }
}

///|
fn stmt_reads(s : IStmt, out : Set[String]) -> Unit {
  match s {
    IAssign(_, e) => expr_reads(e, out)
    IStore(a, i, e) => {
      out.insert(a)
      expr_reads(i, out)
      expr_reads(e, out)
    }
    IIf(c, t, e) => {
      expr_reads(c, out)
      for x in t {
        stmt_reads(x, out)
      }
      for x in e {
        stmt_reads(x, out)
      }
    }
    IWhile(c, b) => {
      expr_reads(c, out)
      for x in b {
        stmt_reads(x, out)
      }
    }
    IAlloc(_, n, init) => {
      expr_reads(n, out)
      expr_reads(init, out)
    }
  }
}

///|
fn stmt_writes(s : IStmt, out : Set[String]) -> Unit {
  match s {
    IAssign(v, _) | IStore(v, _, _) | IAlloc(v, _, _) => out.insert(v)
    IIf(_, t, e) => {
      for x in t {
        stmt_writes(x, out)
      }
      for x in e {
        stmt_writes(x, out)
      }
    }
    IWhile(_, b) =>
      for x in b {
        stmt_writes(x, out)
      }
  }
}

///|
fn has_call(e : IExpr) -> Bool {
  match e {
    ICall(_, _) => true
    IBin(_, a, b) => has_call(a) || has_call(b)
    IUn(_, a) | IIndex(_, a) => has_call(a)
    IIntr(_, args) => args.iter().any(has_call)
    _ => false
  }
}

///|
/// `v = v + c` / `v = v - c` on an Int with a literal `c` is undone by the
/// inverse update instead of being taped.
fn invertible(lf : LFn, s : IStmt) -> String? {
  match s {
    IAssign(v, IBin("+" | "-" as op, IVar(v2), INum(c))) if v == v2 &&
      lf.types.get(v) == Some(TInt) =>
      Some("\{v} = \{v} \{if op == "+" { "-" } else { "+" }} \{c}")
    _ => None
  }
}

///|
/// Single-assignment variables in loops whose value can be recomputed in the
/// reverse sweep instead of being taped: maps the defining statement index to
/// (variable, index of the statement before whose reversal it is recomputed;
/// -1 when the value is never needed).
fn recompute_plan(lf : LFn, ss : Array[IStmt]) -> Map[Int32, (String, Int32)] {
  let plan = Map([])
  let recomputed : Map[String, Int32] = Map([])
  for d, s in ss {
    guard s is IAssign(v, e) else { continue }
    if !lf.saved.contains(v) || lf.assign_count.get(v) != Some(1) || has_call(e) {
      continue
    }
    // last statement (after d) that reads v
    let mut last = -1
    for j in (d + 1)..<ss.length() {
      let r = Set([])
      stmt_reads(ss[j], r)
      if r.contains(v) {
        last = j
      }
    }
    let inputs = Set([])
    expr_reads(e, inputs)
    // an input that is itself recomputed only holds the right value from its
    // own recompute point (before its last use) down to its definition, so it
    // must be recomputed no later than v
    let mut ok = last < 0 ||
      inputs
      .iter()
      .all(fn(u) {
        match recomputed.get(u) {
          Some(ju) => ju >= last
          None => true
        }
      })
    for j in (d + 1)..<(last + 1) {
      if !ok {
        break
      }
      let w = Set([])
      stmt_writes(ss[j], w)
      if w.iter().any(fn(x) { inputs.contains(x) }) {
        ok = false
        break
      }
    }
    if ok {
      plan.set(d, (v, last))
      recomputed.set(v, last)
    }
  }
  plan
}

///|
/// Emit a tape read for type `t`: decrement the read cursor and return the
/// element expression (the tape is never shrunk).
fn RevGen::pop(self : RevGen, t : Ty) -> String {
  let st = self.stack(t)
  let cur = "__p" + st.unsafe_substring(start=3, end=4)
  self.em.line("\{cur} -= 1")
  "\{st}[\{cur}]"
}

///|
fn RevGen::fwd_sweep(self : RevGen, ss : Array[IStmt]) -> Unit {
  let plan = recompute_plan(self.lf, ss)
  for idx, s in ss {
    match s {
      IAssign(v, e) => {
        if self.lf.saved.contains(v) &&
          !plan.contains(idx) &&
          invertible(self.lf, s) is None {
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
  let plan = recompute_plan(self.lf, ss)
  // statement index -> definitions to recompute right before reversing it
  let recompute_before : Map[Int32, Array[Int32]] = Map([])
  for d, p in plan {
    if p.1 >= 0 {
      match recompute_before.get(p.1) {
        Some(xs) => xs.push(d)
        None => recompute_before.set(p.1, [d])
      }
    }
  }
  for idx = ss.length() - 1; idx >= 0; idx = idx - 1 {
    self.cache = Map([])
    if recompute_before.get(idx) is Some(defs) {
      // definitions are independent of each other's later writes; emit in
      // program order so that one may use another
      defs.sort()
      for d in defs {
        guard ss[d] is IAssign(v, e) else { continue }
        self.em.line("\{v} = \{render(e)}")
      }
    }
    let restore = !plan.contains(idx)
    match ss[idx] {
      IAssign(v, e) => {
        let t = self.lf.types.get(v).unwrap()
        let inv = invertible(self.lf, ss[idx])
        if t == TDouble {
          let g = if self.active(e) {
            Some(self.bind("__g", "\{v}__b"))
          } else {
            None
          }
          self.em.line("\{v}__b = 0.0")
          if self.lf.saved.contains(v) && restore {
            let src = self.pop(t)
            self.em.line("\{v} = \{src}")
          }
          if g is Some(g) {
            self.bp(e, g)
          }
        } else if inv is Some(undo) {
          self.em.line(undo)
        } else if self.lf.saved.contains(v) && restore {
          let src = self.pop(t)
          self.em.line("\{v} = \{src}")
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
        let src = self.pop(elem)
        self.em.line("\{a}[\{k}] = \{src}")
        if g is Some(g) {
          self.bp(e, g)
        }
      }
      IIf(_, t, e) => {
        let src = self.pop(TBool)
        self.em.open("if \{src} {")
        self.rev_sweep(t)
        self.em.close("} else {")
        self.em.indent += 1
        self.rev_sweep(e)
        self.em.close("}")
      }
      IWhile(_, b) => {
        let src = self.pop(TInt)
        let n = self.bind("__n", src)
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
  let cursor_at = g.em.lines.length()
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
  let cursors = []
  for
    st in [
      ("d", g.used_sd, "Double"),
      ("i", g.used_si, "Int"),
      ("b", g.used_sb, "Bool"),
    ] {
    if st.1 {
      decl.line("let __s\{st.0} : Array[\{st.2}] = []")
      cursors.push("  let mut __p\{st.0} = __s\{st.0}.length()")
    }
  }
  // read cursors start at the end of each tape, right before the reverse sweep
  for c in cursors.rev() {
    g.em.lines.insert(cursor_at, c)
  }
  let head = "\{vis}fn \{name}(\{params.join(", ")}) -> \{tuple_type(outs.length())} {"
  head + "\n" + decl.to_string() + "\n" + g.em.to_string() + "\n}"
}

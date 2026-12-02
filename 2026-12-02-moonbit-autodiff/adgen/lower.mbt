///|
priv struct Lowerer {
  sigs : Map[String, Sig] // callable differentiable functions
  plain : Set[String] // known but non-differentiable source functions
  decl : FnDecl
  scopes : Array[Map[String, String]] // source name -> unique name
  types : Map[String, Ty]
  locals : Array[(String, Ty)]
  used_names : Set[String]
  mut loop_depth : Int32
  assign_count : Map[String, Int32]
  assigned_in_loop : Set[String]
  /// types of block-local `let`s seen while computing type hints
  hint_scopes : Array[Map[String, Ty]]
}

///|
fn Lowerer::err(self : Lowerer, msg : String) -> ParseError {
  ParseError("in fn `\{self.decl.name}` (line \{self.decl.line}): \{msg}")
}

///|
fn Lowerer::lookup(self : Lowerer, name : String) -> String raise ParseError {
  for i = self.scopes.length() - 1; i >= 0; i = i - 1 {
    if self.scopes[i].get(name) is Some(u) {
      return u
    }
  }
  raise self.err("unknown variable `\{name}`")
}

///|
fn Lowerer::fresh(self : Lowerer, base : String, ty : Ty) -> String {
  let mut name = base
  let mut k = 1
  while self.used_names.contains(name) {
    name = "\{base}__\{k}"
    k += 1
  }
  self.used_names.insert(name)
  self.types.set(name, ty)
  self.locals.push((name, ty))
  name
}

///|
fn Lowerer::bind(
  self : Lowerer,
  src : String,
  ty : Ty,
) -> String raise ParseError {
  if src.contains("__") {
    raise self.err("identifiers containing `__` are reserved (`\{src}`)")
  }
  let u = self.fresh(src, ty)
  self.scopes[self.scopes.length() - 1].set(src, u)
  u
}

///|
fn Lowerer::note_assign(self : Lowerer, u : String) -> Unit {
  self.assign_count.set(u, self.assign_count.get(u).unwrap_or(0) + 1)
  if self.loop_depth > 0 {
    self.assigned_in_loop.insert(u)
  }
}

///|
fn Lowerer::ty_of_var(self : Lowerer, name : String) -> Ty? {
  for i = self.hint_scopes.length() - 1; i >= 0; i = i - 1 {
    if self.hint_scopes[i].get(name) is Some(t) {
      return Some(t)
    }
  }
  for i = self.scopes.length() - 1; i >= 0; i = i - 1 {
    if self.scopes[i].get(name) is Some(u) {
      return self.types.get(u)
    }
  }
  None
}

///|
/// Best-effort type of a source expression; `None` for flexible integer literals.
fn Lowerer::hint(self : Lowerer, e : Expr) -> Ty? {
  match e {
    Num(_, true) => Some(TDouble)
    Num(_, false) => None
    BoolLit(_) => Some(TBool)
    Var(x) => self.ty_of_var(x)
    Bin(op, a, b) =>
      if is_arith(op) {
        match self.hint(a) {
          Some(t) => Some(t)
          None => self.hint(b)
        }
      } else {
        Some(TBool)
      }
    Un("!", _) => Some(TBool)
    Un(_, a) => self.hint(a)
    Call(f, _) =>
      if f.has_prefix("@math.") || f == "Double::from_int" {
        Some(TDouble)
      } else {
        match self.sigs.get(f) {
          Some({ rets: [t], .. }) => Some(t)
          _ => None
        }
      }
    Method(_, "length", _) => Some(TInt)
    Method(_, _, _) => Some(TDouble)
    Index(a, _) =>
      match self.hint(a) {
        Some(TArray(t)) | Some(TFixedArray(t)) => Some(t)
        _ => None
      }
    If(_, t, el) =>
      match self.hint_block(t) {
        Some(TUnit) | None =>
          match el {
            Some(b) => self.hint_block(b)
            None => None
          }
        ty => ty
      }
    BlockE(b) => self.hint_block(b)
    Tuple(es) => {
      let ts = []
      for x in es {
        match self.hint(x) {
          Some(t) => ts.push(t)
          None => return None
        }
      }
      Some(TTuple(ts))
    }
  }
}

///|
/// Type of a block's result, taking the block's own `let`s into account.
fn Lowerer::hint_block(self : Lowerer, b : Block) -> Ty? {
  guard b.tail is Some(x) else { return Some(TUnit) }
  self.hint_scopes.push(Map([]))
  for st in b.stmts {
    if st is Let(name, _, ann, v) {
      let ty = match ann {
        Some(t) => Some(t)
        None => self.hint(v)
      }
      self.hint_scopes[self.hint_scopes.length() - 1].set(
        name,
        ty.unwrap_or(TInt),
      )
    }
  }
  let r = self.hint(x)
  self.hint_scopes.pop() |> ignore
  r
}

///|
fn double_lit(s : String) -> String {
  if s.contains(".") || s.contains("e") || s.contains("E") {
    s
  } else {
    s + ".0"
  }
}

///|
fn Lowerer::lower_expr(
  self : Lowerer,
  e : Expr,
  expected : Ty,
  out : Array[IStmt],
) -> IExpr raise ParseError {
  match e {
    Num(s, is_float) =>
      if is_float || expected == TDouble {
        INum(double_lit(s))
      } else {
        INum(s)
      }
    BoolLit(b) => IBool(b)
    Var(x) => IVar(self.lookup(x))
    Bin(op, a, b) =>
      if is_arith(op) {
        let t = match self.hint(e) {
          Some(t) => t
          None => expected
        }
        IBin(op, self.lower_expr(a, t, out), self.lower_expr(b, t, out))
      } else if op == "&&" || op == "||" {
        IBin(op, self.lower_expr(a, TBool, out), self.lower_expr(b, TBool, out))
      } else {
        let t = match self.hint(a) {
          Some(t) => t
          None =>
            match self.hint(b) {
              Some(t) => t
              None => TInt
            }
        }
        IBin(op, self.lower_expr(a, t, out), self.lower_expr(b, t, out))
      }
    Un(op, a) => IUn(op, self.lower_expr(a, expected, out))
    Call(f, args) => self.lower_call(f, args, out)
    Method(recv, m, args) =>
      match (m, args) {
        ("sqrt" | "abs", []) => IIntr(m, [self.lower_expr(recv, TDouble, out)])
        ("pow", [b]) =>
          IIntr("pow", [
            self.lower_expr(recv, TDouble, out),
            self.lower_expr(b, TDouble, out),
          ])
        ("to_double", []) =>
          IIntr("to_double", [self.lower_expr(recv, TInt, out)])
        ("length", []) =>
          match recv {
            Var(a) => IIntr("length", [IVar(self.lookup(a))])
            _ => raise self.err("`.length()` is only supported on variables")
          }
        _ => raise self.err("unsupported method `.\{m}()`")
      }
    Index(arr, idx) =>
      match arr {
        Var(a) => {
          let u = self.lookup(a)
          IIndex(u, self.lower_expr(idx, TInt, out))
        }
        _ => raise self.err("indexing is only supported on variables")
      }
    If(c, t, el) => {
      let ty = match self.hint(e) {
        Some(TUnit) | None => expected
        Some(ty) => ty
      }
      let tmp = self.fresh("__if", ty)
      let cond = self.lower_expr(c, TBool, out)
      let then_ = self.lower_block(t, [tmp])
      let else_ = match el {
        Some(b) => self.lower_block(b, [tmp])
        None => raise self.err("`if` used as a value needs an `else`")
      }
      out.push(IIf(cond, then_, else_))
      IVar(tmp)
    }
    BlockE(b) => {
      let ty = match self.hint(e) {
        Some(ty) => ty
        None => expected
      }
      let tmp = self.fresh("__blk", ty)
      let stmts = self.lower_block(b, [tmp])
      for s in stmts {
        out.push(s)
      }
      IVar(tmp)
    }
    Tuple(_) =>
      raise self.err(
        "tuples are only supported as the result of a function or in `let (a, b) = f(..)`",
      )
  }
}

///|
fn Lowerer::lower_call(
  self : Lowerer,
  f : String,
  args : Array[Expr],
  out : Array[IStmt],
) -> IExpr raise ParseError {
  if f.has_prefix("@math.") {
    let name = f.unsafe_substring(start=6, end=f.length())
    if math_unary.contains(name) && args.length() == 1 {
      return IIntr(name, [self.lower_expr(args[0], TDouble, out)])
    }
    if math_binary.contains(name) && args.length() == 2 {
      return IIntr(name, [
        self.lower_expr(args[0], TDouble, out),
        self.lower_expr(args[1], TDouble, out),
      ])
    }
    raise self.err("unsupported math function `\{f}`")
  }
  match (f, args) {
    ("Double::from_int", [a]) =>
      return IIntr("to_double", [self.lower_expr(a, TInt, out)])
    ("Double::sqrt" | "Double::abs", [a]) =>
      return IIntr(f.unsafe_substring(start=8, end=f.length()), [
        self.lower_expr(a, TDouble, out),
      ])
    _ => ()
  }
  let (iargs, sig) = self.lower_call_args(f, args, out)
  if sig.rets is [t] && t != TUnit {
    let tmp = self.fresh("__call", t)
    self.note_assign(tmp)
    out.push(ICallS([Some(tmp)], f, iargs))
    IVar(tmp)
  } else {
    raise self.err(
      "`\{f}` returns \{sig.rets.length()} values; use `let (..) = \{f}(..)`",
    )
  }
}

///|
fn Lowerer::lower_call_args(
  self : Lowerer,
  f : String,
  args : Array[Expr],
  out : Array[IStmt],
) -> (Array[IExpr], Sig) raise ParseError {
  let sig = match self.sigs.get(f) {
    Some(sig) => sig
    None =>
      if self.plain.contains(f) {
        raise self.err(
          "`\{f}` is not differentiable; annotate it with `#autodiff.differentiable`",
        )
      } else {
        raise self.err("call to unknown function `\{f}`")
      }
  }
  if sig.params.length() != args.length() {
    raise self.err("arity mismatch calling `\{f}`")
  }
  let iargs = []
  for i, a in args {
    let pty = sig.params[i]
    if pty.is_array() {
      match a {
        Var(x) => iargs.push(IVar(self.lookup(x)))
        _ => raise self.err("array arguments must be variables")
      }
    } else {
      iargs.push(self.lower_expr(a, pty, out))
    }
  }
  (iargs, sig)
}

///|
fn desugar_op(op : String, lhs : Expr, rhs : Expr) -> Expr {
  match op {
    "=" => rhs
    _ => Bin(op.unsafe_substring(start=0, end=1), lhs, rhs)
  }
}

///|
fn Lowerer::lower_stmt(
  self : Lowerer,
  s : Stmt,
  out : Array[IStmt],
) -> Unit raise ParseError {
  match s {
    Let(
      name,
      _,
      ann,
      Call("Array::make" | "FixedArray::make" as ctor, [n, init]),
    ) => {
      let elem = match ann {
        Some(TArray(t)) | Some(TFixedArray(t)) => t
        _ =>
          match self.hint(init) {
            Some(t) => t
            None => TInt
          }
      }
      if self.loop_depth > 0 {
        raise self.err("array allocation inside loops is not supported")
      }
      let ty = if ctor == "Array::make" {
        TArray(elem)
      } else {
        TFixedArray(elem)
      }
      let len = self.lower_expr(n, TInt, out)
      let iv = self.lower_expr(init, elem, out)
      let u = self.bind(name, ty)
      self.note_assign(u)
      out.push(IAlloc(u, len, iv))
    }
    LetTuple(pats, Call(f, args)) => {
      let (iargs, sig) = self.lower_call_args(f, args, out)
      if sig.rets.length() != pats.length() {
        raise self.err(
          "`\{f}` returns \{sig.rets.length()} values but the pattern has \{pats.length()}",
        )
      }
      let outs = []
      for i, p in pats {
        match p {
          None => outs.push(None)
          Some(name) => {
            let u = self.bind(name, sig.rets[i])
            self.note_assign(u)
            outs.push(Some(u))
          }
        }
      }
      out.push(ICallS(outs, f, iargs))
    }
    LetTuple(_, _) => raise self.err("tuple patterns must bind a function call")
    Let("_", _, _, Call(f, args)) if self.sigs.contains(f) => {
      let (iargs, sig) = self.lower_call_args(f, args, out)
      out.push(ICallS(sig.rets.map(fn(_) { None }), f, iargs))
    }
    Let(name, _, ann, value) => {
      let ty = match ann {
        Some(t) => t
        None =>
          match self.hint(value) {
            Some(t) => t
            None => TInt
          }
      }
      if ty.is_array() {
        raise self.err(
          "array aliasing (`let \{name} = <array>`) is not supported",
        )
      }
      let iv = self.lower_expr(value, ty, out)
      let u = self.bind(name, ty)
      self.note_assign(u)
      out.push(IAssign(u, iv))
    }
    Assign(name, op, value) => {
      let u = self.lookup(name)
      let ty = self.types.get(u).unwrap()
      let iv = self.lower_expr(desugar_op(op, Var(name), value), ty, out)
      self.note_assign(u)
      out.push(IAssign(u, iv))
    }
    IndexAssign(name, idx, op, value) => {
      let u = self.lookup(name)
      let elem = match self.types.get(u) {
        Some(TArray(t)) | Some(TFixedArray(t)) => t
        _ => raise self.err("`\{name}` is not an array")
      }
      let ii = self.lower_expr(idx, TInt, out)
      let iv = self.lower_expr(
        desugar_op(op, Index(Var(name), idx), value),
        elem,
        out,
      )
      out.push(IStore(u, ii, iv))
    }
    ExprS(If(c, t, el)) => {
      let cond = self.lower_expr(c, TBool, out)
      let then_ = self.lower_block(t, [])
      let else_ = match el {
        Some(b) => self.lower_block(b, [])
        None => []
      }
      out.push(IIf(cond, then_, else_))
    }
    ExprS(BlockE(b)) =>
      for st in self.lower_block(b, []) {
        out.push(st)
      }
    ExprS(Call(f, args)) if self.sigs.get(f) is Some({ rets: [], .. }) => {
      let (iargs, _) = self.lower_call_args(f, args, out)
      out.push(ICallS([], f, iargs))
    }
    ExprS(_) => raise self.err("unsupported expression statement")
    While(c, body) => {
      let pre = []
      let cond = self.lower_expr(c, TBool, pre)
      if pre.length() > 0 {
        raise self.err("loop conditions must be simple expressions")
      }
      self.loop_depth += 1
      let b = self.lower_block(body, [])
      self.loop_depth -= 1
      out.push(IWhile(cond, b))
    }
    ForRange(v, lo, hi, inclusive, body) => {
      let ilo = self.lower_expr(lo, TInt, out)
      let ihi = self.lower_expr(hi, TInt, out)
      let hi_var = self.fresh("__hi", TInt)
      self.note_assign(hi_var)
      out.push(IAssign(hi_var, ihi))
      self.scopes.push(Map([]))
      let u = self.bind(v, TInt)
      self.note_assign(u)
      out.push(IAssign(u, ilo))
      self.loop_depth += 1
      let b = self.lower_block(body, [])
      self.note_assign(u)
      b.push(IAssign(u, IBin("+", IVar(u), INum("1"))))
      self.loop_depth -= 1
      self.scopes.pop() |> ignore
      out.push(
        IWhile(
          IBin(if inclusive { "<=" } else { "<" }, IVar(u), IVar(hi_var)),
          b,
        ),
      )
    }
    ForC(v, init, cond, upd, body) => {
      let iinit = self.lower_expr(init, TInt, out)
      self.scopes.push(Map([]))
      let u = self.bind(v, TInt)
      self.note_assign(u)
      out.push(IAssign(u, iinit))
      let pre = []
      let icond = self.lower_expr(cond, TBool, pre)
      if pre.length() > 0 {
        raise self.err("loop conditions must be simple expressions")
      }
      self.loop_depth += 1
      let b = self.lower_block(body, [])
      if upd is Some(us) {
        self.lower_stmt(us, b)
      }
      self.loop_depth -= 1
      self.scopes.pop() |> ignore
      out.push(IWhile(icond, b))
    }
    Return(_) =>
      raise self.err("`return` is only supported as the last statement")
  }
}

///|
fn Lowerer::lower_block(
  self : Lowerer,
  b : Block,
  into : Array[String],
) -> Array[IStmt] raise ParseError {
  self.scopes.push(Map([]))
  let out = []
  for s in b.stmts {
    self.lower_stmt(s, out)
  }
  match (b.tail, into) {
    (Some(Tuple(es)), vs) if vs.length() > 1 => {
      if es.length() != vs.length() {
        raise self.err("expected a tuple of \{vs.length()} values")
      }
      // evaluate all components before assigning any result
      let tmps = []
      for i, e in es {
        tmps.push(self.lower_expr(e, self.types.get(vs[i]).unwrap(), out))
      }
      for i, v in vs {
        self.note_assign(v)
        out.push(IAssign(v, tmps[i]))
      }
    }
    (Some(_), vs) if vs.length() > 1 =>
      raise self.err("expected a tuple of \{vs.length()} values")
    (Some(e), [v]) => {
      let iv = self.lower_expr(e, self.types.get(v).unwrap(), out)
      self.note_assign(v)
      out.push(IAssign(v, iv))
    }
    (Some(If(_, _, _) as e), []) => self.lower_stmt(ExprS(e), out)
    (Some(BlockE(_) as e), []) => self.lower_stmt(ExprS(e), out)
    (Some(Call(_, _) as e), []) => self.lower_stmt(ExprS(e), out)
    (Some(_), _) => raise self.err("a value expression is not allowed here")
    (None, []) => ()
    (None, _) => raise self.err("block is missing a result value")
  }
  self.scopes.pop() |> ignore
  out
}

///|
/// Parameter and result types of a callable function.
pub(all) struct Sig {
  params : Array[Ty]
  rets : Array[Ty]
}

///|
fn sig_of_decl(d : FnDecl) -> Sig {
  let rets = match d.ret {
    TUnit => []
    TTuple(ts) => ts
    t => [t]
  }
  { params: d.params.map(fn(p) { p.1 }), rets, }
}

///|
/// Names of all non-intrinsic functions a source block calls.
fn collect_calls(b : Block, out : Set[String]) -> Unit {
  fn expr(e : Expr) {
    match e {
      Call(f, args) => {
        if !f.has_prefix("@") && !f.contains("::") {
          out.insert(f)
        }
        for a in args {
          expr(a)
        }
      }
      Bin(_, a, b) => {
        expr(a)
        expr(b)
      }
      Un(_, a) => expr(a)
      Method(r, _, args) => {
        expr(r)
        for a in args {
          expr(a)
        }
      }
      Index(a, i) => {
        expr(a)
        expr(i)
      }
      If(c, t, e) => {
        expr(c)
        collect_calls(t, out)
        if e is Some(e) {
          collect_calls(e, out)
        }
      }
      BlockE(b) => collect_calls(b, out)
      Tuple(es) =>
        for x in es {
          expr(x)
        }
      Num(_, _) | BoolLit(_) | Var(_) => ()
    }
  }

  fn stmt(s : Stmt) -> Unit {
    match s {
      Let(_, _, _, e) | LetTuple(_, e) | Assign(_, _, e) | ExprS(e) => expr(e)
      IndexAssign(_, i, _, e) => {
        expr(i)
        expr(e)
      }
      While(c, b) => {
        expr(c)
        collect_calls(b, out)
      }
      ForRange(_, lo, hi, _, b) => {
        expr(lo)
        expr(hi)
        collect_calls(b, out)
      }
      ForC(_, init, cond, upd, b) => {
        expr(init)
        expr(cond)
        if upd is Some(u) {
          stmt(u)
        }
        collect_calls(b, out)
      }
      Return(r) => if r is Some(e) { expr(e) }
    }
  }

  for s in b.stmts {
    stmt(s)
  }
  if b.tail is Some(e) {
    expr(e)
  }
}

///|
pub fn lower_fn(
  sigs : Map[String, Sig],
  plain : Set[String],
  d : FnDecl,
) -> LFn raise ParseError {
  let types : Map[String, Ty] = Map([])
  let used = Set([])
  let top : Map[String, String] = Map([])
  for p in d.params {
    if p.0.contains("__") {
      raise ParseError(
        "in fn `\{d.name}`: identifiers containing `__` are reserved",
      )
    }
    types.set(p.0, p.1)
    used.insert(p.0)
    top.set(p.0, p.0)
  }
  let l : Lowerer = {
    sigs,
    plain,
    decl: d,
    scopes: [top],
    types,
    locals: [],
    used_names: used,
    loop_depth: 0,
    assign_count: Map([]),
    assigned_in_loop: Set([]),
    hint_scopes: [],
  }
  let body = match d.body {
    Some(b) => b
    None => raise l.err("function body is not available")
  }
  // a trailing `return e` is the same as a tail expression
  let body = match body.stmts.last() {
    Some(Return(r)) if body.tail is None =>
      { stmts: body.stmts[0:body.stmts.length() - 1].to_owned(), tail: r, }
    _ => body
  }
  let rets = match d.ret {
    TDouble => [l.fresh("__ret", TDouble)]
    TUnit => []
    TTuple(ts) if ts.iter().all(fn(t) { t == TDouble }) =>
      ts.mapi(fn(i, t) { l.fresh("__ret\{i + 1}", t) })
    t =>
      raise l.err(
        "return type `\{t.to_moonbit()}` is not supported (use Double, a tuple of Doubles, or Unit)",
      )
  }
  let stmts = l.lower_block(body, rets)
  {
    name: d.name,
    vis: d.vis,
    doc: "",
    params: d.params,
    rets,
    locals: l.locals,
    types: l.types,
    body: stmts,
  }
}

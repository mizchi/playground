///|
/// Flags of the innermost enclosing loop, created on the first `break` /
/// `continue` that needs them.
priv struct LoopCtx {
  mut brk : String?
  mut cont : String?
}

///|
priv struct Lowerer {
  sigs : Map[String, Sig] // callable differentiable functions
  plain : Map[String, Sig] // known but non-differentiable source functions
  globals : Map[String, Ty]
  decl : FnDecl
  scopes : Array[Map[String, String]] // source name -> unique name
  types : Map[String, Ty]
  locals : Array[(String, Ty)]
  used_names : Set[String]
  /// types of block-local `let`s seen while computing type hints
  hint_scopes : Array[Map[String, Ty]]
  mut rets : Array[String]
  mut done : String? // set by an early `return`
  loops : Array[LoopCtx]
}

///|
fn Lowerer::err(self : Lowerer, msg : String) -> ParseError {
  ParseError("in fn `\{self.decl.name}` (line \{self.decl.line}): \{msg}")
}

///|
fn Lowerer::scoped(self : Lowerer, name : String) -> String? {
  for i = self.scopes.length() - 1; i >= 0; i = i - 1 {
    if self.scopes[i].get(name) is Some(u) {
      return Some(u)
    }
  }
  None
}

///|
fn Lowerer::lookup(self : Lowerer, name : String) -> String raise ParseError {
  match self.scoped(name) {
    Some(u) => u
    None =>
      if self.globals.contains(name) {
        name
      } else {
        raise self.err("unknown variable `\{name}`")
      }
  }
}

///|
/// Like `lookup`, for a variable that is about to be written.
fn Lowerer::lookup_mut(
  self : Lowerer,
  name : String,
) -> String raise ParseError {
  match self.scoped(name) {
    Some(u) => u
    None =>
      if self.globals.contains(name) {
        raise self.err("cannot assign to the global `\{name}`")
      } else {
        raise self.err("unknown variable `\{name}`")
      }
  }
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
  if ty is TStruct(_) {
    raise self.err(
      "struct values are only supported as function parameters (`\{src}`)",
    )
  }
  let u = self.fresh(src, ty)
  self.scopes[self.scopes.length() - 1].set(src, u)
  u
}

///|
fn Lowerer::ty_of_var(self : Lowerer, name : String) -> Ty? {
  for i = self.hint_scopes.length() - 1; i >= 0; i = i - 1 {
    if self.hint_scopes[i].get(name) is Some(t) {
      return Some(t)
    }
  }
  match self.scoped(name) {
    Some(u) => self.types.get(u)
    None => self.globals.get(name)
  }
}

///|
fn Lowerer::field_type(self : Lowerer, t : Ty?, f : String) -> Ty? {
  match t {
    Some(TStruct(n)) => self.types.get("\{n}.\{f}")
    _ => None
  }
}

///|
fn Lowerer::call_sig(self : Lowerer, f : String) -> Sig? {
  match self.sigs.get(f) {
    Some(s) => Some(s)
    None => self.plain.get(f)
  }
}

///|
/// Best-effort type of a source expression; `None` for flexible integer literals.
fn Lowerer::hint(self : Lowerer, e : Expr) -> Ty? {
  match e {
    Num(_, true) => Some(TDouble)
    Num(_, false) => None
    BoolLit(_) => Some(TBool)
    Var("@math.PI" | "@math.pi") => Some(TDouble)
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
    Call(f, args) =>
      if f.has_prefix("@math.") || f.has_prefix("@cmp.") {
        match (f, args) {
          ("@math.minimum" | "@math.maximum" | "@cmp.minimum" | "@cmp.maximum", [a, b]) =>
            match self.hint(a) {
              Some(t) => Some(t)
              None => self.hint(b)
            }
          _ => Some(TDouble)
        }
      } else if f.has_prefix("Double::") {
        if f == "Double::to_int" {
          Some(TInt)
        } else {
          Some(TDouble)
        }
      } else {
        match self.call_sig(f) {
          Some({ rets: [t], .. }) => Some(t)
          _ => None
        }
      }
    Method(_, "length" | "to_int", _) => Some(TInt)
    Method(r, "copy" | "min" | "max", _) => self.hint(r)
    Method(_, _, _) => Some(TDouble)
    Index(a, _) =>
      match self.hint(a) {
        Some(TArray(t)) | Some(TFixedArray(t)) => Some(t)
        _ => None
      }
    Field(r, f) => self.field_type(self.hint(r), f)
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
    ArrayLit(es) => {
      for x in es {
        if self.hint(x) is Some(t) {
          return Some(TArray(t))
        }
      }
      if es.length() > 0 {
        Some(TArray(TInt))
      } else {
        None
      }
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
/// Bind a non-atomic expression to a temporary so it can be used twice.
fn Lowerer::atomize(
  self : Lowerer,
  e : IExpr,
  ty : Ty,
  out : Array[IStmt],
) -> IExpr {
  match e {
    INum(_) | IBool(_) | IVar(_) => e
    _ => {
      let t = self.fresh("__t", ty)
      out.push(IAssign(t, e))
      IVar(t)
    }
  }
}

///|
/// `a.min(b)` / `a.max(b)` as a conditional (the derivative follows the
/// selected argument).
fn Lowerer::minmax(
  self : Lowerer,
  op : String,
  a : Expr,
  b : Expr,
  expected : Ty,
  out : Array[IStmt],
) -> IExpr raise ParseError {
  let t = match self.hint(a) {
    Some(t) => t
    None =>
      match self.hint(b) {
        Some(t) => t
        None => expected
      }
  }
  let ia = self.atomize(self.lower_expr(a, t, out), t, out)
  let ib = self.atomize(self.lower_expr(b, t, out), t, out)
  ICond(IBin(if op == "min" { "<=" } else { ">=" }, ia, ib), ia, ib)
}

///|
fn Lowerer::lower_method(
  self : Lowerer,
  recv : Expr,
  m : String,
  args : Array[Expr],
  expected : Ty,
  out : Array[IStmt],
) -> IExpr raise ParseError {
  match (m, args) {
    ("sqrt" | "abs" | "floor" | "ceil" | "round" | "trunc", []) =>
      IIntr(m, [self.lower_expr(recv, TDouble, out)])
    ("pow", [b]) =>
      IIntr("pow", [
        self.lower_expr(recv, TDouble, out),
        self.lower_expr(b, TDouble, out),
      ])
    ("min" | "max", [b]) => self.minmax(m, recv, b, expected, out)
    ("signum", []) => {
      let x = self.atomize(self.lower_expr(recv, TDouble, out), TDouble, out)
      ICond(
        IBin("<", x, INum("0.0")),
        INum("-1.0"),
        ICond(IBin(">", x, INum("0.0")), INum("1.0"), INum("0.0")),
      )
    }
    ("to_double", []) => IIntr("to_double", [self.lower_expr(recv, TInt, out)])
    ("to_int", []) => IIntr("to_int", [self.lower_expr(recv, TDouble, out)])
    ("length", []) =>
      match recv {
        Var(a) => IIntr("length", [IVar(self.lookup(a))])
        _ => raise self.err("`.length()` is only supported on variables")
      }
    _ => raise self.err("unsupported method `.\{m}()`")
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
    Var("@math.PI" | "@math.pi") => INum("3.141592653589793")
    Var(x) =>
      if x.has_prefix("@") {
        raise self.err("unsupported constant `\{x}`")
      } else {
        IVar(self.lookup(x))
      }
    Bin("&&" | "||" as op, a, b) => {
      let ia = self.lower_expr(a, TBool, out)
      let pre = []
      let ib = self.lower_expr(b, TBool, pre)
      if pre.length() == 0 {
        return IBin(op, ia, ib)
      }
      // keep short-circuit semantics when the right operand needs statements
      let t = self.fresh("__sc", TBool)
      out.push(IAssign(t, ia))
      pre.push(IAssign(t, ib))
      let c = if op == "&&" { IVar(t) } else { IUn("!", IVar(t)) }
      out.push(IIf(c, pre, []))
      IVar(t)
    }
    Bin(op, a, b) =>
      if is_arith(op) {
        let t = match self.hint(e) {
          Some(t) => t
          None => expected
        }
        IBin(op, self.lower_expr(a, t, out), self.lower_expr(b, t, out))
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
    Call(f, args) => self.lower_call(f, args, expected, out)
    Method(recv, m, args) => self.lower_method(recv, m, args, expected, out)
    Index(arr, idx) =>
      match arr {
        Var(a) => {
          let u = self.lookup(a)
          IIndex(u, self.lower_expr(idx, TInt, out))
        }
        _ => raise self.err("indexing is only supported on variables")
      }
    Field(Var(x), f) => {
      let u = self.lookup(x)
      if self.field_type(self.types.get(u), f) is None {
        raise self.err("`\{x}` has no supported field `\{f}`")
      }
      IField(u, f)
    }
    Field(_, f) =>
      raise self.err("field access `.\{f}` is only supported on variables")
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
        "tuples are only supported as the result of a function or in `let (a, b) = ..`",
      )
    ArrayLit(_) =>
      raise self.err("array literals are only supported in `let a = [..]`")
  }
}

///|
fn Lowerer::lower_call(
  self : Lowerer,
  f : String,
  args : Array[Expr],
  expected : Ty,
  out : Array[IStmt],
) -> IExpr raise ParseError {
  if (f == "@cmp.minimum" || f == "@cmp.maximum") && args.length() == 2 {
    let m = if f == "@cmp.minimum" { "min" } else { "max" }
    return self.minmax(m, args[0], args[1], expected, out)
  }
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
    if (name == "minimum" || name == "maximum") && args.length() == 2 {
      let m = if name == "minimum" { "min" } else { "max" }
      return self.minmax(m, args[0], args[1], expected, out)
    }
    raise self.err("unsupported math function `\{f}`")
  }
  if f == "Double::from_int" && args.length() == 1 {
    return IIntr("to_double", [self.lower_expr(args[0], TInt, out)])
  }
  if f.has_prefix("Double::") && args.length() > 0 {
    // `Double::m(x, ..)` is the same as `x.m(..)`
    return self.lower_method(
      args[0],
      f.unsafe_substring(start=8, end=f.length()),
      args[1:].to_owned(),
      TDouble,
      out,
    )
  }
  let (iargs, sig) = self.lower_call_args(f, args, out)
  if sig.rets is [t] && t != TUnit {
    let tmp = self.fresh("__call", t)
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
      match self.plain.get(f) {
        Some(sig) => {
          // a non-differentiable function is fine as long as no derivative
          // can flow through it
          if sig.rets.iter().any(fn(t) { t == TDouble }) {
            raise self.err(
              "`\{f}` is not differentiable; annotate it with `#autodiff.differentiable`",
            )
          }
          if sig.params.iter().any(fn(t) { t.is_array() || t is TStruct(_) }) {
            raise self.err(
              "`\{f}` is not differentiable and takes arrays or structs; annotate it with `#autodiff.differentiable`",
            )
          }
          sig
        }
        None => raise self.err("call to unknown function `\{f}`")
      }
  }
  if sig.params.length() != args.length() {
    raise self.err("arity mismatch calling `\{f}`")
  }
  let iargs = []
  for i, a in args {
    let pty = sig.params[i]
    if pty.is_array() || pty is TStruct(_) {
      match a {
        Var(x) => iargs.push(IVar(self.lookup(x)))
        _ => raise self.err("array and struct arguments must be variables")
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
/// Whether a statement may leave the current statement sequence early:
/// `return` anywhere, `break` / `continue` outside nested loops.
fn stmt_jumps(s : Stmt, in_nested_loop : Bool) -> Bool {
  match s {
    Return(_) => true
    Break | Continue => !in_nested_loop
    Let(_, _, _, e) | LetTuple(_, e) | Assign(_, _, e) | ExprS(e) =>
      expr_jumps(e, in_nested_loop)
    IndexAssign(_, i, _, e) =>
      expr_jumps(i, in_nested_loop) || expr_jumps(e, in_nested_loop)
    Guard(c, b) =>
      expr_jumps(c, in_nested_loop) || block_jumps(b, in_nested_loop)
    While(_, b)
    | ForRange(_, _, _, _, b)
    | ForC(_, _, _, _, b)
    | ForEach(_, _, _, b) => block_jumps(b, true)
  }
}

///|
fn block_jumps(b : Block, nested : Bool) -> Bool {
  b.stmts.iter().any(fn(s) { stmt_jumps(s, nested) }) ||
  (match b.tail {
    Some(e) => expr_jumps(e, nested)
    None => false
  })
}

///|
fn expr_jumps(e : Expr, nested : Bool) -> Bool {
  match e {
    If(c, t, el) =>
      expr_jumps(c, nested) ||
      block_jumps(t, nested) ||
      (match el {
        Some(b) => block_jumps(b, nested)
        None => false
      })
    BlockE(b) => block_jumps(b, nested)
    Bin(_, a, b) | Index(a, b) => expr_jumps(a, nested) || expr_jumps(b, nested)
    Un(_, a) | Field(a, _) => expr_jumps(a, nested)
    Call(_, args) | Tuple(args) | ArrayLit(args) =>
      args.iter().any(fn(a) { expr_jumps(a, nested) })
    Method(r, _, args) =>
      expr_jumps(r, nested) || args.iter().any(fn(a) { expr_jumps(a, nested) })
    Num(_, _) | BoolLit(_) | Var(_) => false
  }
}

///|
/// Condition under which code after a possible jump still runs.
fn Lowerer::still_running(self : Lowerer) -> IExpr {
  let terms = []
  if self.done is Some(d) {
    terms.push(IUn("!", IVar(d)))
  }
  if self.loops.last() is Some(l) {
    if l.brk is Some(b) {
      terms.push(IUn("!", IVar(b)))
    }
    if l.cont is Some(c) {
      terms.push(IUn("!", IVar(c)))
    }
  }
  conj(terms)
}

///|
fn conj(terms : Array[IExpr]) -> IExpr {
  match terms {
    [] => IBool(true)
    _ => {
      let mut e = terms[0]
      for i in 1..<terms.length() {
        e = IBin("&&", e, terms[i])
      }
      e
    }
  }
}

///|
fn Lowerer::flag(self : Lowerer, existing : String?, base : String) -> String {
  match existing {
    Some(f) => f
    None => self.fresh(base, TBool)
  }
}

///|
/// Lower a loop. `cond` lowers the condition, `prologue` adds per-iteration
/// statements that run first (e.g. binding the element of a for-each loop)
/// and `step` the statements that run after the body, also on `continue`
/// (e.g. incrementing a counter).
fn Lowerer::lower_loop(
  self : Lowerer,
  cond : (Array[IStmt]) -> IExpr raise ParseError,
  body : Block,
  prologue : (Array[IStmt]) -> Unit raise ParseError,
  step : (Array[IStmt]) -> Unit raise ParseError,
  out : Array[IStmt],
) -> Unit raise ParseError {
  let pre = []
  let icond = cond(pre)
  // a condition that needs statements is computed into a flag before the
  // loop and again at the end of each iteration
  let cflag = if pre.length() > 0 {
    let c = self.fresh("__cond", TBool)
    for s in pre {
      out.push(s)
    }
    out.push(IAssign(c, icond))
    Some(c)
  } else {
    None
  }
  self.loops.push({ brk: None, cont: None, })
  let b = []
  self.scopes.push(Map([]))
  prologue(b)
  for s in self.lower_block(body, []) {
    b.push(s)
  }
  self.scopes.pop() |> ignore
  let lc = self.loops.pop().unwrap()
  if lc.cont is Some(c) {
    b.insert(0, IAssign(c, IBool(false)))
  }
  step(b)
  let stop = []
  if lc.brk is Some(f) {
    stop.push(IUn("!", IVar(f)))
  }
  if self.done is Some(d) {
    stop.push(IUn("!", IVar(d)))
  }
  if cflag is Some(c) {
    let again = []
    let ic = cond(again)
    again.push(IAssign(c, ic))
    if stop.length() > 0 {
      b.push(IIf(conj(stop), again, []))
    } else {
      for s in again {
        b.push(s)
      }
    }
  }
  if lc.brk is Some(f) {
    out.push(IAssign(f, IBool(false)))
  }
  stop.push(
    match cflag {
      Some(c) => IVar(c)
      None => icond
    },
  )
  out.push(IWhile(conj(stop), b))
}

///|
/// Evaluate `e` (a tuple when there are several targets) into `vs`.
fn Lowerer::assign_into(
  self : Lowerer,
  e : Expr,
  vs : Array[String],
  out : Array[IStmt],
) -> Unit raise ParseError {
  let jumps = expr_jumps(e, false)
  let stmts = []
  match e {
    Tuple(es) if vs.length() > 1 => {
      if es.length() != vs.length() {
        raise self.err("expected a tuple of \{vs.length()} values")
      }
      // evaluate all components before assigning any result
      let tmps = []
      for i, x in es {
        let ty = self.types.get(vs[i]).unwrap()
        tmps.push(self.atomize(self.lower_expr(x, ty, out), ty, out))
      }
      for i, v in vs {
        stmts.push(IAssign(v, tmps[i]))
      }
    }
    Call(f, args) if vs.length() > 1 => {
      let (iargs, sig) = self.lower_call_args(f, args, out)
      if sig.rets.length() != vs.length() {
        raise self.err("`\{f}` returns \{sig.rets.length()} values")
      }
      stmts.push(ICallS(vs.map(fn(v) { Some(v) }), f, iargs))
    }
    _ if vs.length() > 1 =>
      raise self.err("expected a tuple of \{vs.length()} values")
    _ => {
      let iv = self.lower_expr(e, self.types.get(vs[0]).unwrap(), out)
      stmts.push(IAssign(vs[0], iv))
    }
  }
  // a value whose computation may have returned early is only stored when
  // it was actually produced
  if jumps {
    out.push(IIf(self.still_running(), stmts, []))
  } else {
    for s in stmts {
      out.push(s)
    }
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
      let ty = if ctor == "Array::make" {
        TArray(elem)
      } else {
        TFixedArray(elem)
      }
      let len = self.lower_expr(n, TInt, out)
      let iv = self.lower_expr(init, elem, out)
      let u = self.bind(name, ty)
      out.push(IAlloc(u, len, iv))
    }
    Let(name, _, ann, ArrayLit(es)) => {
      let ty = match ann {
        Some(t) => t
        None =>
          match self.hint(ArrayLit(es)) {
            Some(t) => t
            None => raise self.err("cannot infer the type of `\{name}`")
          }
      }
      let elem = match ty {
        TArray(t) | TFixedArray(t) => t
        _ => raise self.err("`\{name}` is not an array")
      }
      let vals = []
      for e in es {
        vals.push(self.lower_expr(e, elem, out))
      }
      let u = self.bind(name, ty)
      out.push(IAlloc(u, INum(es.length().to_string()), zero_of(elem)))
      for i, v in vals {
        out.push(IStore(u, INum(i.to_string()), v))
      }
    }
    Let(name, _, _, Method(Var(src), "copy", [])) => {
      let a = self.lookup(src)
      let ty = self.types.get(a).unwrap()
      if !ty.is_array() {
        raise self.err("`.copy()` is only supported on arrays")
      }
      let u = self.bind(name, ty)
      out.push(ICopy(u, a))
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
          Some(name) => outs.push(Some(self.bind(name, sig.rets[i])))
        }
      }
      out.push(ICallS(outs, f, iargs))
    }
    LetTuple(pats, Tuple(es)) => {
      if es.length() != pats.length() {
        raise self.err("tuple pattern and value have different lengths")
      }
      let vals = []
      for e in es {
        let ty = match self.hint(e) {
          Some(t) => t
          None => TInt
        }
        vals.push((self.atomize(self.lower_expr(e, ty, out), ty, out), ty))
      }
      for i, p in pats {
        if p is Some(name) {
          let u = self.bind(name, vals[i].1)
          out.push(IAssign(u, vals[i].0))
        }
      }
    }
    LetTuple(_, _) =>
      raise self.err("tuple patterns must bind a function call or a tuple")
    Let("_", _, _, Call(f, args)) if self.call_sig(f) is Some(_) => {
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
          "array aliasing (`let \{name} = <array>`) is not supported; use `.copy()`",
        )
      }
      let iv = self.lower_expr(value, ty, out)
      let u = self.bind(name, ty)
      out.push(IAssign(u, iv))
    }
    Assign(name, op, value) => {
      let u = self.lookup_mut(name)
      let ty = self.types.get(u).unwrap()
      if ty.is_array() {
        raise self.err("array assignment (`\{name} = ..`) is not supported")
      }
      let iv = self.lower_expr(desugar_op(op, Var(name), value), ty, out)
      out.push(IAssign(u, iv))
    }
    IndexAssign(name, idx, op, value) => {
      let u = self.lookup_mut(name)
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
    ExprS(Call(f, args)) if self.call_sig(f) is Some({ rets: [], .. }) => {
      let (iargs, _) = self.lower_call_args(f, args, out)
      out.push(ICallS([], f, iargs))
    }
    ExprS(_) => raise self.err("unsupported expression statement")
    Guard(c, b) => self.lower_stmt(ExprS(If(Un("!", c), b, None)), out)
    While(c, body) =>
      self.lower_loop(
        fn(o) raise ParseError { self.lower_expr(c, TBool, o) },
        body,
        fn(_) {  },
        fn(_) {  },
        out,
      )
    ForRange(v, lo, hi, inclusive, body) => {
      let ilo = self.lower_expr(lo, TInt, out)
      let ihi = self.lower_expr(hi, TInt, out)
      let hi_var = self.fresh("__hi", TInt)
      out.push(IAssign(hi_var, ihi))
      self.scopes.push(Map([]))
      let u = self.bind(v, TInt)
      out.push(IAssign(u, ilo))
      let op = if inclusive { "<=" } else { "<" }
      self.lower_loop(
        fn(_) { IBin(op, IVar(u), IVar(hi_var)) },
        body,
        fn(_) {  },
        fn(b) { b.push(IAssign(u, IBin("+", IVar(u), INum("1")))) },
        out,
      )
      self.scopes.pop() |> ignore
    }
    ForC(v, init, cond, upd, body) => {
      let iinit = self.lower_expr(init, TInt, out)
      self.scopes.push(Map([]))
      let u = self.bind(v, TInt)
      out.push(IAssign(u, iinit))
      self.lower_loop(
        fn(o) raise ParseError { self.lower_expr(cond, TBool, o) },
        body,
        fn(_) {  },
        fn(b) raise ParseError { if upd is Some(us) { self.lower_stmt(us, b) } },
        out,
      )
      self.scopes.pop() |> ignore
    }
    ForEach(idx, x, arr, body) => {
      let a = match arr {
        Var(a) => self.lookup(a)
        _ => raise self.err("`for .. in` is only supported on array variables")
      }
      let elem = match self.types.get(a) {
        Some(TArray(t)) | Some(TFixedArray(t)) => t
        _ => raise self.err("`for .. in` is only supported on arrays")
      }
      let hi_var = self.fresh("__hi", TInt)
      out.push(IAssign(hi_var, IIntr("length", [IVar(a)])))
      self.scopes.push(Map([]))
      let i = match idx {
        Some(n) => self.bind(n, TInt)
        None => self.fresh("__it", TInt)
      }
      out.push(IAssign(i, INum("0")))
      self.lower_loop(
        fn(_) { IBin("<", IVar(i), IVar(hi_var)) },
        body,
        fn(b) raise ParseError {
          let ux = self.bind(x, elem)
          b.push(IAssign(ux, IIndex(a, IVar(i))))
        },
        fn(b) { b.push(IAssign(i, IBin("+", IVar(i), INum("1")))) },
        out,
      )
      self.scopes.pop() |> ignore
    }
    Return(e) => {
      match (e, self.rets) {
        (Some(e), [_, ..] as rets) => self.assign_into(e, rets, out)
        (None, []) => ()
        (None, _) => raise self.err("`return` needs a value")
        (Some(_), []) =>
          raise self.err("`return` with a value in a Unit function")
      }
      let d = self.flag(self.done, "__done")
      self.done = Some(d)
      out.push(IAssign(d, IBool(true)))
    }
    Break | Continue => {
      guard self.loops.last() is Some(l) else {
        raise self.err("`break` / `continue` outside of a loop")
      }
      let f = if s is Break {
        let f = self.flag(l.brk, "__brk")
        l.brk = Some(f)
        f
      } else {
        let f = self.flag(l.cont, "__cont")
        l.cont = Some(f)
        f
      }
      out.push(IAssign(f, IBool(true)))
    }
  }
}

///|
fn zero_of(t : Ty) -> IExpr {
  match t {
    TDouble => INum("0.0")
    TBool => IBool(false)
    _ => INum("0")
  }
}

///|
/// Lower `stmts[i:]` and the block's tail; everything after a statement that
/// may jump is guarded by the jump flags.
fn Lowerer::lower_seq(
  self : Lowerer,
  stmts : Array[Stmt],
  i : Int32,
  tail : Expr?,
  into : Array[String],
  out : Array[IStmt],
) -> Unit raise ParseError {
  for k in i..<stmts.length() {
    let s = stmts[k]
    self.lower_stmt(s, out)
    if stmt_jumps(s, false) {
      let guard_ = self.still_running()
      let rest = []
      self.lower_seq(stmts, k + 1, tail, into, rest)
      if rest.length() > 0 {
        out.push(IIf(guard_, rest, []))
      }
      return
    }
  }
  match (tail, into) {
    (Some(e), [_, ..]) => self.assign_into(e, into, out)
    (Some(If(_, _, _) as e), []) => self.lower_stmt(ExprS(e), out)
    (Some(BlockE(_) as e), []) => self.lower_stmt(ExprS(e), out)
    (Some(Call(_, _) as e), []) => self.lower_stmt(ExprS(e), out)
    (Some(_), []) => raise self.err("a value expression is not allowed here")
    (None, []) => ()
    (None, _) =>
      // fine when the block always leaves early
      if !(stmts.last() is Some(Return(_) | Break | Continue)) {
        raise self.err("block is missing a result value")
      }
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
  self.lower_seq(b.stmts, 0, b.tail, into, out)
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
      Bin(_, a, b) | Index(a, b) => {
        expr(a)
        expr(b)
      }
      Un(_, a) | Field(a, _) => expr(a)
      Method(r, _, args) => {
        expr(r)
        for a in args {
          expr(a)
        }
      }
      If(c, t, e) => {
        expr(c)
        collect_calls(t, out)
        if e is Some(e) {
          collect_calls(e, out)
        }
      }
      BlockE(b) => collect_calls(b, out)
      Tuple(es) | ArrayLit(es) =>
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
      While(c, b) | Guard(c, b) | ForEach(_, _, c, b) => {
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
      Break | Continue => ()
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
/// Scalar field types of structs, stored in a type map as `Struct.field`
/// (never a valid variable name).
fn add_struct_fields(
  types : Map[String, Ty],
  structs : Map[String, StructDef],
) -> Unit {
  for n, sd in structs {
    for f in sd.fields {
      if f.1 is (TDouble | TInt | TBool) {
        types.set("\{n}.\{f.0}", f.1)
      }
    }
  }
}

///|
pub fn lower_fn(
  sigs : Map[String, Sig],
  plain : Map[String, Sig],
  globals : Map[String, Ty],
  structs : Map[String, StructDef],
  d : FnDecl,
) -> LFn raise ParseError {
  let types : Map[String, Ty] = Map([])
  let used = Set([])
  let top : Map[String, String] = Map([])
  add_struct_fields(types, structs)
  for g, t in globals {
    types.set(g, t)
    used.insert(g)
  }
  for p in d.params {
    if p.0.contains("__") {
      raise ParseError(
        "in fn `\{d.name}`: identifiers containing `__` are reserved",
      )
    }
    if p.1 is TStruct(n) && !structs.contains(n) {
      raise ParseError(
        "in fn `\{d.name}`: unsupported parameter type `\{n}` (structs must be defined in the same file)",
      )
    }
    types.set(p.0, p.1)
    used.insert(p.0)
    top.set(p.0, p.0)
  }
  let l : Lowerer = {
    sigs,
    plain,
    globals,
    decl: d,
    scopes: [top],
    types,
    locals: [],
    used_names: used,
    hint_scopes: [],
    rets: [],
    done: None,
    loops: [],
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
  l.rets = rets
  let stmts = l.lower_block(body, rets)
  if l.done is Some(d) {
    stmts.insert(0, IAssign(d, IBool(false)))
  }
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

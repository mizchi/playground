///|
priv struct Lowerer {
  fns : Map[String, FnDecl]
  decl : FnDecl
  scopes : Array[Map[String, String]] // source name -> unique name
  types : Map[String, Ty]
  locals : Array[(String, Ty)]
  used_names : Set[String]
  mut loop_depth : Int32
  assign_count : Map[String, Int32]
  assigned_in_loop : Set[String]
  written_params : Set[String]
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
fn is_arith(op : String) -> Bool {
  op is ("+" | "-" | "*" | "/" | "%")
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
        match self.fns.get(f) {
          Some(d) => Some(d.ret)
          None => None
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
      let then_ = self.lower_block(t, Some(tmp))
      let else_ = match el {
        Some(b) => self.lower_block(b, Some(tmp))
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
      let stmts = self.lower_block(b, Some(tmp))
      for s in stmts {
        out.push(s)
      }
      IVar(tmp)
    }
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
  match self.fns.get(f) {
    None => raise self.err("call to unknown function `\{f}`")
    Some(d) => {
      if d.attrs.length() == 0 {
        raise self.err(
          "`\{f}` is not differentiable; annotate it with `#autodiff.differentiable`",
        )
      }
      if d.params.length() != args.length() {
        raise self.err("arity mismatch calling `\{f}`")
      }
      let iargs = []
      for i, a in args {
        let pty = d.params[i].1
        if pty.is_array() {
          match a {
            Var(x) => iargs.push(IVar(self.lookup(x)))
            _ => raise self.err("array arguments must be variables")
          }
        } else {
          iargs.push(self.lower_expr(a, pty, out))
        }
      }
      ICall(f, iargs)
    }
  }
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
      if self.decl.params.iter().any(fn(p) { p.0 == u }) {
        self.written_params.insert(u)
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
      let then_ = self.lower_block(t, None)
      let else_ = match el {
        Some(b) => self.lower_block(b, None)
        None => []
      }
      out.push(IIf(cond, then_, else_))
    }
    ExprS(BlockE(b)) =>
      for st in self.lower_block(b, None) {
        out.push(st)
      }
    ExprS(_) => raise self.err("unsupported expression statement")
    While(c, body) => {
      let pre = []
      let cond = self.lower_expr(c, TBool, pre)
      if pre.length() > 0 {
        raise self.err("loop conditions must be simple expressions")
      }
      self.loop_depth += 1
      let b = self.lower_block(body, None)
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
      let b = self.lower_block(body, None)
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
      let b = self.lower_block(body, None)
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
  into : String?,
) -> Array[IStmt] raise ParseError {
  self.scopes.push(Map([]))
  let out = []
  for s in b.stmts {
    self.lower_stmt(s, out)
  }
  match (b.tail, into) {
    (Some(e), Some(v)) => {
      let iv = self.lower_expr(e, self.types.get(v).unwrap(), out)
      self.note_assign(v)
      out.push(IAssign(v, iv))
    }
    (Some(If(_, _, _) as e), None) => self.lower_stmt(ExprS(e), out)
    (Some(BlockE(_) as e), None) => self.lower_stmt(ExprS(e), out)
    (Some(_), None) => raise self.err("a value expression is not allowed here")
    (None, Some(_)) => raise self.err("block is missing a result value")
    (None, None) => ()
  }
  self.scopes.pop() |> ignore
  out
}

///|
pub fn lower_fn(fns : Map[String, FnDecl], d : FnDecl) -> LFn raise ParseError {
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
    fns,
    decl: d,
    scopes: [top],
    types,
    locals: [],
    used_names: used,
    loop_depth: 0,
    assign_count: Map([]),
    assigned_in_loop: Set([]),
    written_params: Set([]),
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
  let ret_var = match d.ret {
    TDouble => Some(l.fresh("__ret", TDouble))
    TUnit => None
    t =>
      raise l.err(
        "return type `\{t.to_moonbit()}` is not supported (use Double or Unit)",
      )
  }
  let stmts = l.lower_block(body, ret_var)
  let saved = Set([])
  for v, n in l.assign_count {
    if n > 1 || l.assigned_in_loop.contains(v) {
      saved.insert(v)
    }
  }
  {
    decl: d,
    locals: l.locals,
    types: l.types,
    body: stmts,
    ret_var,
    saved,
    written_params: l.written_params,
    assign_count: l.assign_count,
  }
}

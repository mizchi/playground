///|
/// Flags of the innermost enclosing loop, created on the first `break` /
/// `continue` that needs them.
priv struct LoopCtx {
  mut brk : String?
  mut cont : String?
}

///|
/// A struct value, scalarized: every scalar field (at any depth) lives in its
/// own variable.
priv enum SVal {
  SLeaf(String)
  SNode(String, Array[(String, SVal)]) // struct name, fields in order
}

///|
/// The scalar variables of a struct value with their field paths (`a`, `q.b`).
fn SVal::leaves(self : SVal) -> Array[(String, String)] {
  let out = []
  fn go(sv : SVal, path : String) -> Unit {
    match sv {
      SLeaf(v) => out.push((path, v))
      SNode(_, fs) =>
        for f in fs {
          go(f.1, if path == "" { f.0 } else { path + "." + f.0 })
        }
    }
  }

  go(self, "")
  out
}

///|
fn SVal::child(self : SVal, f : String) -> SVal? {
  match self {
    SNode(_, fs) =>
      for x in fs {
        if x.0 == f {
          return Some(x.1)
        }
      }
    SLeaf(_) => ()
  }
  None
}

///|
/// Scalar leaves of struct `n`: (path, type, writable). A leaf is writable
/// when a field on its path is `mut`.
fn struct_leaves(
  structs : Map[String, StructDef],
  n : String,
) -> Array[(String, Ty, Bool)] {
  let out = []
  fn go(n : String, path : String, m : Bool) -> Unit {
    guard structs.get(n) is Some(sd) else { return }
    for f in sd.fields {
      let p = if path == "" { f.0 } else { path + "." + f.0 }
      match f.1 {
        TStruct(m2) => go(m2, p, m || f.2)
        t => out.push((p, t, m || f.2))
      }
    }
  }

  go(n, "", false)
  out
}

///|
/// A non-recursive local function, inlined at each call.
priv struct Closure {
  params : Array[(String, Ty?)]
  ret : Ty?
  body : Block
  scopes : Array[Map[String, String]] // scopes at the definition
  /// a function value chosen at run time: the tag variable and the
  /// alternatives (closure handles) it selects from
  union : (String, Array[String])?
}

///|
/// An argument of an inlined closure: source code, or an already lowered value.
priv enum Arg {
  ASrc(Expr)
  AIr(IExpr, Ty)
}

///|
/// A lowered struct value; `owner` is the temporary holding it when it was
/// freshly built (a literal, a call result), so it can be bound without a copy.
priv struct SRes {
  n : String
  sv : SVal
  owner : String?
}

///|
priv struct Lowerer {
  sigs : Map[String, Sig] // callable differentiable functions
  plain : Map[String, Sig] // known but non-differentiable source functions
  globals : Map[String, Ty]
  structs : Map[String, StructDef]
  /// enums; each also has a synthetic entry in `structs` (`tag` + payloads)
  enums : Map[String, EnumDef]
  mono : Mono
  decl : FnDecl
  mut scopes : Array[Map[String, String]] // source name -> unique name
  types : Map[String, Ty]
  locals : Array[(String, Ty)]
  used_names : Set[String]
  /// types of block-local `let`s seen while computing type hints
  hint_scopes : Array[Map[String, Ty]]
  mut rets : Array[String]
  mut done : String? // set by an early `return`
  mut loops : Array[LoopCtx]
  svals : Map[String, SVal] // struct variables (unique name -> fields)
  closures : Map[String, Closure] // local functions (unique name -> closure)
  inlining : Array[String]
  hinting : Set[String]
  /// leaves of struct copies of array-of-struct elements (`let p = ps[i]`):
  /// writes to them would not reach the array
  snaps : Set[String]
  /// arrays of function values (handle -> closures)
  carrays : Map[String, Array[String]]
  /// closure-valued expressions replaced by `__ad_close(k)` markers, with
  /// the sink (index into `sinks`) collecting what they evaluate to
  marks : Array[(Expr, Int)]
  sinks : Array[Array[String]]
}

///|
/// The type given to function values in hints and handles.
let fn_marker : Ty = TFunc([], TUnit)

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
  let u = self.fresh(src, ty)
  self.scopes[self.scopes.length() - 1].set(src, u)
  u
}

///|
/// Make the source name `src` refer to the existing unique name `u`.
fn Lowerer::bind_as(self : Lowerer, src : String, u : String) -> Unit raise ParseError {
  if src.contains("__") {
    raise self.err("identifiers containing `__` are reserved (`\{src}`)")
  }
  self.scopes[self.scopes.length() - 1].set(src, u)
}

///|
/// A unique name that is not a local variable (struct or closure handles).
fn Lowerer::fresh_handle(self : Lowerer, base : String, ty : Ty) -> String {
  let mut name = base
  let mut k = 1
  while self.used_names.contains(name) {
    name = "\{base}__\{k}"
    k += 1
  }
  self.used_names.insert(name)
  self.types.set(name, ty)
  name
}

///|
fn Lowerer::struct_def(
  self : Lowerer,
  n : String,
) -> StructDef raise ParseError {
  match self.structs.get(n) {
    Some(sd) => sd
    None if self.enums.contains(n) =>
      raise self.err("recursive type `\{n}` is not supported")
    None =>
      raise self.err(
        "unknown struct `\{n}` (structs must be defined in the same file)",
      )
  }
}

///|
/// Fresh scalar variables for a value of struct `n`, named `base_field`.
/// Parameters are not locals.
fn Lowerer::make_sval(
  self : Lowerer,
  base : String,
  n : String,
  param : Bool,
  soa? : Bool = false,
) -> SVal raise ParseError {
  let sd = self.struct_def(n)
  let fs = []
  for f in sd.fields {
    if f.0.contains("__") {
      raise self.err("field names containing `__` are reserved (`\{f.0}`)")
    }
    let name = base + "_" + f.0
    match f.1 {
      TStruct(m) => fs.push((f.0, self.make_sval(name, m, param, soa~)))
      TDouble | TInt | TBool | TArray(_) | TFixedArray(_) => {
        if f.1.is_array() && !(is_diff_array(f.1) || elem_type(f.1) is (TInt | TBool)) {
          raise self.err(
            "field `\{f.0} : \{f.1.to_moonbit()}` of `\{n}` is not supported (array fields must hold Double, Int or Bool)",
          )
        }
        // in an array of structs, every field is an array
        let t = if soa { TArray(f.1) } else { f.1 }
        fs.push(
          (
            f.0,
            SLeaf(
              if param {
                self.fresh_handle(name, t)
              } else {
                self.fresh(name, t)
              },
            ),
          ),
        )
      }
      t =>
        raise self.err(
          "field `\{f.0} : \{t.to_moonbit()}` of `\{n}` is not supported (struct fields must be Double, Int, Bool, arrays or structs)",
        )
    }
  }
  SNode(n, fs)
}

///|
/// The element struct of an array of structs.
fn Lowerer::soa_of(self : Lowerer, t : Ty?) -> String? {
  match t {
    Some(TArray(TStruct(n))) | Some(TFixedArray(TStruct(n))) if self.structs.contains(n) =>
      Some(n)
    _ => None
  }
}

///|
/// A new array-of-structs variable: one array per field.
fn Lowerer::new_soa(
  self : Lowerer,
  base : String,
  n : String,
) -> String raise ParseError {
  let h = self.fresh_handle(base, TArray(TStruct(n)))
  self.svals.set(h, self.make_sval(h, n, false, soa=true))
  h
}

///|
/// The array-of-structs variable `e` denotes, with its element struct.
fn Lowerer::soa_var(self : Lowerer, e : Expr) -> (String, String)? {
  match e {
    Var(x) =>
      match self.scoped(x) {
        Some(u) =>
          match self.soa_of(self.types.get(u)) {
            Some(n) => Some((u, n))
            None => None
          }
        None => None
      }
    _ => None
  }
}

///|
/// `ps[i].a.b` on an array of structs: the field's array and the index.
fn Lowerer::soa_leaf(
  self : Lowerer,
  e : Expr,
  out : Array[IStmt],
) -> (String, IExpr)? raise ParseError {
  let path = []
  let mut cur = e
  while cur is Field(r, f) {
    path.insert(0, f)
    cur = r
  }
  guard path.length() > 0 && cur is Index(base, idx) else { return None }
  guard self.soa_var(base) is Some((u, n)) else { return None }
  let mut sv = self.svals.get(u).unwrap()
  for f in path {
    match sv.child(f) {
      Some(c) => sv = c
      None => raise self.err("`\{n}` has no field `\{f}`")
    }
  }
  match sv {
    SLeaf(arr) => Some((arr, self.lower_expr(idx, TInt, out)))
    SNode(_, _) => None
  }
}

///|
/// A copy of element `i` of an array of structs.
fn Lowerer::soa_elem(
  self : Lowerer,
  u : String,
  n : String,
  i : IExpr,
  out : Array[IStmt],
) -> SRes raise ParseError {
  let tmp = self.new_struct("__e", n)
  let tsv = self.svals.get(tmp).unwrap()
  let srcs = self.svals.get(u).unwrap().leaves()
  for k, l in tsv.leaves() {
    out.push(IAssign(l.1, IIndex(srcs[k].1, i)))
    self.snaps.insert(l.1)
  }
  { n, sv: tsv, owner: Some(tmp) }
}

///|
/// The first field array of an array of structs (for its length).
fn Lowerer::soa_len(self : Lowerer, u : String) -> IExpr {
  IIntr("length", [IVar(self.svals.get(u).unwrap().leaves()[0].1)])
}

///|
/// A new struct variable (a handle plus one local per scalar field).
fn Lowerer::new_struct(
  self : Lowerer,
  base : String,
  n : String,
) -> String raise ParseError {
  let h = self.fresh_handle(base, TStruct(n))
  self.svals.set(h, self.make_sval(h, n, false))
  h
}

///|
/// Copy struct `src` into `dst`, staging through temporaries when the two
/// overlap (e.g. `q = { a: q.b, b: q.a }`).
fn Lowerer::copy_struct(
  self : Lowerer,
  dst : SVal,
  src : SVal,
  out : Array[IStmt],
) -> Unit {
  let d = dst.leaves()
  let s = src.leaves()
  let dset = Set([])
  for x in d {
    dset.insert(x.1)
  }
  let mut clash = false
  for i, x in s {
    if x.1 != d[i].1 && dset.contains(x.1) {
      clash = true
    }
  }
  let vals = []
  for x in s {
    if clash {
      let t = self.fresh("__t", self.types.get(x.1).unwrap())
      out.push(IAssign(t, IVar(x.1)))
      vals.push(t)
    } else {
      vals.push(x.1)
    }
  }
  for i, x in d {
    if x.1 != vals[i] {
      out.push(IAssign(x.1, IVar(vals[i])))
    }
  }
}

///|
/// The struct whose fields are exactly `names` (or include them, with a
/// spread), for literals without a type name.
fn Lowerer::infer_struct(self : Lowerer, names : Array[String]) -> String? {
  let found = []
  for n, sd in self.structs {
    if !self.enums.contains(n) &&
      sd.fields.length() == names.length() &&
      names.iter().all(fn(x) { sd.fields.iter().any(fn(f) { f.0 == x }) }) {
      found.push(n)
    }
  }
  if found.length() == 1 {
    Some(found[0])
  } else {
    None
  }
}

///|
fn Lowerer::closure_handle(self : Lowerer, name : String) -> String? {
  match self.scoped(name) {
    Some(u) if self.closures.contains(u) => Some(u)
    _ => None
  }
}

///|
/// Register a closure; the scopes visible at its definition are snapshotted
/// so that later shadowing does not change what it refers to.
fn Lowerer::def_closure(
  self : Lowerer,
  base : String,
  params : Array[(String, Ty?)],
  ret : Ty?,
  body : Block,
  self_name : String?,
) -> String {
  let h = self.fresh_handle(base, fn_marker)
  let snap = self.scopes.map(fn(m) {
    let c : Map[String, String] = Map([])
    for k, v in m {
      c.set(k, v)
    }
    c
  })
  if self_name is Some(n) {
    snap[snap.length() - 1].set(n, h)
  }
  // a trailing `return e` is the same as a tail expression
  let body = match body.stmts.last() {
    Some(Return(r)) if body.tail is None =>
      { stmts: body.stmts[0:body.stmts.length() - 1].to_owned(), tail: r }
    _ => body
  }
  self.closures.set(h, { params, ret, body, scopes: snap, union: None })
  h
}

///|
/// The closure an expression denotes, if any (a lambda or a closure variable).
fn Lowerer::closure_of(self : Lowerer, e : Expr) -> String? {
  match e {
    Var(x) =>
      match self.closure_handle(x) {
        Some(h) => Some(h)
        None if self.scoped(x) is None &&
          !self.globals.contains(x) &&
          self.call_sig(x) is Some(sig) => {
          // a top-level function used as a value: `fn(a0, ..) { x(a0, ..) }`
          let ps = sig.params.mapi(fn(i, t) { ("arg\{i}", Some(t)) })
          let ret = match sig.rets {
            [] => TUnit
            [t] => t
            ts => TTuple(ts)
          }
          let body = { stmts: [], tail: Some(Call(x, ps.map(fn(p) { Var(p.0) }))) }
          Some(self.def_closure("__fv", ps, Some(ret), body, None))
        }
        None => None
      }
    Lambda(ps, ret, body, _) => Some(self.def_closure("__fn", ps, ret, body, None))
    _ => None
  }
}

///|
/// The closure an argument or `let` value denotes, evaluating it when it is
/// computed (`if c { f } else { g }`, `make(k)`, `fs[i]`).
fn Lowerer::closure_value(
  self : Lowerer,
  e : Expr,
  out : Array[IStmt],
) -> String? raise ParseError {
  match self.closure_of(e) {
    Some(h) => Some(h)
    None =>
      if self.hint(e) is Some(TFunc(_, _)) {
        Some(self.closure_expr(e, out))
      } else {
        None
      }
  }
}

///|
/// The array of function values `x` names, if any.
fn Lowerer::carray(self : Lowerer, x : String) -> Array[String]? {
  match self.scoped(x) {
    Some(u) => self.carrays.get(u)
    None => None
  }
}

///|
/// A function value that is one of `alts`, chosen by the Int variable `tag`.
fn Lowerer::union_of(self : Lowerer, tag : String, alts : Array[String]) -> String {
  if alts.length() == 1 {
    return alts[0]
  }
  let c0 = self.closures.get(alts[0]).unwrap()
  let h = self.fresh_handle("__fu", fn_marker)
  self.closures.set(h, {
    params: c0.params,
    ret: c0.ret,
    body: { stmts: [], tail: None },
    scopes: [],
    union: Some((tag, alts)),
  })
  h
}

///|
/// Replace the closure-valued results of `e` by markers feeding sink `s`.
fn Lowerer::mark(self : Lowerer, e : Expr, s : Int) -> Expr {
  match e {
    If(c, t, el) => If(c, self.mark_block(t, s), el.map(fn(b) { self.mark_block(b, s) }))
    Match(sc, arms) => Match(sc, arms.map(fn(a) { (a.0, a.1, self.mark(a.2, s)) }))
    BlockE(b) => BlockE(self.mark_block(b, s))
    _ => {
      let k = self.marks.length()
      self.marks.push((e, s))
      Call("__ad_close", [Num(k.to_string(), false)])
    }
  }
}

///|
fn Lowerer::mark_block(self : Lowerer, b : Block, s : Int) -> Block {
  { stmts: self.mark_returns(b, s).stmts, tail: b.tail.map(fn(e) { self.mark(e, s) }) }
}

///|
/// Mark the values of `return`s in a block (whose tail is kept).
fn Lowerer::mark_returns(self : Lowerer, b : Block, s : Int) -> Block {
  let go = fn(x : Block) { self.mark_returns(x, s) }
  let stmts = b.stmts.map(fn(st) {
    match st {
      Return(Some(e)) => Return(Some(self.mark(e, s)))
      While(c, x) => While(c, go(x))
      ForRange(v, lo, hi, inc, x) => ForRange(v, lo, hi, inc, go(x))
      ForC(v, i, c, u, x) => ForC(v, i, c, u, go(x))
      ForEach(i, v, a, x) => ForEach(i, v, a, go(x))
      Guard(c, x) => Guard(c, go(x))
      ExprS(If(c, t, el)) => ExprS(If(c, go(t), el.map(go)))
      ExprS(BlockE(x)) => ExprS(BlockE(go(x)))
      _ => st
    }
  })
  { stmts, tail: b.tail }
}

///|
/// Evaluate a function-valued expression to a closure handle.
fn Lowerer::closure_expr(
  self : Lowerer,
  e : Expr,
  out : Array[IStmt],
) -> String raise ParseError {
  if self.closure_of(e) is Some(h) {
    return h
  }
  match e {
    Index(Var(fs), i) if self.carray(fs) is Some(hs) => {
      let tag = match self.lower_expr(i, TInt, out) {
        IVar(v) => v
        iv => {
          let v = self.fresh("__ctag", TInt)
          out.push(IAssign(v, iv))
          v
        }
      }
      return self.union_of(tag, hs)
    }
    Labeled(_, x) => return self.closure_expr(x, out)
    _ => ()
  }
  let s = self.sinks.length()
  self.sinks.push([])
  let tag = self.fresh("__ctag", TInt)
  match e {
    Call(f, args) if self.closure_handle(f) is Some(h) =>
      self.call_returning_closure(h, srcs(args), tag, s, out)
    Method(r, "__call", args) => {
      let h = self.closure_expr(r, out)
      self.call_returning_closure(h, srcs(args), tag, s, out)
    }
    If(_, _, _) | Match(_, _) | BlockE(_) =>
      self.assign_into(self.mark(e, s), [tag], out)
    _ => raise self.err("expected a function value here")
  }
  let alts = self.sinks.pop().unwrap()
  if alts.length() == 0 {
    raise self.err("expected a function value here")
  }
  self.union_of(tag, alts)
}

///|
/// Inline a call of closure `h` whose result is itself a function value.
fn Lowerer::call_returning_closure(
  self : Lowerer,
  h : String,
  args : Array[Arg],
  tag : String,
  s : Int,
  out : Array[IStmt],
) -> Unit raise ParseError {
  let c = self.closures.get(h).unwrap()
  if c.union is Some(_) {
    raise self.err(
      "calling a function value chosen at run time that returns a function is not supported",
    )
  }
  let h2 = self.fresh_handle("__fr", fn_marker)
  self.closures.set(h2, { ..c, body: self.mark_block(c.body, s) })
  self.inline_call(h2, args, [tag], out)
}

///|
/// The value of marker `__ad_close(k)`: the index of the closure it denotes
/// among its sink's alternatives.
fn Lowerer::lower_mark(
  self : Lowerer,
  k : Int,
  out : Array[IStmt],
) -> IExpr raise ParseError {
  let (ce, s) = self.marks[k]
  let h = self.closure_expr(ce, out)
  let alts = self.sinks[s]
  let off = alts.length()
  match self.closures.get(h).unwrap().union {
    Some((t, hs)) => {
      for x in hs {
        alts.push(x)
      }
      IBin("+", INum(off.to_string()), IVar(t))
    }
    None => {
      alts.push(h)
      INum(off.to_string())
    }
  }
}

///|
/// Call `body` with the function value `r` bound to the name `__fc`.
fn[T] Lowerer::with_callee(
  self : Lowerer,
  r : Expr,
  out : Array[IStmt],
  body : () -> T raise ParseError,
) -> T raise ParseError {
  let h = self.closure_expr(r, out)
  self.scopes.push(Map([("__fc", h)]))
  // (an error aborts the whole function, so the scope need not be popped)
  let v = body()
  self.scopes.pop() |> ignore
  v
}

///|
fn digits(s : String) -> Int {
  let mut k = 0
  for c in s {
    k = k * 10 + (c.to_int() - '0'.to_int())
  }
  k
}

///|
fn Lowerer::arg_hint(self : Lowerer, a : Arg) -> Ty? {
  match a {
    ASrc(e) => self.hint(e)
    AIr(_, t) => Some(t)
  }
}

///|
/// Result type of calling closure `h` with `args`.
fn Lowerer::closure_ret(self : Lowerer, h : String, args : Array[Arg]) -> Ty? {
  let c = self.closures.get(h).unwrap()
  if c.union is Some((_, alts)) {
    return self.closure_ret(alts[0], args)
  }
  if c.ret is Some(t) {
    return Some(t)
  }
  if self.hinting.contains(h) {
    return None
  }
  self.hinting.insert(h)
  let m : Map[String, Ty] = Map([])
  for i, p in c.params {
    let t = match p.1 {
      Some(t) => Some(t)
      None => if i < args.length() { self.arg_hint(args[i]) } else { None }
    }
    if t is Some(t) {
      m.set(p.0, t)
    }
  }
  // the body is typed in the closure's own scope
  let saved_scopes = self.scopes
  let saved_hints = self.hint_scopes.copy()
  self.scopes = c.scopes
  self.hint_scopes.clear()
  self.hint_scopes.push(m)
  let r = self.hint_block(c.body)
  self.hint_scopes.clear()
  for x in saved_hints {
    self.hint_scopes.push(x)
  }
  self.scopes = saved_scopes
  self.hinting.remove(h)
  r
}

///|
/// Inline a call of closure `h`: arguments are evaluated in the caller's
/// scope, the body in the closure's own scope; its result goes to `into`.
fn Lowerer::inline_call(
  self : Lowerer,
  h : String,
  args : Array[Arg],
  into : Array[String],
  out : Array[IStmt],
) -> Unit raise ParseError {
  let c = self.closures.get(h).unwrap()
  if c.union is Some((tag, alts)) {
    // evaluate the arguments once, then dispatch on the tag
    let args = args.map(fn(a) raise ParseError {
      match a {
        ASrc(Var(_) | Num(_, _) | BoolLit(_) | Lambda(_, _, _, _)) => a
        ASrc(x) =>
          match self.hint(x) {
            Some(TDouble | TInt | TBool as t) => {
              let v = self.fresh("__ua", t)
              out.push(IAssign(v, self.lower_expr(x, t, out)))
              AIr(IVar(v), t)
            }
            _ => a
          }
        AIr(_, _) => a
      }
    })
    let mut chain : Array[IStmt] = []
    for k = alts.length() - 1; k >= 0; k = k - 1 {
      let b = []
      self.inline_call(alts[k], args, into, b)
      chain = if k == alts.length() - 1 {
        b
      } else {
        [IIf(IBin("==", IVar(tag), INum(k.to_string())), b, chain)]
      }
    }
    for st in chain {
      out.push(st)
    }
    return
  }
  if c.params.length() != args.length() {
    raise self.err(
      "closure takes \{c.params.length()} argument(s) but \{args.length()} were given",
    )
  }
  if self.is_recursive(h) {
    return self.call_lifted(h, args, into, out)
  }
  if self.inlining.contains(h) {
    raise self.err("mutually recursive local functions are not supported")
  }
  let pm : Map[String, String] = Map([])
  for i, p in c.params {
    let (pn, pt) = p
    if pn.contains("__") {
      raise self.err("identifiers containing `__` are reserved (`\{pn}`)")
    }
    match args[i] {
      AIr(ie, t) => {
        let v = self.fresh(pn, t)
        out.push(IAssign(v, ie))
        pm.set(pn, v)
      }
      ASrc(a) =>
        match self.closure_value(a, out) {
          Some(ch) => pm.set(pn, ch)
          None => {
            let ty = match pt {
              Some(t) => t
              None =>
                match self.hint(a) {
                  Some(t) => t
                  None => TDouble
                }
            }
            match ty {
              TStruct(n) => {
                let r = self.lower_struct(a, Some(n), out)
                pm.set(pn, self.struct_handle(pn, r))
              }
              _ if ty.is_array() => pm.set(pn, self.avar(a, out))
              _ => {
                let v = self.fresh(pn, ty)
                out.push(IAssign(v, self.lower_expr(a, ty, out)))
                pm.set(pn, v)
              }
            }
          }
        }
    }
  }
  let saved_scopes = self.scopes
  let saved_rets = self.rets
  let saved_done = self.done
  let saved_loops = self.loops
  self.scopes = [..c.scopes, pm]
  self.rets = into
  self.done = None
  self.loops = []
  self.inlining.push(h)
  let body = self.lower_block(c.body, into)
  self.inlining.pop() |> ignore
  if self.done is Some(d) {
    out.push(IAssign(d, IBool(false)))
  }
  for s in body {
    out.push(s)
  }
  self.scopes = saved_scopes
  self.rets = saved_rets
  self.done = saved_done
  self.loops = saved_loops
}

///|
/// A handle for a lowered struct value: its owner when fresh, otherwise a new
/// handle sharing the fields (an alias, like MoonBit's reference semantics).
fn Lowerer::struct_handle(self : Lowerer, base : String, r : SRes) -> String {
  match r.owner {
    Some(o) => o
    None => {
      let h = self.fresh_handle(base, TStruct(r.n))
      self.svals.set(h, r.sv)
      h
    }
  }
}

///|
/// The array variable an expression denotes.
fn Lowerer::array_var(self : Lowerer, e : Expr) -> String raise ParseError {
  match e {
    Var(x) => {
      let u = self.lookup(x)
      if self.soa_of(self.types.get(u)) is Some(_) {
        raise self.err(
          "`\{x}` is an array of structs; only indexing, `.length()`, `for .. in` and passing it to functions are supported",
        )
      }
      if self.types.get(u) is Some(t) && t.is_array() {
        u
      } else {
        raise self.err("`\{x}` is not an array")
      }
    }
    _ => raise self.err("array arguments must be variables")
  }
}

///|
/// Evaluate a struct-valued expression.
fn Lowerer::lower_struct(
  self : Lowerer,
  e : Expr,
  expected : String?,
  out : Array[IStmt],
) -> SRes raise ParseError {
  match e {
    Var(x) if self.scoped(x) is None && self.variant(x) is Some((en, k)) =>
      self.build_enum(en, k, [], out)
    Call(f, args) if self.variant(f) is Some((en, k)) =>
      self.build_enum(en, k, args, out)
    Method(r, "__call", args) =>
      self.with_callee(r, out, fn() raise ParseError {
        self.lower_struct(Call("__fc", args), expected, out)
      })
    Var(x) => {
      let u = self.lookup(x)
      match (self.types.get(u), self.svals.get(u)) {
        (Some(TStruct(n)), Some(sv)) => { n, sv, owner: None }
        _ => raise self.err("`\{x}` is not a struct")
      }
    }
    Index(a, i) if self.soa_var(a) is Some((u, n)) => {
      let ii = self.atomize(self.lower_expr(i, TInt, out), TInt, out)
      self.soa_elem(u, n, ii, out)
    }
    Match(scrut, arms) => {
      let n = match self.hint(e) {
        Some(TStruct(n)) => n
        _ =>
          match expected {
            Some(n) => n
            None => raise self.err("cannot infer the type of this `match`")
          }
      }
      let tmp = self.new_struct("__s", n)
      self.lower_match(scrut, arms, [tmp], out)
      { n, sv: self.svals.get(tmp).unwrap(), owner: Some(tmp) }
    }
    Field(r, f) => {
      let pr = self.lower_struct(r, None, out)
      let ft = match self.struct_def(pr.n).fields.search_by(fn(x) { x.0 == f }) {
        Some(i) => self.struct_def(pr.n).fields[i].1
        None => raise self.err("`\{pr.n}` has no field `\{f}`")
      }
      match (ft, pr.sv.child(f)) {
        (TStruct(m), Some(c)) => { n: m, sv: c, owner: None }
        _ => raise self.err("field `\{f}` of `\{pr.n}` is not a struct")
      }
    }
    StructLit(nm, fields, spread) => {
      let sp = match spread {
        Some(x) => {
          let want = match nm {
            Some(n) => Some(n)
            None => expected
          }
          Some(self.lower_struct(x, want, out))
        }
        None => None
      }
      let n = match (nm, sp, expected) {
        (Some(n), _, _) => n
        (None, Some(r), _) => r.n
        (None, None, Some(n)) => n
        (None, None, None) =>
          match self.infer_struct(fields.map(fn(f) { f.0 })) {
            Some(n) => n
            None =>
              raise self.err("cannot infer the type of a struct literal; write `Name::{ .. }`")
          }
      }
      let sd = self.struct_def(n)
      for f in fields {
        if !sd.fields.iter().any(fn(x) { x.0 == f.0 }) {
          raise self.err("`\{n}` has no field `\{f.0}`")
        }
      }
      let tmp = self.new_struct("__s", n)
      let tsv = self.svals.get(tmp).unwrap()
      for fd in sd.fields {
        let target = tsv.child(fd.0).unwrap()
        let given = match fields.search_by(fn(x) { x.0 == fd.0 }) {
          Some(i) => Some(fields[i].1)
          None => None
        }
        match (given, target) {
          (Some(v), SLeaf(t)) if fd.1.is_array() =>
            out.push(IAssign(t, self.aref(v, out)))
          (Some(v), SLeaf(t)) => out.push(IAssign(t, self.lower_expr(v, fd.1, out)))
          (Some(v), SNode(m, _)) => {
            let r = self.lower_struct(v, Some(m), out)
            self.copy_struct(target, r.sv, out)
          }
          (None, _) =>
            match sp {
              Some(r) => self.copy_struct(target, r.sv.child(fd.0).unwrap(), out)
              None => raise self.err("missing field `\{fd.0}` in a `\{n}` literal")
            }
        }
      }
      { n, sv: tsv, owner: Some(tmp) }
    }
    Call(f, args) =>
      match self.closure_handle(f) {
        Some(h) => {
          let n = match self.closure_ret(h, srcs(args)) {
            Some(TStruct(n)) => n
            _ =>
              match expected {
                Some(n) => n
                None => raise self.err("`\{f}` does not return a struct")
              }
          }
          let tmp = self.new_struct("__s", n)
          self.inline_call(h, srcs(args), [tmp], out)
          { n, sv: self.svals.get(tmp).unwrap(), owner: Some(tmp) }
        }
        None => {
          let (iargs, sig, extra) = self.lower_call_args(f, args, out)
          guard sig.rets is [TStruct(n)] else {
            raise self.err("`\{f}` does not return a struct")
          }
          let tmp = self.new_struct("__s", n)
          let sv = self.svals.get(tmp).unwrap()
          let outs : Array[String?] = sv.leaves().map(fn(l) { Some(l.1) })
          out.push(ICallS([..outs, ..extra], sig.flat, iargs))
          { n, sv, owner: Some(tmp) }
        }
      }
    Method(_, _, _) if self.resolve_method(e) is Call(f, args) =>
      self.lower_struct(Call(f, args), expected, out)
    If(_, _, _) | BlockE(_) => {
      let n = match self.hint(e) {
        Some(TStruct(n)) => n
        _ =>
          match expected {
            Some(n) => n
            None => raise self.err("cannot infer the struct type of this expression")
          }
      }
      let tmp = self.new_struct("__s", n)
      match e {
        If(c, t, el) => {
          let cond = self.lower_expr(c, TBool, out)
          let then_ = self.lower_block(t, [tmp])
          let else_ = match el {
            Some(b) => self.lower_block(b, [tmp])
            None => raise self.err("`if` used as a value needs an `else`")
          }
          out.push(IIf(cond, then_, else_))
        }
        BlockE(b) =>
          for s in self.lower_block(b, [tmp]) {
            out.push(s)
          }
        _ => ()
      }
      { n, sv: self.svals.get(tmp).unwrap(), owner: Some(tmp) }
    }
    _ => raise self.err("expected a struct value")
  }
}

///|
/// `for i in 0..<n` over an index, in IR.
fn Lowerer::index_loop(
  self : Lowerer,
  n : IExpr,
  body : (IExpr, Array[IStmt]) -> Unit raise ParseError,
  out : Array[IStmt],
) -> Unit raise ParseError {
  let hi = self.fresh("__hi", TInt)
  out.push(IAssign(hi, n))
  let i = self.fresh("__it", TInt)
  out.push(IAssign(i, INum("0")))
  let b = []
  body(IVar(i), b)
  b.push(IAssign(i, IBin("+", IVar(i), INum("1"))))
  out.push(IWhile(IBin("<", IVar(i), IVar(hi)), b))
}

///|
/// The closure argument of an array method such as `xs.map(f)`.
fn Lowerer::closure_arg(
  self : Lowerer,
  m : String,
  e : Expr,
) -> String raise ParseError {
  match self.closure_of(e) {
    Some(h) => h
    None =>
      raise self.err(
        "the argument of `.\{m}()` must be a closure (`fn(x) { .. }`, `x => ..` or a local function)",
      )
  }
}

///|
/// `let ys = xs.map(f)` / `xs.mapi(f)` / `Array::makei(n, f)`.
fn Lowerer::lower_map(
  self : Lowerer,
  name : String,
  ann : Ty?,
  fixed : Bool,
  len : IExpr,
  h : String,
  args : (IExpr) -> Array[Arg],
  out : Array[IStmt],
) -> String raise ParseError {
  let probe = args(INum("0"))
  let elem = match ann {
    Some(TArray(t)) | Some(TFixedArray(t)) => t
    _ =>
      match self.closure_ret(h, probe) {
        Some(t) => t
        None => TDouble
      }
  }
  if !(elem is (TDouble | TInt | TBool) || is_diff_array(elem)) {
    raise self.err(
      "`\{name}`: only arrays of Double, Int, Bool or Double arrays can be built",
    )
  }
  let ty = if fixed { TFixedArray(elem) } else { TArray(elem) }
  let u = self.fresh(name, ty)
  let n = self.atomize(len, TInt, out)
  out.push(IAlloc(u, n, self.zero_elem(elem)))
  self.index_loop(
    n,
    fn(i, b) raise ParseError {
      let t = self.fresh("__m", elem)
      self.inline_call(h, args(i), [t], b)
      b.push(IStore(u, i, IVar(t)))
    },
    out,
  )
  u
}

///|
/// Initial element of a new array: zero, or an empty row for arrays of arrays.
fn Lowerer::zero_elem(self : Lowerer, elem : Ty) -> IExpr {
  if elem.is_array() {
    IVar(self.fresh("__empty", elem)) // never assigned: printed as `[]`
  } else {
    zero_of(elem)
  }
}

///|
/// An array-valued expression as an IR reference: a variable or a row `m[i]`
/// (new arrays are built into fresh variables).
fn Lowerer::aref(self : Lowerer, e : Expr, out : Array[IStmt]) -> IExpr raise ParseError {
  match e {
    Var(_) => IVar(self.array_var(e))
    Field(r, f) =>
      match self.soa_leaf(e, out) {
        Some((arr, i)) => IIndex(arr, i)
        None => {
          let pr = self.lower_struct(r, None, out)
          match pr.sv.child(f) {
            Some(SLeaf(v)) if self.types.get(v) is Some(t) && t.is_array() => IVar(v)
            _ => raise self.err("field `\{f}` of `\{pr.n}` is not an array")
          }
        }
      }
    Index(a, i) => {
      let av = self.avar(a, out)
      if !elem_type(self.types.get(av).unwrap()).is_array() {
        raise self.err("expected an array, found a number")
      }
      IIndex(av, self.lower_expr(i, TInt, out))
    }
    Method(src, "copy", []) => {
      let a = self.avar(src, out)
      let u = self.fresh("__a", self.types.get(a).unwrap())
      out.push(ICopy(u, a))
      IVar(u)
    }
    Call("Array::make" | "FixedArray::make" as ctor, [n, init]) => {
      let elem = match self.hint(init) {
        Some(t) => t
        None => TInt
      }
      let len = self.lower_expr(n, TInt, out)
      let iv = if elem.is_array() {
        self.aref(init, out)
      } else {
        self.lower_expr(init, elem, out)
      }
      let ty = if ctor == "Array::make" { TArray(elem) } else { TFixedArray(elem) }
      let u = self.fresh("__a", ty)
      out.push(IAlloc(u, len, iv))
      IVar(u)
    }
    ArrayLit(es) => {
      let ty = match self.hint(e) {
        Some(t) => t
        None => raise self.err("cannot infer the type of this array")
      }
      let elem = elem_type(ty)
      let vals = es.map(fn(x) raise ParseError {
        if elem.is_array() {
          IVar(self.avar(x, out))
        } else {
          self.atomize(self.lower_expr(x, elem, out), elem, out)
        }
      })
      let u = self.fresh("__a", ty)
      out.push(IAlloc(u, INum(es.length().to_string()), self.zero_elem(elem)))
      for i, v in vals {
        out.push(IStore(u, INum(i.to_string()), v))
      }
      IVar(u)
    }
    Call("Array::makei" | "FixedArray::makei" as ctor, [n, f]) => {
      let len = self.lower_expr(n, TInt, out)
      let h = self.closure_arg("makei", f)
      IVar(
        self.lower_map("__a", None, ctor == "FixedArray::makei", len, h, fn(i) {
          [AIr(i, TInt)]
        }, out),
      )
    }
    Method(recv, "map" | "mapi" as m, [f]) => {
      let a = self.avar(recv, out)
      let aty = self.types.get(a).unwrap()
      let elem = elem_type(aty)
      let h = self.closure_arg(m, f)
      IVar(
        self.lower_map(
          "__a",
          None,
          aty is TFixedArray(_),
          IIntr("length", [IVar(a)]),
          h,
          fn(i) {
            if m == "map" {
              [AIr(IIndex(a, i), elem)]
            } else {
              [AIr(i, TInt), AIr(IIndex(a, i), elem)]
            }
          },
          out,
        ),
      )
    }
    _ => raise self.err("unsupported array expression")
  }
}

///|
/// `aref` bound to a variable.
fn Lowerer::avar(self : Lowerer, e : Expr, out : Array[IStmt]) -> String raise ParseError {
  match self.aref(e, out) {
    IVar(v) => v
    r => {
      let u = self.fresh("__r", ity(self.types, r))
      out.push(IAssign(u, r))
      u
    }
  }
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
/// `x.m(args)` on a struct `x : T` with a source method `T::m` is the call
/// `T::m(x, args)`.
fn Lowerer::resolve_method(self : Lowerer, e : Expr) -> Expr {
  match e {
    Method(recv, m, args) =>
      match self.hint(recv) {
        Some(TStruct(n)) if self.call_sig("\{n}::\{m}") is Some(_) =>
          Call("\{n}::\{m}", [recv, ..args])
        _ => e
      }
    _ => e
  }
}

///|
fn Lowerer::call_sig(self : Lowerer, f : String) -> Sig? {
  match self.sigs.get(f) {
    Some(s) => Some(s)
    None =>
      match self.plain.get(f) {
        Some(s) => Some(s)
        None =>
          // a generic function (its instance is only known with arguments)
          self.mono.generics.get(f).map(fn(g) { sig_of_decl(g, g.name, []) })
      }
  }
}

///|
/// The instance of generic function `f` for the types of `args` (`f` itself
/// when it is not generic). Differentiable instances are queued for lowering.
fn Lowerer::instantiate(self : Lowerer, f : String, args : Array[Arg]) -> String {
  guard self.mono.generics.get(f) is Some(g) else { return f }
  let m : Map[String, Ty] = Map([])
  for i, p in g.params {
    if i < args.length() && self.arg_hint(args[i]) is Some(t) {
      unify(p.1, t, g.tparams, m)
    }
  }
  let (inst, shown) = instance_named(g, m)
  self.mono.shown.set(inst.name, shown)
  let inst = {
    ..inst,
    attrs: [{ mode: Differentiable, out_name: "", acts: [], targs: [], line: g.line }],
  }
  if self.mono.instances.contains(inst.name) {
    return inst.name
  }
  if g.body is None || !g.attrs.iter().any(fn(a) { a.mode == Differentiable }) {
    // not differentiable: calls go to the generic source function itself
    self.mono.instances.set(inst.name, inst)
    self.plain.set(inst.name, sig_of_decl(inst, g.name, []))
  } else {
    self.register_generated(inst)
  }
  inst.name
}

///|
/// A generated source function (generic instance, lifted local function) to
/// be lowered and differentiated like the others.
fn Lowerer::register_generated(self : Lowerer, inst : FnDecl) -> Unit {
  self.mono.instances.set(inst.name, inst)
  let flat = if uses_structs(inst) {
    flat_prefix + mangle(inst.name)
  } else {
    inst.name
  }
  let writes = struct_writes([..self.mono.decls, inst])
    .get(inst.name)
    .unwrap_or([])
  self.sigs.set(inst.name, sig_of_decl(inst, flat, writes))
  self.mono.queue.push(inst)
}

///|
/// What source name `x` means inside closure `c`.
fn Closure::resolve(self : Closure, x : String) -> String? {
  for i = self.scopes.length() - 1; i >= 0; i = i - 1 {
    if self.scopes[i].get(x) is Some(u) {
      return Some(u)
    }
  }
  None
}

///|
/// Whether closure `h` calls itself.
fn Lowerer::is_recursive(self : Lowerer, h : String) -> Bool {
  let c = self.closures.get(h).unwrap()
  let mut rec = false
  walk_block(c.body, fn(_) {  }, fn(e) {
    if e is Call(f, _) && c.resolve(f) == Some(h) {
      rec = true
    }
  })
  rec
}

///|
/// Lift recursive closure `h` out into a generated top-level function whose
/// extra parameters are the variables it captures. Returns the function and
/// the captured variables (unique names) to pass.
fn Lowerer::lift(
  self : Lowerer,
  h : String,
  args : Array[Arg],
) -> (String, Array[String]) raise ParseError {
  if self.mono.lifted.get(h) is Some(x) {
    return x
  }
  let c = self.closures.get(h).unwrap()
  let params = []
  for i, p in c.params {
    let t = match p.1 {
      Some(t) => t
      None =>
        match (self.arg_hint(args[i]), args[i]) {
          (Some(t), _) => t
          (None, ASrc(Num(_, false))) => TInt
          _ =>
            raise self.err(
              "cannot infer the type of parameter `\{p.0}` of a recursive local function; annotate it",
            )
        }
    }
    params.push((p.0, t))
  }
  let ret = match c.ret {
    Some(t) => t
    None =>
      match self.closure_ret(h, args) {
        Some(t) => t
        None =>
          raise self.err(
            "cannot infer the result type of a recursive local function; annotate it",
          )
      }
  }
  // names used in the body; those bound in the body are not captured
  let used : Array[String] = []
  let seen = Set([])
  let bound = Set(c.params.map(fn(p) { p.0 }))
  let assigned = []
  let self_names = Set([])
  walk_block(
    c.body,
    fn(s) {
      match s {
        Let(n, _, _, _) | ForRange(n, _, _, _, _) | ForC(n, _, _, _, _) =>
          bound.insert(n)
        LetTuple(ps, _) =>
          for p in ps {
            if p is Some(n) {
              bound.insert(n)
            }
          }
        ForEach(i, x, _, _) => {
          bound.insert(x)
          if i is Some(n) {
            bound.insert(n)
          }
        }
        Assign(n, _, _) => assigned.push(n)
        _ => ()
      }
    },
    fn(e) {
      match e {
        Var(x) | Call(x, _) =>
          if !seen.contains(x) {
            seen.insert(x)
            used.push(x)
          }
        Lambda(ps, _, _, _) =>
          for p in ps {
            bound.insert(p.0)
          }
        _ => ()
      }
    },
  )
  let caps = []
  for x in used {
    guard c.resolve(x) is Some(u) else { continue }
    if u == h {
      self_names.insert(x)
      continue
    }
    if c.params.iter().any(fn(p) { p.0 == x }) {
      continue
    }
    if self.closures.contains(u) {
      raise self.err(
        "a recursive local function cannot use the local function `\{x}`; make it a top-level function",
      )
    }
    if bound.contains(x) && self.types.get(u) is (Some(TDouble | TInt | TBool) | None) {
      // probably a body-local variable of the same name
      continue
    }
    match self.types.get(u) {
      Some(t) => caps.push((x, u, t))
      None => ()
    }
  }
  for n in assigned {
    if caps.iter().any(fn(cp) { cp.0 == n }) {
      raise self.err(
        "a recursive local function cannot assign the captured variable `\{n}`; pass it as a parameter and return the new value",
      )
    }
  }
  let fname = match self_names.iter().head() {
    Some(n) => n
    None => "local"
  }
  let mut name = lift_prefix + helper_base(self.decl.name) + "__" + fname
  let mut k = 1
  while self.mono.instances.contains(name) || self.sigs.contains(name) {
    name = lift_prefix + helper_base(self.decl.name) + "__" + fname + k.to_string()
    k += 1
  }
  let extra = caps.map(fn(cp) { Var(cp.0) })
  let body = map_block(c.body, fn(e) {
    match e {
      Call(f, a) if self_names.contains(f) => Call(name, [..a, ..extra])
      _ => e
    }
  })
  let decl : FnDecl = {
    vis: "",
    name,
    tparams: [],
    params: [..params, ..caps.map(fn(cp) { (cp.0, cp.2) })],
    ret,
    body: Some(body),
    attrs: [{ mode: Differentiable, out_name: "", acts: [], targs: [], line: self.decl.line }],
    line: self.decl.line,
  }
  self.register_generated(decl)
  let res = (name, caps.map(fn(cp) { cp.1 }))
  self.mono.lifted.set(h, res)
  res
}

///|
/// Call the lifted version of recursive closure `h`.
fn Lowerer::call_lifted(
  self : Lowerer,
  h : String,
  args : Array[Arg],
  into : Array[String],
  out : Array[IStmt],
) -> Unit raise ParseError {
  let (name, caps) = self.lift(h, args)
  let m : Map[String, String] = Map([])
  let es = []
  for k, a in args {
    match a {
      ASrc(e) => es.push(e)
      AIr(ie, t) => {
        let v = self.fresh("__la", t)
        out.push(IAssign(v, ie))
        m.set("__la\{k}", v)
        es.push(Var("__la\{k}"))
      }
    }
  }
  for k, u in caps {
    m.set("__lc\{k}", u)
    es.push(Var("__lc\{k}"))
  }
  self.scopes.push(m)
  let call = Call(name, es)
  if into.length() == 0 {
    self.lower_stmt(ExprS(call), out)
  } else {
    self.assign_into(call, into, out)
  }
  self.scopes.pop() |> ignore
}

///|
/// Best-effort type of a source expression; `None` for flexible integer literals.
fn Lowerer::hint(self : Lowerer, e : Expr) -> Ty? {
  match e {
    Num(_, true) => Some(TDouble)
    Num(_, false) => None
    BoolLit(_) => Some(TBool)
    Var("@math.PI" | "@math.pi") => Some(TDouble)
    Var(x) if self.scoped(x) is None && self.variant(x) is Some((en, _)) =>
      Some(TStruct(en))
    Call(f, _) if self.variant(f) is Some((en, _)) => Some(TStruct(en))
    Call("__ad_close", _) => Some(TInt)
    Var(x) =>
      match self.ty_of_var(x) {
        Some(t) => Some(t)
        None if self.call_sig(x) is Some(_) => Some(fn_marker)
        None => None
      }
    Method(r, "__call", args) =>
      match r {
        Index(Var(fs), _) if self.carray(fs) is Some(hs) =>
          self.closure_ret(hs[0], srcs(args))
        _ =>
          match self.hint(r) {
            Some(TFunc(_, ret)) if ret != TUnit => Some(ret)
            _ => None
          }
      }
    Match(scrut, arms) => {
      let st = self.hint(scrut)
      let mut unit = false
      for a in arms {
        let m : Map[String, Ty] = Map([])
        self.pat_bind_types(a.0, st, m)
        self.hint_scopes.push(m)
        let r = self.hint(a.2)
        self.hint_scopes.pop() |> ignore
        match r {
          Some(TUnit) => unit = true
          Some(t) => return Some(t)
          None => ()
        }
      }
      if unit {
        Some(TUnit)
      } else {
        None
      }
    }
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
      } else if f == "Array::make" && args.length() == 2 {
        self.hint(args[1]).map(fn(t) { TArray(t) })
      } else if f == "FixedArray::make" && args.length() == 2 {
        self.hint(args[1]).map(fn(t) { TFixedArray(t) })
      } else if f.has_prefix("Double::") {
        if f == "Double::to_int" {
          Some(TInt)
        } else {
          Some(TDouble)
        }
      } else if self.closure_handle(f) is Some(h) {
        self.closure_ret(h, srcs(args))
      } else {
        match self.call_sig(self.instantiate(f, srcs(args))) {
          Some({ rets: [t], .. }) => Some(t)
          _ => None
        }
      }
    Method(_, _, _) if self.resolve_method(e) is Call(f, args) =>
      self.hint(Call(f, args))
    Method(_, "fold", [Labeled(_, init), _]) | Method(_, "fold", [init, _]) =>
      self.hint(init)
    Method(_, "length" | "to_int", _) => Some(TInt)
    Method(r, "copy" | "min" | "max", _) => self.hint(r)
    Method(_, _, _) => Some(TDouble)
    Index(a, _) =>
      match self.hint(a) {
        Some(TArray(t)) | Some(TFixedArray(t)) => Some(t)
        _ => None
      }
    Field(r, f) => self.field_type(self.hint(r), f)
    StructLit(Some(n), _, _) => Some(TStruct(n))
    StructLit(None, fields, spread) =>
      match spread {
        Some(x) => self.hint(x)
        None => self.infer_struct(fields.map(fn(f) { f.0 })).map(fn(n) { TStruct(n) })
      }
    Lambda(ps, ret, _, _) =>
      Some(TFunc(ps.map(fn(p) { p.1.unwrap_or(TDouble) }), ret.unwrap_or(TUnit)))
    Labeled(_, x) => self.hint(x)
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
      match self.soa_var(recv) {
        Some((u, _)) => self.soa_len(u)
        None => IIntr("length", [IVar(self.avar(recv, out))])
      }
    ("fold", [Labeled("init", init), f]) | ("fold", [init, f]) => {
      let a = self.avar(recv, out)
      let elem = elem_type(self.types.get(a).unwrap())
      let h = self.closure_arg("fold", f)
      let t = match self.hint(init) {
        Some(t) => t
        None => expected
      }
      let acc = self.fresh("__acc", t)
      out.push(IAssign(acc, self.lower_expr(init, t, out)))
      self.index_loop(
        IIntr("length", [IVar(a)]),
        fn(i, b) raise ParseError {
          self.inline_call(h, [AIr(IVar(acc), t), AIr(IIndex(a, i), elem)], [
            acc,
          ], b)
        },
        out,
      )
      IVar(acc)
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
        let u = self.lookup(x)
        if self.closures.contains(u) || self.carrays.contains(u) {
          raise self.err("the function value `\{x}` is used where a number is expected")
        }
        if self.types.get(u) is Some(TStruct(_)) {
          raise self.err("the struct `\{x}` is used where a number is expected")
        }
        IVar(u)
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
    Call("__ad_close", [Num(k, false)]) =>
      self.lower_mark(digits(k), out)
    Call(f, args) => self.lower_call(f, args, expected, out)
    Method(Var(x), "length", []) if self.carray(x) is Some(hs) =>
      INum(hs.length().to_string())
    Method(r, "__call", args) =>
      self.with_callee(r, out, fn() raise ParseError {
        self.lower_expr(Call("__fc", args), expected, out)
      })
    Method(_, _, _) if self.resolve_method(e) is Call(f, args) =>
      self.lower_call(f, args, expected, out)
    Method(recv, m, args) => self.lower_method(recv, m, args, expected, out)
    Index(arr, idx) => {
      let u = self.avar(arr, out)
      if elem_type(self.types.get(u).unwrap()).is_array() {
        raise self.err("an array row is used where a number is expected")
      }
      IIndex(u, self.lower_expr(idx, TInt, out))
    }
    Field(_, _) if self.soa_leaf(e, out) is Some((arr, i)) => IIndex(arr, i)
    Field(r, f) => {
      let pr = self.lower_struct(r, None, out)
      match pr.sv.child(f) {
        Some(SLeaf(v)) => IVar(v)
        Some(SNode(_, _)) =>
          raise self.err("the struct field `.\{f}` is used where a number is expected")
        None => raise self.err("`\{pr.n}` has no field `\{f}`")
      }
    }
    StructLit(_, _, _) =>
      raise self.err("a struct literal is used where a number is expected")
    Lambda(_, _, _, _) =>
      raise self.err("closures can only be bound with `let` or passed to array methods")
    Labeled(l, _) => raise self.err("labeled argument `\{l}=` is not supported here")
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
    Match(scrut, arms) => {
      let ty = match self.hint(e) {
        Some(TUnit) | None => expected
        Some(ty) => ty
      }
      let tmp = self.fresh("__mt", ty)
      self.lower_match(scrut, arms, [tmp], out)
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
  if f == "Default::default" && args.length() == 0 {
    match expected {
      TDouble => return INum("0.0")
      TInt => return INum("0")
      TBool => return IBool(false)
      _ => ()
    }
  }
  if f == "Double::default" && args.length() == 0 {
    return INum("0.0")
  }
  if f == "Int::default" && args.length() == 0 {
    return INum("0")
  }
  if f == "Bool::default" && args.length() == 0 {
    return IBool(false)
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
  if self.closure_handle(f) is Some(h) {
    let t = match self.closure_ret(h, srcs(args)) {
      Some(TUnit) | None => expected
      Some(t) => t
    }
    if t is (TStruct(_) | TTuple(_)) {
      raise self.err("`\{f}` does not return a number")
    }
    let tmp = self.fresh("__call", t)
    self.inline_call(h, srcs(args), [tmp], out)
    return IVar(tmp)
  }
  let (iargs, sig, extra) = self.lower_call_args(f, args, out)
  if sig.rets is [TStruct(_)] {
    raise self.err("the struct result of `\{f}` is used where a number is expected")
  }
  if sig.rets is [t] && t != TUnit {
    let tmp = self.fresh("__call", t)
    out.push(ICallS([Some(tmp), ..extra], sig.flat, iargs))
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
) -> (Array[IExpr], Sig, Array[String?]) raise ParseError {
  let f = self.instantiate(f, srcs(args))
  let sig = match self.sigs.get(f) {
    Some(sig) if sig.flat == "" =>
      raise self.err(
        "`\{f}` returns an array of structs; calling it from differentiated code is not supported",
      )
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
  let extra = []
  for i, a in args {
    let pty = sig.params[i]
    if a is Labeled(l, _) {
      raise self.err("labeled argument `\{l}=` is not supported")
    }
    match pty {
      TStruct(n) => {
        let r = self.lower_struct(a, Some(n), out)
        if r.n != n {
          raise self.err("expected a `\{n}` but got a `\{r.n}`")
        }
        for l in r.sv.leaves() {
          iargs.push(IVar(l.1))
        }
        // a callee that writes the struct returns its writable fields
        if sig.writes.contains(i) {
          let leaves = r.sv.leaves()
          for k, info in struct_leaves(self.structs, n) {
            if info.2 && !info.1.is_array() {
              extra.push(if r.owner is None { Some(leaves[k].1) } else { None })
            }
          }
        }
      }
      TArray(TStruct(n)) | TFixedArray(TStruct(n)) if self.structs.contains(n) =>
        match self.soa_var(a) {
          Some((u, m)) if m == n =>
            for l in self.svals.get(u).unwrap().leaves() {
              iargs.push(IVar(l.1))
            }
          _ => raise self.err("expected a variable of type `\{pty.to_moonbit()}`")
        }
      _ if pty.is_array() => iargs.push(IVar(self.avar(a, out)))
      _ => iargs.push(self.lower_expr(a, pty, out))
    }
  }
  (iargs, sig, extra)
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
    IndexAssign(a, i, _, e) =>
      expr_jumps(Index(a, i), in_nested_loop) || expr_jumps(e, in_nested_loop)
    FieldAssign(i, _, e) =>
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
    Match(s, arms) =>
      expr_jumps(s, nested) ||
      arms
      .iter()
      .any(fn(a) {
        expr_jumps(a.2, nested) ||
        (match a.1 {
          Some(g) => expr_jumps(g, nested)
          None => false
        })
      })
    Bin(_, a, b) | Index(a, b) => expr_jumps(a, nested) || expr_jumps(b, nested)
    Un(_, a) | Field(a, _) | Labeled(_, a) => expr_jumps(a, nested)
    Call(_, args) | Tuple(args) | ArrayLit(args) =>
      args.iter().any(fn(a) { expr_jumps(a, nested) })
    StructLit(_, fs, sp) =>
      fs.iter().any(fn(f) { expr_jumps(f.1, nested) }) ||
      (match sp {
        Some(x) => expr_jumps(x, nested)
        None => false
      })
    Lambda(_, _, _, _) => false // a `return` inside leaves the closure only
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
/// Call outputs for result targets: a struct target receives one output per
/// scalar field.
fn Lowerer::call_outs(self : Lowerer, vs : Array[String]) -> Array[String?] {
  let outs = []
  for v in vs {
    match self.svals.get(v) {
      Some(sv) =>
        for l in sv.leaves() {
          outs.push(Some(l.1))
        }
      None => outs.push(Some(v))
    }
  }
  outs
}

///|
/// Evaluate `e` (a tuple when there are several targets) into `vs`.
fn Lowerer::assign_into(
  self : Lowerer,
  e : Expr,
  vs : Array[String],
  out : Array[IStmt],
) -> Unit raise ParseError {
  let e = self.resolve_method(e)
  if e is Method(r, "__call", args) {
    return self.with_callee(r, out, fn() raise ParseError {
      self.assign_into(Call("__fc", args), vs, out)
    })
  }
  let jumps = expr_jumps(e, false)
  let stmts = []
  match e {
    Tuple(es) if vs.length() > 1 => {
      if es.length() != vs.length() {
        raise self.err("expected a tuple of \{vs.length()} values")
      }
      // evaluate all components before assigning any result
      let tmps : Array[(IExpr?, SVal?)] = []
      for i, x in es {
        match self.types.get(vs[i]).unwrap() {
          TStruct(n) => {
            let r = self.lower_struct(x, Some(n), out)
            let sv = if r.owner is Some(_) {
              r.sv
            } else {
              let t = self.new_struct("__s", n)
              let tsv = self.svals.get(t).unwrap()
              self.copy_struct(tsv, r.sv, out)
              tsv
            }
            tmps.push((None, Some(sv)))
          }
          ty =>
            tmps.push(
              (Some(self.atomize(self.lower_expr(x, ty, out), ty, out)), None),
            )
        }
      }
      for i, v in vs {
        match tmps[i] {
          (Some(x), _) => stmts.push(IAssign(v, x))
          (_, Some(sv)) => self.copy_struct(self.svals.get(v).unwrap(), sv, stmts)
          _ => ()
        }
      }
    }
    Call(f, args) if vs.length() > 1 && self.closure_handle(f) is Some(h) =>
      self.inline_call(h, srcs(args), vs, out)
    Call(f, args) if vs.length() > 1 => {
      let (iargs, sig, extra) = self.lower_call_args(f, args, out)
      if sig.rets.length() != vs.length() {
        raise self.err("`\{f}` returns \{sig.rets.length()} values")
      }
      stmts.push(ICallS([..self.call_outs(vs), ..extra], sig.flat, iargs))
    }
    Match(scrut, arms) if vs.length() > 1 =>
      self.lower_match(scrut, arms, vs, stmts)
    If(c, t, Some(el)) if vs.length() > 1 => {
      let cond = self.lower_expr(c, TBool, out)
      stmts.push(IIf(cond, self.lower_block(t, vs), self.lower_block(el, vs)))
    }
    BlockE(b) if vs.length() > 1 =>
      for st in self.lower_block(b, vs) {
        stmts.push(st)
      }
    _ if vs.length() > 1 =>
      raise self.err("expected a tuple of \{vs.length()} values")
    _ =>
      match self.types.get(vs[0]).unwrap() {
        TStruct(n) => {
          let r = self.lower_struct(e, Some(n), out)
          self.copy_struct(self.svals.get(vs[0]).unwrap(), r.sv, stmts)
        }
        ty if ty.is_array() => stmts.push(IAssign(vs[0], self.aref(e, out)))
        ty => {
          let iv = self.lower_expr(e, ty, out)
          stmts.push(IAssign(vs[0], iv))
        }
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
/// A fresh target for a value of type `t` (a struct handle for structs).
fn Lowerer::target(self : Lowerer, base : String, t : Ty) -> String raise ParseError {
  match t {
    TStruct(n) => self.new_struct(base, n)
    TTuple(_) | TUnit => raise self.err("unsupported value type `\{t.to_moonbit()}`")
    _ => self.fresh(base, t)
  }
}

///|
fn Lowerer::lower_stmt(
  self : Lowerer,
  s : Stmt,
  out : Array[IStmt],
) -> Unit raise ParseError {
  // method calls on structs are calls of `T::m`
  let s = match s {
    Let(n, m, t, e) => Let(n, m, t, self.resolve_method(e))
    LetTuple(p, e) => LetTuple(p, self.resolve_method(e))
    ExprS(e) => ExprS(self.resolve_method(e))
    s => s
  }
  match s {
    ExprS(Method(r, "__call", args)) | Let("_", _, _, Method(r, "__call", args)) =>
      self.with_callee(r, out, fn() raise ParseError {
        self.lower_stmt(ExprS(Call("__fc", args)), out)
      })
    LetTuple(pats, Method(r, "__call", args)) =>
      self.with_callee(r, out, fn() raise ParseError {
        self.lower_stmt(LetTuple(pats, Call("__fc", args)), out)
      })
    Let(name, _, ann, ArrayLit(es)) if (match ann {
        Some(t) => Some(t)
        None => self.hint(ArrayLit(es))
      })
      is Some(TArray(TFunc(_, _)) | TFixedArray(TFunc(_, _))) => {
      let hs = []
      for x in es {
        hs.push(self.closure_expr(x, out))
      }
      if name.contains("__") {
        raise self.err("identifiers containing `__` are reserved (`\{name}`)")
      }
      let u = self.fresh_handle(name, TArray(fn_marker))
      self.carrays.set(u, hs)
      self.bind_as(name, u)
    }
    Let(name, _, ann, value) if !(value is Lambda(_, _, _, _)) &&
      (ann is Some(TFunc(_, _)) || self.hint(value) is Some(TFunc(_, _))) => {
      let h = self.closure_expr(value, out)
      self.bind_as(name, h)
    }
    Let(name, _, ann, value) if self.soa_of(
        match ann {
          Some(t) => Some(t)
          None => self.hint(value)
        },
      )
      is Some(n) => self.lower_soa_let(name, n, value, out)
    Let(name, _, _, Lambda(ps, ret, body, self_name)) => {
      if name.contains("__") {
        raise self.err("identifiers containing `__` are reserved (`\{name}`)")
      }
      let h = self.def_closure(name, ps, ret, body, self_name)
      self.bind_as(name, h)
    }
    Let(name, _, ann, Method(recv, "map" | "mapi" as m, [f])) => {
      let a = self.avar(recv, out)
      let aty = self.types.get(a).unwrap()
      let elem = elem_type(aty)
      let h = self.closure_arg(m, f)
      let u = self.lower_map(
        name,
        ann,
        aty is TFixedArray(_),
        IIntr("length", [IVar(a)]),
        h,
        fn(i) {
          if m == "map" {
            [AIr(IIndex(a, i), elem)]
          } else {
            [AIr(i, TInt), AIr(IIndex(a, i), elem)]
          }
        },
        out,
      )
      self.bind_as(name, u)
    }
    Let(name, _, ann, Call("Array::makei" | "FixedArray::makei" as ctor, [n, f])) => {
      let len = self.lower_expr(n, TInt, out)
      let h = self.closure_arg("makei", f)
      let u = self.lower_map(
        name,
        ann,
        ctor == "FixedArray::makei",
        len,
        h,
        fn(i) { [AIr(i, TInt)] },
        out,
      )
      self.bind_as(name, u)
    }
    ExprS(Method(recv, "each" | "eachi" as m, [f])) => {
      let a = self.avar(recv, out)
      let elem = elem_type(self.types.get(a).unwrap())
      let h = self.closure_arg(m, f)
      self.index_loop(
        IIntr("length", [IVar(a)]),
        fn(i, b) raise ParseError {
          let args = if m == "each" {
            [AIr(IIndex(a, i), elem)]
          } else {
            [AIr(i, TInt), AIr(IIndex(a, i), elem)]
          }
          self.inline_call(h, args, [], b)
        },
        out,
      )
    }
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
      let iv = if elem.is_array() {
        self.aref(init, out) // every element is the same row
      } else {
        self.lower_expr(init, elem, out)
      }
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
        if elem.is_array() {
          vals.push(IVar(self.avar(e, out)))
        } else {
          vals.push(self.lower_expr(e, elem, out))
        }
      }
      let u = self.bind(name, ty)
      out.push(IAlloc(u, INum(es.length().to_string()), self.zero_elem(elem)))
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
    LetTuple(pats, Call(f, args)) if self.closure_handle(f) is Some(h) => {
      let ts = match self.closure_ret(h, srcs(args)) {
        Some(TTuple(ts)) if ts.length() == pats.length() => ts
        _ =>
          raise self.err("`\{f}` does not return a tuple of \{pats.length()} values")
      }
      let vs = []
      for i, p in pats {
        vs.push(self.target(p.unwrap_or("__ign"), ts[i]))
      }
      self.inline_call(h, srcs(args), vs, out)
      for i, p in pats {
        if p is Some(name) {
          self.bind_as(name, vs[i])
        }
      }
    }
    LetTuple(pats, Call(f, args)) => {
      let (iargs, sig, extra) = self.lower_call_args(f, args, out)
      if sig.rets.length() != pats.length() {
        raise self.err(
          "`\{f}` returns \{sig.rets.length()} values but the pattern has \{pats.length()}",
        )
      }
      let outs = []
      let binds = []
      for i, p in pats {
        match (p, sig.rets[i]) {
          (None, TStruct(n)) =>
            for _ in struct_leaves(self.structs, n) {
              outs.push(None)
            }
          (None, _) => outs.push(None)
          (Some(name), t) => {
            let v = self.target(name, t)
            for o in self.call_outs([v]) {
              outs.push(o)
            }
            binds.push((name, v))
          }
        }
      }
      out.push(ICallS([..outs, ..extra], sig.flat, iargs))
      for b in binds {
        self.bind_as(b.0, b.1)
      }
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
          if vals[i].1 is (TStruct(_) | TTuple(_)) {
            raise self.err("tuple components must be numbers or booleans")
          }
          let u = self.bind(name, vals[i].1)
          out.push(IAssign(u, vals[i].0))
        }
      }
    }
    LetTuple(_, _) =>
      raise self.err("tuple patterns must bind a function call or a tuple")
    Let("_", _, _, Call(f, args)) | ExprS(Call(f, args)) if self.closure_handle(f)
      is Some(h) => {
      let into = match self.closure_ret(h, srcs(args)) {
        Some(TUnit) | None => []
        Some(TTuple(ts)) => ts.map(fn(t) raise ParseError { self.target("__ign", t) })
        Some(t) => [self.target("__ign", t)]
      }
      self.inline_call(h, srcs(args), into, out)
    }
    Let("_", _, _, Call(f, args)) if self.call_sig(f) is Some(_) => {
      let (iargs, sig, extra) = self.lower_call_args(f, args, out)
      let outs = []
      for t in sig.rets {
        match t {
          TStruct(n) =>
            for _ in struct_leaves(self.structs, n) {
              outs.push(None)
            }
          _ => outs.push(None)
        }
      }
      out.push(ICallS([..outs, ..extra], sig.flat, iargs))
    }
    Let(name, is_mut, ann, value) => {
      let ty = match ann {
        Some(t) => t
        None =>
          match self.hint(value) {
            Some(t) => t
            None => TInt
          }
      }
      if ty is TStruct(n) {
        let r = self.lower_struct(value, Some(n), out)
        if r.owner is None && is_mut {
          // a `let mut` struct is a copy (it may be reassigned as a whole)
          let h = self.new_struct(name, r.n)
          self.copy_struct(self.svals.get(h).unwrap(), r.sv, out)
          self.bind_as(name, h)
        } else {
          self.bind_as(name, self.struct_handle(name, r))
        }
        return
      }
      if ty.is_array() {
        // `let r = m[i]` / `let a = b`: a reference to the same array
        let r = self.aref(value, out)
        let u = self.bind(name, ty)
        out.push(IAssign(u, r))
        return
      }
      let iv = self.lower_expr(value, ty, out)
      let u = self.bind(name, ty)
      out.push(IAssign(u, iv))
    }
    Assign(name, op, value) => {
      let u = self.lookup_mut(name)
      if self.closures.contains(u) {
        raise self.err("cannot assign to the closure `\{name}`")
      }
      let ty = self.types.get(u).unwrap()
      if ty is TStruct(n) {
        if op != "=" {
          raise self.err("`\{op}` is not supported on structs")
        }
        let r = self.lower_struct(value, Some(n), out)
        self.copy_struct(self.svals.get(u).unwrap(), r.sv, out)
        return
      }
      if ty.is_array() {
        if op != "=" {
          raise self.err("`\{op}` is not supported on arrays")
        }
        out.push(IAssign(u, self.aref(value, out)))
        return
      }
      let iv = self.lower_expr(desugar_op(op, Var(name), value), ty, out)
      out.push(IAssign(u, iv))
    }
    IndexAssign(base, idx, op, value) if self.soa_var(base) is Some((u, n)) => {
      if op != "=" {
        raise self.err("`\{op}` is not supported on structs")
      }
      let ii = self.atomize(self.lower_expr(idx, TInt, out), TInt, out)
      let r = self.lower_struct(value, Some(n), out)
      let dst = self.svals.get(u).unwrap().leaves()
      for k, l in r.sv.leaves() {
        out.push(IStore(dst[k].1, ii, IVar(l.1)))
      }
    }
    IndexAssign(base, idx, op, value) => {
      let u = match base {
        Var(name) => self.lookup_mut(name)
        _ => self.avar(base, out)
      }
      let elem = match self.types.get(u) {
        Some(TArray(t)) | Some(TFixedArray(t)) => t
        _ => raise self.err("indexing a value that is not an array")
      }
      let ii = self.lower_expr(idx, TInt, out)
      if elem.is_array() {
        if op != "=" {
          raise self.err("`\{op}` is not supported on arrays")
        }
        out.push(IStore(u, ii, IVar(self.avar(value, out))))
        return
      }
      // `a[i] op= v` reads the same element (`u` already holds the row)
      self.scopes.push(Map([("__arr", u)]))
      let iv = self.lower_expr(
        desugar_op(op, Index(Var("__arr"), idx), value),
        elem,
        out,
      )
      self.scopes.pop() |> ignore
      out.push(IStore(u, ii, iv))
    }
    FieldAssign(lhs, op, value) if self.soa_leaf(lhs, out) is Some((arr, i)) => {
      let elem = elem_type(self.types.get(arr).unwrap())
      let i = self.atomize(i, TInt, out)
      if elem.is_array() {
        if op != "=" {
          raise self.err("`\{op}` is not supported on arrays")
        }
        out.push(IStore(arr, i, IVar(self.avar(value, out))))
      } else {
        // `ps[i].x op= v`: the element is read through the same index
        let iv = self.lower_expr(desugar_op(op, lhs, value), elem, out)
        out.push(IStore(arr, i, iv))
      }
    }
    FieldAssign(Field(base, f) as lhs, op, value) => {
      let pr = self.lower_struct(base, None, out)
      if pr.owner is Some(_) {
        raise self.err("cannot assign to a field of a temporary struct")
      }
      let sd = self.struct_def(pr.n)
      let fd = match sd.fields.search_by(fn(x) { x.0 == f }) {
        Some(i) => sd.fields[i]
        None => raise self.err("`\{pr.n}` has no field `\{f}`")
      }
      if !fd.2 {
        raise self.err("field `\{f}` of `\{pr.n}` is not `mut`")
      }
      if pr.sv.child(f).unwrap().leaves().iter().any(fn(l) { self.snaps.contains(l.1) }) {
        raise self.err(
          "this struct is a copy of an array element; write the field through the array (`xs[i].\{f} = ..`)",
        )
      }
      match (pr.sv.child(f).unwrap(), fd.1) {
        (SLeaf(v), ty) =>
          out.push(
            IAssign(v, self.lower_expr(desugar_op(op, lhs, value), ty, out)),
          )
        (target, TStruct(m)) => {
          if op != "=" {
            raise self.err("`\{op}` is not supported on structs")
          }
          let r = self.lower_struct(value, Some(m), out)
          self.copy_struct(target, r.sv, out)
        }
        _ => ()
      }
    }
    FieldAssign(_, _, _) => raise self.err("unsupported assignment target")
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
    ExprS(Match(scrut, arms)) => self.lower_match(scrut, arms, [], out)
    ExprS(Call(f, args)) if self.call_sig(f) is Some({ rets: [], .. }) => {
      let (iargs, sig, extra) = self.lower_call_args(f, args, out)
      out.push(ICallS(extra, sig.flat, iargs))
    }
    ExprS(Call("ignore", [_])) => ()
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
    ForEach(idx, x, Var(fs), body) if self.carray(fs) is Some(hs) => {
      self.scopes.push(Map([]))
      let i = match idx {
        Some(n) => self.bind(n, TInt)
        None => self.fresh("__it", TInt)
      }
      out.push(IAssign(i, INum("0")))
      let n = hs.length().to_string()
      self.lower_loop(
        fn(_) { IBin("<", IVar(i), INum(n)) },
        body,
        fn(_) raise ParseError { self.bind_as(x, self.union_of(i, hs)) },
        fn(b) { b.push(IAssign(i, IBin("+", IVar(i), INum("1")))) },
        out,
      )
      self.scopes.pop() |> ignore
    }
    ForEach(idx, x, arr, body) if self.soa_var(arr) is Some((u, n)) => {
      let hi_var = self.fresh("__hi", TInt)
      out.push(IAssign(hi_var, self.soa_len(u)))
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
          let r = self.soa_elem(u, n, IVar(i), b)
          self.bind_as(x, r.owner.unwrap())
        },
        fn(b) { b.push(IAssign(i, IBin("+", IVar(i), INum("1")))) },
        out,
      )
      self.scopes.pop() |> ignore
    }
    ForEach(idx, x, arr, body) => {
      let a = self.avar(arr, out)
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
    (Some(Method(_, _, _) as e), []) => self.lower_stmt(ExprS(e), out)
    (Some(Match(_, _) as e), []) => self.lower_stmt(ExprS(e), out)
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
  /// the name to call in the IR (struct parameters and results are passed
  /// as scalars, so functions with structs get a flattened copy); `""` for a
  /// function that cannot be called from differentiated code
  flat : String
  /// struct parameters the function may write: their writable fields are
  /// returned as extra results
  writes : Array[Int]
}

///|
fn ret_components(t : Ty) -> Array[Ty] {
  match t {
    TUnit => []
    TTuple(ts) => ts
    t => [t]
  }
}

///|
fn sig_of_decl(d : FnDecl, flat : String, writes : Array[Int]) -> Sig {
  { params: d.params.map(fn(p) { p.1 }), rets: ret_components(d.ret), flat, writes }
}

///|
/// Whether a function passes structs across its boundary.
fn uses_structs(d : FnDecl) -> Bool {
  d.params.iter().any(fn(p) { is_struct_like(p.1) }) ||
  ret_components(d.ret).iter().any(fn(t) { is_struct_like(t) })
}

///|
/// A struct or an array of structs (passed field by field).
fn is_struct_like(t : Ty) -> Bool {
  t is (TStruct(_) | TArray(TStruct(_)) | TFixedArray(TStruct(_)))
}

///|
/// The variable an lvalue-ish expression is rooted at (`p` in `p.a.b`).
fn root_var(e : Expr) -> String? {
  match e {
    Var(x) => Some(x)
    Field(r, _) => root_var(r)
    _ => None
  }
}

///|
/// Visit every statement and expression of a block, including closure bodies.
fn walk_block(b : Block, fs : (Stmt) -> Unit, fe : (Expr) -> Unit) -> Unit {
  fn expr(e : Expr) -> Unit {
    fe(e)
    match e {
      Call(_, args) | Tuple(args) | ArrayLit(args) =>
        for a in args {
          expr(a)
        }
      Bin(_, a, b) | Index(a, b) => {
        expr(a)
        expr(b)
      }
      Un(_, a) | Field(a, _) | Labeled(_, a) => expr(a)
      Method(r, _, args) => {
        expr(r)
        for a in args {
          expr(a)
        }
      }
      If(c, t, el) => {
        expr(c)
        walk_block(t, fs, fe)
        if el is Some(x) {
          walk_block(x, fs, fe)
        }
      }
      BlockE(x) | Lambda(_, _, x, _) => walk_block(x, fs, fe)
      StructLit(_, fields, sp) => {
        for f in fields {
          expr(f.1)
        }
        if sp is Some(x) {
          expr(x)
        }
      }
      Match(sc, arms) => {
        expr(sc)
        for a in arms {
          if a.1 is Some(g) {
            expr(g)
          }
          expr(a.2)
        }
      }
      Num(_, _) | BoolLit(_) | Var(_) => ()
    }
  }

  fn stmt(s : Stmt) -> Unit {
    fs(s)
    match s {
      Let(_, _, _, e) | LetTuple(_, e) | Assign(_, _, e) | ExprS(e) => expr(e)
      IndexAssign(a, i, _, e) => {
        expr(Index(a, i))
        expr(e)
      }
      FieldAssign(i, _, e) => {
        expr(i)
        expr(e)
      }
      While(c, b) | Guard(c, b) | ForEach(_, _, c, b) => {
        expr(c)
        walk_block(b, fs, fe)
      }
      ForRange(_, lo, hi, _, b) => {
        expr(lo)
        expr(hi)
        walk_block(b, fs, fe)
      }
      ForC(_, init, cond, upd, b) => {
        expr(init)
        expr(cond)
        if upd is Some(u) {
          stmt(u)
        }
        walk_block(b, fs, fe)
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
/// Struct parameters each function may write, directly (`p.a = ..`, also
/// through `let q = p`) or by passing them to a function that writes them.
fn struct_writes(decls : Array[FnDecl]) -> Map[String, Array[Int]] {
  let res : Map[String, Set[Int]] = Map([])
  for d in decls {
    res.set(d.name, Set([]))
  }
  let mut changed = true
  while changed {
    changed = false
    for d in decls {
      guard d.body is Some(body) else { continue }
      // source names that refer to (parts of) each struct parameter
      let roots : Map[String, Int] = Map([])
      for i, p in d.params {
        if p.1 is TStruct(_) {
          roots.set(p.0, i)
        }
      }
      if roots.length() == 0 {
        continue
      }
      let mut grew = true
      while grew {
        grew = false
        walk_block(
          body,
          fn(s) {
            if s is Let(q, _, _, e) &&
              root_var(e) is Some(r) &&
              roots.get(r) is Some(i) &&
              !roots.contains(q) {
              roots.set(q, i)
              grew = true
            }
          },
          fn(_) {  },
        )
      }
      let w = res.get(d.name).unwrap()
      let before = w.length()
      walk_block(
        body,
        fn(s) {
          if s is FieldAssign(lhs, _, _) &&
            root_var(lhs) is Some(r) &&
            roots.get(r) is Some(i) {
            w.insert(i)
          }
        },
        fn(e) {
          let calls = match e {
            Call(g, args) => [(g, args)]
            // `x.m(..)`: any method named `m` (the receiver type is unknown)
            Method(recv, m, args) =>
              decls
              .filter(fn(d) { d.name.has_suffix("::" + m) })
              .map(fn(d) { (d.name, [recv, ..args]) })
            _ => []
          }
          for c in calls {
            guard res.get(c.0) is Some(gw) else { continue }
            for k, a in c.1 {
              if gw.contains(k) && root_var(a) is Some(r) && roots.get(r) is Some(i) {
                w.insert(i)
              }
            }
          }
        },
      )
      if w.length() != before {
        changed = true
      }
    }
  }
  let out = Map([])
  for k, v in res {
    let xs : Array[Int] = v.iter().collect()
    xs.sort()
    out.set(k, xs)
  }
  out
}

///|
/// `Double::m`, `Array::make` etc.
fn is_builtin_path(f : String) -> Bool {
  f.has_prefix("Double::") ||
  f.has_prefix("Int::") ||
  f.has_prefix("Array::") ||
  f.has_prefix("FixedArray::")
}

///|
/// Names of all non-intrinsic functions a source block calls (`::m` for a
/// method call `x.m(..)`).
fn collect_calls(b : Block, out : Set[String]) -> Unit {
  fn expr(e : Expr) {
    match e {
      Call(f, args) => {
        if !f.has_prefix("@") && !is_builtin_path(f) {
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
      Un(_, a) | Field(a, _) | Labeled(_, a) => expr(a)
      Method(r, m, args) => {
        // the receiver's type is unknown here: `::m` stands for any `T::m`
        out.insert("::" + m)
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
      BlockE(b) | Lambda(_, _, b, _) => collect_calls(b, out)
      StructLit(_, fs, sp) => {
        for f in fs {
          expr(f.1)
        }
        if sp is Some(x) {
          expr(x)
        }
      }
      Tuple(es) | ArrayLit(es) =>
        for x in es {
          expr(x)
        }
      Match(sc, arms) => {
        expr(sc)
        for a in arms {
          if a.1 is Some(g) {
            expr(g)
          }
          expr(a.2)
        }
      }
      Num(_, _) | BoolLit(_) | Var(_) => ()
    }
  }

  fn stmt(s : Stmt) -> Unit {
    match s {
      Let(_, _, _, e) | LetTuple(_, e) | Assign(_, _, e) | ExprS(e) => expr(e)
      IndexAssign(a, i, _, e) => {
        expr(Index(a, i))
        expr(e)
      }
      FieldAssign(i, _, e) => {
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
      types.set("\{n}.\{f.0}", f.1)
    }
  }
}

///|
/// How the scalar parameters and results of a lowered function relate to its
/// source signature (structs are passed field by field).
priv struct Iface {
  /// source parameters: name, type, (field path, scalar parameter) leaves;
  /// a scalar parameter has the single leaf `("", name)`
  params : Array[(String, Ty, Array[(String, String)])]
  /// source results: type, (field path, scalar result index) leaves
  rets : Array[(Ty, Array[(String, Int)])]
  /// written struct fields returned as extra results:
  /// (source parameter, field path, scalar result index)
  inout : Array[(Int, String, Int)]
}

///|
fn Iface::wrapped(self : Iface) -> Bool {
  self.params.iter().any(fn(p) { is_struct_like(p.1) }) ||
  self.rets.iter().any(fn(r) { is_struct_like(r.0) })
}

///|
/// Whether a function takes or returns function values.
fn is_higher_order(d : FnDecl) -> Bool {
  d.params.iter().any(fn(p) { has_fn_type(p.1) }) || has_fn_type(d.ret)
}

///|
fn has_fn_type(t : Ty) -> Bool {
  match t {
    TFunc(_, _) => true
    TArray(e) | TFixedArray(e) => has_fn_type(e)
    TTuple(ts) => ts.iter().any(has_fn_type)
    _ => false
  }
}

///|
fn lower_fn(
  sigs : Map[String, Sig],
  plain : Map[String, Sig],
  globals : Map[String, Ty],
  structs : Map[String, StructDef],
  enums : Map[String, EnumDef],
  mono : Mono,
  d : FnDecl,
  flat : String,
  writes : Array[Int],
) -> (LFn, Iface) raise ParseError {
  let types : Map[String, Ty] = Map([])
  let used = Set([])
  let top : Map[String, String] = Map([])
  add_struct_fields(types, structs)
  for g, t in globals {
    types.set(g, t)
    used.insert(g)
  }
  let l : Lowerer = {
    sigs,
    plain,
    globals,
    structs,
    enums,
    mono,
    decl: d,
    scopes: [top],
    types,
    locals: [],
    used_names: used,
    hint_scopes: [],
    rets: [],
    done: None,
    loops: [],
    svals: Map([]),
    closures: Map([]),
    inlining: [],
    hinting: Set([]),
    snaps: Set([]),
    carrays: Map([]),
    marks: [],
    sinks: [],
  }
  for p in d.params {
    used.insert(p.0)
  }
  // functions taking or returning functions are inlined like local closures
  let hofs = mono.decls.filter(fn(x) {
    x.tparams.length() == 0 && x.body is Some(_) && is_higher_order(x)
  })
  if is_higher_order(d) {
    raise l.err(
      "a differentiated function cannot take or return functions; differentiate a function that calls it instead",
    )
  }
  let hof_handles = hofs.map(fn(x) {
    let h = l.fresh_handle("__hof_" + mangle(x.name), fn_marker)
    top.set(x.name, h)
    h
  })
  for k, x in hofs {
    let body = x.body.unwrap()
    let body = match body.stmts.last() {
      Some(Return(r)) if body.tail is None =>
        { stmts: body.stmts[0:body.stmts.length() - 1].to_owned(), tail: r }
      _ => body
    }
    let snap : Map[String, String] = Map([])
    for n, h in top {
      snap.set(n, h)
    }
    l.closures.set(hof_handles[k], {
      params: x.params.map(fn(p) { (p.0, Some(p.1)) }),
      ret: Some(x.ret),
      body,
      scopes: [snap],
      union: None,
    })
  }
  let params = []
  let iparams = []
  let prologue = []
  let param_leaves : Set[String] = Set([])
  for i, p in d.params {
    let (pn, pty) = p
    if pn.contains("__") {
      raise ParseError(
        "in fn `\{d.name}`: identifiers containing `__` are reserved",
      )
    }
    match pty {
      TStruct(n) => {
        if !structs.contains(n) {
          raise ParseError(
            "in fn `\{d.name}`: unsupported parameter type `\{n}` (structs must be defined in the same file)",
          )
        }
        types.set(pn, pty)
        top.set(pn, pn)
        let psv = l.make_sval(pn, n, true)
        let leaves = psv.leaves()
        for x in leaves {
          params.push((x.1, types.get(x.1).unwrap()))
          param_leaves.insert(x.1)
        }
        iparams.push((pn, pty, leaves))
        if writes.contains(i) {
          // parameters are immutable: written fields live in locals
          let lsv = l.make_sval(pn, n, false)
          for k, x in lsv.leaves() {
            prologue.push(IAssign(x.1, IVar(leaves[k].1)))
          }
          l.svals.set(pn, lsv)
        } else {
          l.svals.set(pn, psv)
        }
      }
      TArray(TStruct(n)) | TFixedArray(TStruct(n)) if structs.contains(n) => {
        // an array of structs: one array per field (written in place)
        types.set(pn, TArray(TStruct(n)))
        top.set(pn, pn)
        let psv = l.make_sval(pn, n, true, soa=true)
        let leaves = psv.leaves()
        for x in leaves {
          params.push((x.1, types.get(x.1).unwrap()))
          param_leaves.insert(x.1)
        }
        iparams.push((pn, pty, leaves))
        l.svals.set(pn, psv)
      }
      _ => {
        types.set(pn, pty)
        top.set(pn, pn)
        params.push(p)
        iparams.push((pn, pty, [("", pn)]))
      }
    }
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
  let comps = ret_components(d.ret)
  let targets = []
  for i, t in comps {
    let base = if comps.length() == 1 { "__ret" } else { "__ret\{i + 1}" }
    match t {
      TDouble | TInt | TBool => targets.push(l.fresh(base, t))
      TStruct(n) => {
        if struct_leaves(structs, n).iter().any(fn(x) { x.1.is_array() }) {
          raise l.err(
            "struct results with array fields are not supported (pass the struct as a parameter and write its arrays instead)",
          )
        }
        targets.push(l.new_struct(base, n))
      }
      t =>
        raise l.err(
          "return type `\{t.to_moonbit()}` is not supported (use Double, Int, Bool, a struct, a tuple of those, or Unit)",
        )
    }
  }
  l.rets = targets
  let stmts = [..prologue, ..l.lower_block(body, targets)]
  if l.done is Some(d) {
    stmts.insert(0, IAssign(d, IBool(false)))
  }
  let rets = []
  let irets = []
  for k, t in targets {
    match l.svals.get(t) {
      Some(sv) => {
        let leaves = []
        for x in sv.leaves() {
          leaves.push((x.0, rets.length()))
          rets.push(x.1)
        }
        irets.push((comps[k], leaves))
      }
      None => {
        irets.push((comps[k], [("", rets.length())]))
        rets.push(t)
      }
    }
  }
  // written struct parameters return their writable fields
  let inout = []
  for j in writes {
    guard d.params[j].1 is TStruct(n) else { continue }
    let leaves = l.svals.get(d.params[j].0).unwrap().leaves()
    for k, info in struct_leaves(structs, n) {
      if info.2 && !info.1.is_array() {
        let io = l.fresh("__io", info.1)
        stmts.push(IAssign(io, IVar(leaves[k].1)))
        inout.push((j, info.0, rets.length()))
        rets.push(io)
      }
    }
  }
  // parameters are immutable; a write through an untracked alias would
  // otherwise be lost
  let written = Set([])
  fn defs(ss : Array[IStmt]) -> Unit {
    for s in ss {
      match s {
        IAssign(v, _) => written.insert(v)
        ICallS(outs, _, _) =>
          for o in outs {
            if o is Some(v) {
              written.insert(v)
            }
          }
        IIf(_, t, e) => {
          defs(t)
          defs(e)
        }
        IWhile(_, b) => defs(b)
        _ => ()
      }
    }
  }

  defs(stmts)
  for v in param_leaves {
    if written.contains(v) {
      raise l.err(
        "a struct parameter is written through an alias that is not tracked; write its fields directly",
      )
    }
  }
  let lf : LFn = {
    name: flat,
    vis: d.vis,
    doc: "",
    params,
    rets,
    locals: l.locals,
    types: l.types,
    body: stmts,
  }
  (lf, { params: iparams, rets: irets, inout })
}

///|
fn srcs(args : Array[Expr]) -> Array[Arg] {
  args.map(fn(a) { ASrc(a) })
}

// ---------------------------------------------------------------------------
// Enums and `match`

///|
/// The enum and index of a constructor `V` / `E::V`.
fn Lowerer::variant(self : Lowerer, name : String) -> (String, Int)? {
  match name.find("::") {
    Some(k) => {
      let en = name.unsafe_substring(start=0, end=k)
      let v = name.unsafe_substring(start=k + 2, end=name.length())
      match self.enums.get(en) {
        Some(ed) => ed.variants.search_by(fn(x) { x.0 == v }).map(fn(i) { (en, i) })
        None => None
      }
    }
    None => {
      let found = []
      for en, ed in self.enums {
        for i, x in ed.variants {
          if x.0 == name {
            found.push((en, i))
          }
        }
      }
      if found.length() == 1 {
        Some(found[0])
      } else {
        None
      }
    }
  }
}

///|
/// Payload field of variant `k` of enum `en` in its synthetic struct.
fn payload_field(ed : EnumDef, k : Int, i : Int) -> String {
  "\{ed.variants[k].0}_\{i}"
}

///|
/// Payload positions of constructor arguments (positional or labeled).
fn Lowerer::payload_positions(
  self : Lowerer,
  en : String,
  k : Int,
  labels : Array[String?],
  rest : Bool,
) -> Array[Int] raise ParseError {
  let (vname, payload) = self.enums.get(en).unwrap().variants[k]
  let out = []
  let mut pos = 0
  for l in labels {
    match l {
      Some(l) =>
        match payload.search_by(fn(p) { p.0 == Some(l) }) {
          Some(i) => out.push(i)
          None => raise self.err("`\{vname}` has no field `\{l}`")
        }
      None => {
        if pos >= payload.length() {
          raise self.err("`\{vname}` has \{payload.length()} payload value(s)")
        }
        out.push(pos)
        pos += 1
      }
    }
  }
  if !rest && labels.length() != payload.length() {
    raise self.err("`\{vname}` has \{payload.length()} payload value(s)")
  }
  out
}

///|
/// `V(args)`: a fresh enum value with tag `k`.
fn Lowerer::build_enum(
  self : Lowerer,
  en : String,
  k : Int,
  args : Array[Expr],
  out : Array[IStmt],
) -> SRes raise ParseError {
  let ed = self.enums.get(en).unwrap()
  let payload = ed.variants[k].1
  let labels = args.map(fn(a) {
    match a {
      Labeled(l, _) => Some(l)
      _ => None
    }
  })
  let pos = self.payload_positions(en, k, labels, false)
  let tmp = self.new_struct("__e", en)
  let sv = self.svals.get(tmp).unwrap()
  guard sv.child("tag") is Some(SLeaf(tag)) else { abort("enum without tag") }
  out.push(IAssign(tag, INum(k.to_string())))
  for j, a in args {
    let x = match a {
      Labeled(_, x) => x
      x => x
    }
    let i = pos[j]
    let ty = payload[i].1
    match (sv.child(payload_field(ed, k, i)).unwrap(), ty) {
      (SLeaf(t), _) => out.push(IAssign(t, self.lower_expr(x, ty, out)))
      (target, TStruct(m)) => {
        let r = self.lower_struct(x, Some(m), out)
        self.copy_struct(target, r.sv, out)
      }
      _ => ()
    }
  }
  { n: en, sv, owner: Some(tmp) }
}

///|
/// A lowered `match` scrutinee.
priv enum MVal {
  MScalar(IExpr, Ty)
  MStruct(String, SVal)
  MTuple(Array[MVal])
}

///|
fn Lowerer::mval_of(self : Lowerer, sv : SVal) -> MVal {
  match sv {
    SLeaf(v) => MScalar(IVar(v), self.types.get(v).unwrap())
    SNode(n, _) => MStruct(n, sv)
  }
}

///|
fn Lowerer::scrut_val(
  self : Lowerer,
  e : Expr,
  out : Array[IStmt],
) -> MVal raise ParseError {
  match e {
    Tuple(es) => {
      let ms = []
      for x in es {
        ms.push(self.scrut_val(x, out))
      }
      MTuple(ms)
    }
    _ =>
      match self.hint(e) {
        Some(TStruct(n)) => {
          let r = self.lower_struct(e, Some(n), out)
          MStruct(r.n, r.sv)
        }
        Some(TTuple(ts)) => {
          let vs = []
          for t in ts {
            vs.push(self.target("__ms", t))
          }
          self.assign_into(e, vs, out)
          MTuple(
            vs.map(fn(v) {
              match self.svals.get(v) {
                Some(sv) => self.mval_of(sv)
                None => MScalar(IVar(v), self.types.get(v).unwrap())
              }
            }),
          )
        }
        t => {
          let ty = t.unwrap_or(TInt)
          let v = self.fresh("__ms", ty)
          out.push(IAssign(v, self.lower_expr(e, ty, out)))
          MScalar(IVar(v), ty)
        }
      }
  }
}

///|
fn disj(terms : Array[IExpr]) -> IExpr {
  if terms.iter().any(fn(t) { t is IBool(true) }) {
    return IBool(true)
  }
  match terms {
    [] => IBool(false)
    _ => {
      let mut e = terms[0]
      for i in 1..<terms.length() {
        e = IBin("||", e, terms[i])
      }
      e
    }
  }
}

///|
fn conj_simple(terms : Array[IExpr]) -> IExpr {
  conj(terms.filter(fn(t) { !(t is IBool(true)) }))
}

///|
/// The variant of enum `en` a constructor pattern names.
fn Lowerer::ctor_index(
  self : Lowerer,
  name : String,
  en : String,
) -> Int raise ParseError {
  guard self.enums.get(en) is Some(ed) else {
    raise self.err("constructor pattern `\{name}` used on a value of struct `\{en}`")
  }
  let v = match name.find("::") {
    Some(k) => {
      let e2 = name.unsafe_substring(start=0, end=k)
      if e2 != en {
        raise self.err("pattern `\{name}` does not match a value of `\{en}`")
      }
      name.unsafe_substring(start=k + 2, end=name.length())
    }
    None => name
  }
  match ed.variants.search_by(fn(x) { x.0 == v }) {
    Some(i) => i
    None => raise self.err("`\{en}` has no constructor `\{v}`")
  }
}

///|
/// Sub-values a constructor pattern looks at: (payload position, value).
fn Lowerer::ctor_parts(
  self : Lowerer,
  name : String,
  args : Array[(String?, Pat)],
  rest : Bool,
  en : String,
  sv : SVal,
) -> (Int, Array[(Pat, MVal)]) raise ParseError {
  let k = self.ctor_index(name, en)
  let ed = self.enums.get(en).unwrap()
  let pos = self.payload_positions(en, k, args.map(fn(a) { a.0 }), rest)
  let parts = []
  for j, a in args {
    parts.push((a.1, self.mval_of(sv.child(payload_field(ed, k, pos[j])).unwrap())))
  }
  (k, parts)
}

///|
/// Fields a struct pattern looks at.
fn Lowerer::struct_parts(
  self : Lowerer,
  fs : Array[(String, Pat)],
  n : String,
  sv : SVal,
) -> Array[(Pat, MVal)] raise ParseError {
  if self.enums.contains(n) {
    raise self.err("a struct pattern is used on a value of enum `\{n}`")
  }
  let parts = []
  for f in fs {
    match sv.child(f.0) {
      Some(c) => parts.push((f.1, self.mval_of(c)))
      None => raise self.err("`\{n}` has no field `\{f.0}`")
    }
  }
  parts
}

///|
/// Condition (pure) under which `p` matches `mv`.
fn Lowerer::pat_test(self : Lowerer, p : Pat, mv : MVal) -> IExpr raise ParseError {
  match (p, mv) {
    (PWild, _) | (PVar(_), _) => IBool(true)
    (PAs(q, _), _) => self.pat_test(q, mv)
    (POr(ps), _) => {
      let ts = []
      for q in ps {
        ts.push(self.pat_test(q, mv))
      }
      disj(ts)
    }
    (PLit(l), MScalar(x, ty)) => IBin("==", x, self.lower_expr(l, ty, []))
    (PRange(lo, hi, incl), MScalar(x, ty)) =>
      conj([
        IBin(">=", x, self.lower_expr(lo, ty, [])),
        IBin(if incl { "<=" } else { "<" }, x, self.lower_expr(hi, ty, [])),
      ])
    (PTuple(ps), MTuple(ms)) => {
      if ps.length() != ms.length() {
        raise self.err("tuple pattern of \{ps.length()} elements for a tuple of \{ms.length()}")
      }
      let ts = []
      for i, q in ps {
        ts.push(self.pat_test(q, ms[i]))
      }
      conj_simple(ts)
    }
    (PCtor(name, args, rest), MStruct(en, sv)) => {
      let (k, parts) = self.ctor_parts(name, args, rest, en, sv)
      guard sv.child("tag") is Some(SLeaf(tag)) else {
        raise self.err("`\{en}` is not an enum")
      }
      let ts = [IBin("==", IVar(tag), INum(k.to_string()))]
      for x in parts {
        ts.push(self.pat_test(x.0, x.1))
      }
      conj_simple(ts)
    }
    (PStruct(fs, _), MStruct(n, sv)) => {
      let ts = []
      for x in self.struct_parts(fs, n, sv) {
        ts.push(self.pat_test(x.0, x.1))
      }
      conj_simple(ts)
    }
    _ => raise self.err("pattern does not fit the type of the matched value")
  }
}

///|
/// Variables a pattern binds, with their values.
fn Lowerer::pat_binds(
  self : Lowerer,
  p : Pat,
  mv : MVal,
) -> Array[(String, MVal)] raise ParseError {
  match (p, mv) {
    (PVar(x), _) => [(x, mv)]
    (PAs(q, x), _) => [..self.pat_binds(q, mv), (x, mv)]
    (POr(ps), _) => {
      let alts = []
      for q in ps {
        alts.push((self.pat_test(q, mv), self.pat_binds(q, mv)))
      }
      if alts.iter().all(fn(a) { a.1.length() == 0 }) {
        return []
      }
      // a variable bound by every alternative takes the value of the one
      // that matched
      let out = []
      for b in alts[0].1 {
        let vals = []
        for a in alts {
          match a.1.search_by(fn(x) { x.0 == b.0 }) {
            Some(i) =>
              match a.1[i].1 {
                MScalar(e, _) => vals.push((a.0, e))
                _ =>
                  raise self.err(
                    "or-patterns may only bind numbers and booleans (`\{b.0}`)",
                  )
              }
            None =>
              raise self.err("`\{b.0}` is not bound in every alternative")
          }
        }
        guard b.1 is MScalar(_, ty) else {
          raise self.err("or-patterns may only bind numbers and booleans (`\{b.0}`)")
        }
        let mut e = vals[vals.length() - 1].1
        for i = vals.length() - 2; i >= 0; i = i - 1 {
          e = ICond(vals[i].0, vals[i].1, e)
        }
        out.push((b.0, MScalar(e, ty)))
      }
      out
    }
    (PTuple(ps), MTuple(ms)) if ps.length() == ms.length() => {
      let out = []
      for i, q in ps {
        for b in self.pat_binds(q, ms[i]) {
          out.push(b)
        }
      }
      out
    }
    (PCtor(name, args, rest), MStruct(en, sv)) => {
      let out = []
      for x in self.ctor_parts(name, args, rest, en, sv).1 {
        for b in self.pat_binds(x.0, x.1) {
          out.push(b)
        }
      }
      out
    }
    (PStruct(fs, _), MStruct(n, sv)) => {
      let out = []
      for x in self.struct_parts(fs, n, sv) {
        for b in self.pat_binds(x.0, x.1) {
          out.push(b)
        }
      }
      out
    }
    _ => []
  }
}

///|
/// Types of the variables a pattern binds, for type hints.
fn Lowerer::pat_bind_types(
  self : Lowerer,
  p : Pat,
  ty : Ty?,
  m : Map[String, Ty],
) -> Unit {
  match p {
    PVar(x) => if ty is Some(t) { m.set(x, t) }
    PAs(q, x) => {
      if ty is Some(t) {
        m.set(x, t)
      }
      self.pat_bind_types(q, ty, m)
    }
    POr(ps) => if ps.length() > 0 { self.pat_bind_types(ps[0], ty, m) }
    PTuple(ps) =>
      if ty is Some(TTuple(ts)) && ts.length() == ps.length() {
        for i, q in ps {
          self.pat_bind_types(q, Some(ts[i]), m)
        }
      }
    PCtor(name, args, _) => {
      let found = match ty {
        Some(TStruct(en)) if self.enums.contains(en) =>
          try (en, self.ctor_index(name, en)) catch {
            _ => ("", -1)
          }
        _ =>
          match self.variant(name) {
            Some(x) => x
            None => ("", -1)
          }
      }
      guard found.1 >= 0 else { return }
      let payload = self.enums.get(found.0).unwrap().variants[found.1].1
      let mut pos = 0
      for a in args {
        let i = match a.0 {
          Some(l) => payload.search_by(fn(x) { x.0 == Some(l) }).unwrap_or(-1)
          None => {
            pos += 1
            pos - 1
          }
        }
        if i >= 0 && i < payload.length() {
          self.pat_bind_types(a.1, Some(payload[i].1), m)
        }
      }
    }
    PStruct(fs, _) =>
      if ty is Some(TStruct(n)) && self.structs.get(n) is Some(sd) {
        for f in fs {
          match sd.fields.search_by(fn(x) { x.0 == f.0 }) {
            Some(i) => self.pat_bind_types(f.1, Some(sd.fields[i].1), m)
            None => ()
          }
        }
      }
    PWild | PLit(_) | PRange(_, _, _) => ()
  }
}

///|
/// The statements of one arm: bindings, guard, body (into `into`).
fn Lowerer::lower_arm(
  self : Lowerer,
  p : Pat,
  mv : MVal,
  guard_ : Expr?,
  body : Expr,
  into : Array[String],
  matched : String?,
) -> Array[IStmt] raise ParseError {
  self.scopes.push(Map([]))
  let o = []
  for b in self.pat_binds(p, mv) {
    match b.1 {
      MScalar(e, ty) => {
        let u = self.bind(b.0, ty)
        o.push(IAssign(u, e))
      }
      MStruct(n, sv) => {
        let h = self.fresh_handle(b.0, TStruct(n))
        self.svals.set(h, sv)
        self.bind_as(b.0, h)
      }
      MTuple(_) =>
        raise self.err("binding a tuple to a variable (`\{b.0}`) is not supported")
    }
  }
  let blk = match body {
    BlockE(b) => b
    e => { stmts: [], tail: Some(e) }
  }
  match guard_ {
    None => {
      if matched is Some(m) {
        o.push(IAssign(m, IBool(true)))
      }
      for st in self.lower_block(blk, into) {
        o.push(st)
      }
    }
    Some(g) => {
      let gv = self.lower_expr(g, TBool, o)
      let inner = [IAssign(matched.unwrap(), IBool(true)), ..self.lower_block(blk, into)]
      o.push(IIf(gv, inner, []))
    }
  }
  self.scopes.pop() |> ignore
  o
}

///|
/// `match scrut { arms }` with its result going to `into`.
fn Lowerer::lower_match(
  self : Lowerer,
  scrut : Expr,
  arms : Array[(Pat, Expr?, Expr)],
  into : Array[String],
  out : Array[IStmt],
) -> Unit raise ParseError {
  let mv = self.scrut_val(scrut, out)
  if arms.iter().all(fn(a) { a.1 is None }) {
    // an `if` / `else if` chain
    let mut chain : Array[IStmt] = []
    for k = arms.length() - 1; k >= 0; k = k - 1 {
      let (p, _, body) = arms[k]
      let cond = self.pat_test(p, mv)
      let then_ = self.lower_arm(p, mv, None, body, into, None)
      chain = if cond is IBool(true) { then_ } else { [IIf(cond, then_, chain)] }
    }
    for st in chain {
      out.push(st)
    }
  } else {
    // guards may fail after a pattern matched: a flag marks the arm taken
    let m = self.fresh("__m", TBool)
    out.push(IAssign(m, IBool(false)))
    for a in arms {
      let (p, g, body) = a
      let cond = self.pat_test(p, mv)
      let then_ = self.lower_arm(p, mv, g, body, into, Some(m))
      out.push(IIf(conj_simple([IUn("!", IVar(m)), cond]), then_, []))
    }
  }
}

///|
/// `let ps = <array of structs>`.
fn Lowerer::lower_soa_let(
  self : Lowerer,
  name : String,
  n : String,
  value : Expr,
  out : Array[IStmt],
) -> Unit raise ParseError {
  if self.soa_var(value) is Some((u, m)) && m == n {
    // another name for the same array
    self.bind_as(name, u)
    return
  }
  let h = self.new_soa(name, n)
  let dst = self.svals.get(h).unwrap().leaves()
  let elem_of = fn(l : (String, String)) { elem_type(self.types.get(l.1).unwrap()) }
  match value {
    Method(src, "copy", []) =>
      match self.soa_var(src) {
        Some((u, m)) if m == n =>
          for k, l in self.svals.get(u).unwrap().leaves() {
            out.push(ICopy(dst[k].1, l.1))
          }
        _ => raise self.err("expected an array of `\{n}`")
      }
    ArrayLit(es) => {
      let vals = es.map(fn(e) raise ParseError {
        self.lower_struct(e, Some(n), out).sv.leaves()
      })
      for k, l in dst {
        out.push(IAlloc(l.1, INum(es.length().to_string()), self.zero_elem(elem_of(l))))
        for j, v in vals {
          out.push(IStore(l.1, INum(j.to_string()), IVar(v[k].1)))
        }
      }
    }
    Call("Array::make" | "FixedArray::make", [len, init]) => {
      let len = self.atomize(self.lower_expr(len, TInt, out), TInt, out)
      let r = self.lower_struct(init, Some(n), out).sv.leaves()
      for k, l in dst {
        out.push(IAlloc(l.1, len, IVar(r[k].1)))
      }
    }
    Call("Array::makei" | "FixedArray::makei", [len, f]) => {
      let len = self.atomize(self.lower_expr(len, TInt, out), TInt, out)
      let c = self.closure_arg("makei", f)
      for l in dst {
        out.push(IAlloc(l.1, len, self.zero_elem(elem_of(l))))
      }
      self.index_loop(
        len,
        fn(i, b) raise ParseError {
          let t = self.new_struct("__m", n)
          self.inline_call(c, [AIr(i, TInt)], [t], b)
          for k, l in self.svals.get(t).unwrap().leaves() {
            b.push(IStore(dst[k].1, i, IVar(l.1)))
          }
        },
        out,
      )
    }
    _ =>
      raise self.err(
        "unsupported array-of-structs value (use a literal, `Array::make`, `Array::makei`, `.copy()` or a variable)",
      )
  }
  self.bind_as(name, h)
}

// Generic functions are monomorphized: every combination of concrete type
// arguments a generic function is used with becomes an ordinary function
// `__ad_mono_<f>_<types>` (type parameters substituted in its signature and
// body), which is then lowered and differentiated like any other function.

///|
let mono_prefix = "__ad_mono_"

///|
/// Generic functions and the instances created so far.
priv struct Mono {
  generics : Map[String, FnDecl] // templates by name
  instances : Map[String, FnDecl]
  queue : Array[FnDecl] // instances still to be lowered
  decls : Array[FnDecl] // all source functions (for `struct_writes`)
  shown : Map[String, String] // instance name -> `f[Double]` for messages
  /// lifted recursive closures: handle -> (function, captured variables)
  lifted : Map[String, (String, Array[String])]
}

///|
let lift_prefix = "__ad_lift_"

///|
fn subst_ty(t : Ty, m : Map[String, Ty]) -> Ty {
  match t {
    TStruct(n) =>
      match m.get(n) {
        Some(c) => c
        None => t
      }
    TArray(e) => TArray(subst_ty(e, m))
    TFixedArray(e) => TFixedArray(subst_ty(e, m))
    TTuple(ts) => TTuple(ts.map(fn(x) { subst_ty(x, m) }))
    TFunc(ps, r) => TFunc(ps.map(fn(x) { subst_ty(x, m) }), subst_ty(r, m))
    _ => t
  }
}

///|
/// `T::m` with `T := Double` is `Double::m`.
fn subst_path(name : String, m : Map[String, Ty]) -> String {
  match name.find("::") {
    Some(k) => {
      let t = name.unsafe_substring(start=0, end=k)
      match m.get(t) {
        Some(c) => c.to_moonbit() + name.unsafe_substring(start=k, end=name.length())
        None => name
      }
    }
    None => name
  }
}

///|
fn subst_expr(e : Expr, m : Map[String, Ty]) -> Expr {
  let go = fn(x : Expr) { subst_expr(x, m) }
  match e {
    Num(_, _) | BoolLit(_) | Var(_) => e
    Bin(op, a, b) => Bin(op, go(a), go(b))
    Un(op, a) => Un(op, go(a))
    Call(f, args) => Call(subst_path(f, m), args.map(go))
    Method(r, f, args) => Method(go(r), f, args.map(go))
    Index(a, i) => Index(go(a), go(i))
    If(c, t, el) => If(go(c), subst_block(t, m), el.map(fn(b) { subst_block(b, m) }))
    BlockE(b) => BlockE(subst_block(b, m))
    Tuple(es) => Tuple(es.map(go))
    ArrayLit(es) => ArrayLit(es.map(go))
    Field(r, f) => Field(go(r), f)
    StructLit(n, fs, sp) =>
      StructLit(
        n.map(fn(x) {
          match m.get(x) {
            Some(TStruct(c)) => c
            _ => x
          }
        }),
        fs.map(fn(f) { (f.0, go(f.1)) }),
        sp.map(go),
      )
    Lambda(ps, ret, body, name) =>
      Lambda(
        ps.map(fn(p) { (p.0, p.1.map(fn(t) { subst_ty(t, m) })) }),
        ret.map(fn(t) { subst_ty(t, m) }),
        subst_block(body, m),
        name,
      )
    Labeled(l, x) => Labeled(l, go(x))
    Match(s, arms) =>
      Match(go(s), arms.map(fn(a) { (a.0, a.1.map(go), go(a.2)) }))
  }
}

///|
fn subst_stmt(s : Stmt, m : Map[String, Ty]) -> Stmt {
  let go = fn(x : Expr) { subst_expr(x, m) }
  let blk = fn(b : Block) { subst_block(b, m) }
  match s {
    Let(n, mu, ann, e) => Let(n, mu, ann.map(fn(t) { subst_ty(t, m) }), go(e))
    LetTuple(ps, e) => LetTuple(ps, go(e))
    Assign(n, op, e) => Assign(n, op, go(e))
    IndexAssign(a, i, op, e) => IndexAssign(go(a), go(i), op, go(e))
    ExprS(e) => ExprS(go(e))
    While(c, b) => While(go(c), blk(b))
    ForRange(v, lo, hi, inc, b) => ForRange(v, go(lo), go(hi), inc, blk(b))
    ForC(v, init, c, upd, b) =>
      ForC(v, go(init), go(c), upd.map(fn(u) { subst_stmt(u, m) }), blk(b))
    Return(e) => Return(e.map(go))
    Break | Continue => s
    Guard(c, b) => Guard(go(c), blk(b))
    ForEach(i, x, a, b) => ForEach(i, x, go(a), blk(b))
    FieldAssign(l, op, e) => FieldAssign(go(l), op, go(e))
  }
}

///|
fn subst_block(b : Block, m : Map[String, Ty]) -> Block {
  { stmts: b.stmts.map(fn(s) { subst_stmt(s, m) }), tail: b.tail.map(fn(e) { subst_expr(e, m) }) }
}

///|
/// Bind the type parameters in `p` so that it equals `a`.
fn unify(p : Ty, a : Ty, tparams : Array[String], m : Map[String, Ty]) -> Unit {
  match (p, a) {
    (TStruct(n), _) if tparams.contains(n) => if !m.contains(n) { m.set(n, a) }
    (TArray(x), TArray(y))
    | (TFixedArray(x), TFixedArray(y))
    | (TArray(x), TFixedArray(y))
    | (TFixedArray(x), TArray(y)) => unify(x, y, tparams, m)
    (TTuple(xs), TTuple(ys)) if xs.length() == ys.length() =>
      for i, x in xs {
        unify(x, ys[i], tparams, m)
      }
    _ => ()
  }
}

///|
/// A short identifier for a type, for instance names.
fn ty_tag(t : Ty) -> String {
  match t {
    TArray(e) => "Array" + ty_tag(e)
    TFixedArray(e) => "FixedArray" + ty_tag(e)
    TTuple(ts) => "Tuple" + ts.map(ty_tag).join("")
    _ => t.to_moonbit()
  }
}

///|
/// The instance of generic `g` for the type arguments `m` (missing ones are
/// `Double`): a new function declaration named `__ad_mono_<g>_<types>`, and
/// how messages refer to it (`f[Double]`).
fn instance_named(g : FnDecl, m : Map[String, Ty]) -> (FnDecl, String) {
  for tp in g.tparams {
    if !m.contains(tp) {
      m.set(tp, TDouble)
    }
  }
  let name = mono_prefix +
    mangle(g.name) +
    "_" +
    g.tparams.map(fn(tp) { ty_tag(m.get(tp).unwrap()) }).join("_")
  let shown = g.name +
    "[" +
    g.tparams.map(fn(tp) { m.get(tp).unwrap().to_moonbit() }).join(", ") +
    "]"
  let d : FnDecl = {
    vis: "",
    name,
    tparams: [],
    params: g.params.map(fn(p) { (p.0, subst_ty(p.1, m)) }),
    ret: subst_ty(g.ret, m),
    body: g.body.map(fn(b) { subst_block(b, m) }),
    attrs: g.attrs,
    line: g.line,
  }
  (d, shown)
}

///|
/// Type arguments given in an attribute: `"T=Vec2"`.
fn attr_type_args(a : AdAttr) -> Map[String, Ty] raise ParseError {
  let m = Map([])
  for t in a.targs {
    match t.find("=") {
      Some(k) => {
        let n = t.unsafe_substring(start=0, end=k).trim(chars=" ").to_owned()
        let ty_src = t.unsafe_substring(start=k + 1, end=t.length())
        let p = { toks: tokenize(ty_src), pos: 0, in_guard: false }
        m.set(n, p.parse_type())
      }
      None =>
        raise ParseError(
          "line \{a.line}: expected a type argument like \"T=Double\" (found \"\{t}\")",
        )
    }
  }
  m
}

// ---------------------------------------------------------------------------
// Generic AST rewriting (bottom-up)

///|
fn map_expr(e : Expr, f : (Expr) -> Expr) -> Expr {
  let go = fn(x : Expr) { map_expr(x, f) }
  let blk = fn(b : Block) { map_block(b, f) }
  let e2 = match e {
    Num(_, _) | BoolLit(_) | Var(_) => e
    Bin(op, a, b) => Bin(op, go(a), go(b))
    Un(op, a) => Un(op, go(a))
    Call(g, args) => Call(g, args.map(go))
    Method(r, m, args) => Method(go(r), m, args.map(go))
    Index(a, i) => Index(go(a), go(i))
    If(c, t, el) => If(go(c), blk(t), el.map(blk))
    BlockE(b) => BlockE(blk(b))
    Tuple(es) => Tuple(es.map(go))
    ArrayLit(es) => ArrayLit(es.map(go))
    Field(r, fl) => Field(go(r), fl)
    StructLit(n, fs, sp) => StructLit(n, fs.map(fn(x) { (x.0, go(x.1)) }), sp.map(go))
    Lambda(ps, ret, body, name) => Lambda(ps, ret, blk(body), name)
    Labeled(l, x) => Labeled(l, go(x))
    Match(s, arms) => Match(go(s), arms.map(fn(a) { (a.0, a.1.map(go), go(a.2)) }))
  }
  f(e2)
}

///|
fn map_stmt(s : Stmt, f : (Expr) -> Expr) -> Stmt {
  let go = fn(x : Expr) { map_expr(x, f) }
  let blk = fn(b : Block) { map_block(b, f) }
  match s {
    Let(n, mu, ann, e) => Let(n, mu, ann, go(e))
    LetTuple(ps, e) => LetTuple(ps, go(e))
    Assign(n, op, e) => Assign(n, op, go(e))
    IndexAssign(a, i, op, e) => IndexAssign(go(a), go(i), op, go(e))
    ExprS(e) => ExprS(go(e))
    While(c, b) => While(go(c), blk(b))
    ForRange(v, lo, hi, inc, b) => ForRange(v, go(lo), go(hi), inc, blk(b))
    ForC(v, init, c, upd, b) =>
      ForC(v, go(init), go(c), upd.map(fn(u) { map_stmt(u, f) }), blk(b))
    Return(e) => Return(e.map(go))
    Break | Continue => s
    Guard(c, b) => Guard(go(c), blk(b))
    ForEach(i, x, a, b) => ForEach(i, x, go(a), blk(b))
    FieldAssign(l, op, e) => FieldAssign(go(l), op, go(e))
  }
}

///|
fn map_block(b : Block, f : (Expr) -> Expr) -> Block {
  { stmts: b.stmts.map(fn(s) { map_stmt(s, f) }), tail: b.tail.map(fn(e) { map_expr(e, f) }) }
}

///|
/// Normalized IR. All locals are hoisted and uniquely named, so every
/// statement is a plain assignment, store, call, `if` or `while`. Both the
/// source functions and every generated derivative are represented as `LFn`,
/// which is what makes derivatives of derivatives possible.
#derive(Debug)
pub(all) enum IExpr {
  INum(String) // literal already spelled with its final type
  IBool(Bool)
  IVar(String)
  IBin(String, IExpr, IExpr)
  IUn(String, IExpr)
  IIntr(String, Array[IExpr]) // math intrinsics, `to_double`, `length`
  IIndex(String, IExpr)
  ICond(IExpr, IExpr, IExpr) // `if c { a } else { b }` (pure)
  /// `p.x.y`, `(match p { E::V(_, x) => x.y; _ => 0.0 })`: a scalar inside a
  /// struct or enum value, with the scalar's type (only in the wrappers that
  /// unpack struct and enum parameters of public derivatives)
  IPath(IExpr, Array[Acc], Ty)
  /// `P::{ a: e, .. }` (only in the wrappers that pack struct results)
  IStruct(String, Array[(String, IExpr)])
  /// an enum value with tag `t`: `if t == 0 { E::A(..) } else ..` (only in
  /// the wrappers that pack enum results)
  IEnum(String, IExpr, Array[(String, Array[(String?, IExpr)])])
  /// `Array::makei(n, fn(i) { e })` (only in the wrappers of arrays of structs)
  IMakei(String, IExpr, IExpr)
}

///|
/// One step of an `IPath`.
#derive(Debug)
pub(all) enum Acc {
  AField(String)
  /// the tag (variant index) of an enum: enum, (variant, payload labels)
  ATag(String, Array[(String, Array[String?])])
  /// payload `index` of a variant: enum, variant, payload labels, index,
  /// whether it is the only variant
  APay(String, String, Array[String?], Int, Bool)
}

///|
/// `E::V(_, x, l=_)`: a constructor pattern binding payload `i` (if any).
fn ctor_pat(en : String, v : String, labels : Array[String?], i : Int, x : String) -> String {
  if labels.length() == 0 {
    return "\{en}::\{v}"
  }
  let args = []
  for j, l in labels {
    let p = if j == i { x } else { "_" }
    args.push(
      match l {
        Some(l) => "\{l}=\{p}"
        None => p
      },
    )
  }
  "\{en}::\{v}(\{args.join(", ")})"
}

///|
fn render_path(base : String, accs : ArrayView[Acc], leaf : Ty, depth : Int) -> String {
  match accs {
    [] => base
    [AField(f), .. rest] => render_path(base + "." + f, rest, leaf, depth)
    [ATag(en, vs), ..] => {
      let arms = []
      for i, v in vs {
        arms.push("\{ctor_pat(en, v.0, v.1, -1, "_")} => \{i}")
      }
      "(match \{base} { " + arms.join("; ") + " })"
    }
    [APay(en, v, labels, i, only), .. rest] => {
      let x = "__x\{depth}"
      let arm = "\{ctor_pat(en, v, labels, i, x)} => \{render_path(x, rest, leaf, depth + 1)}"
      if only {
        "(match \{base} { \{arm} })"
      } else {
        "(match \{base} { \{arm}; _ => \{default_value(leaf)} })"
      }
    }
  }
}

///|
#derive(Debug)
pub(all) enum IStmt {
  IAssign(String, IExpr)
  IStore(String, IExpr, IExpr)
  IIf(IExpr, Array[IStmt], Array[IStmt])
  IWhile(IExpr, Array[IStmt])
  IAlloc(String, IExpr, IExpr) // `a = Array::make(n, init)`
  /// `(o1, _, o3) = f(args)`; array arguments are `IVar`s
  ICallS(Array[String?], String, Array[IExpr])
  IPush(String, IExpr) // `a.push(e)` (tapes of generated code)
  ICopy(String, String) // `dst = src.copy()`
  IFStore(String, String, IExpr) // `p.x.y = e` (wrappers of struct parameters)
}

///|
pub(all) struct LFn {
  name : String
  vis : String
  doc : String
  params : Array[(String, Ty)]
  rets : Array[String] // returned variables (a tuple when more than one)
  locals : Array[(String, Ty)]
  types : Map[String, Ty] // params + locals
  body : Array[IStmt]
}

///|
pub fn LFn::ret_types(self : LFn) -> Array[Ty] {
  self.rets.map(fn(r) { self.types.get(r).unwrap() })
}

///|
pub fn LFn::param_types(self : LFn) -> Array[Ty] {
  self.params.map(fn(p) { p.1 })
}

///|
let math_unary : Array[String] = [
  "sin", "cos", "tan", "asin", "acos", "atan", "sinh", "cosh", "tanh", "asinh", "acosh",
  "atanh", "exp", "expm1", "ln", "ln_1p", "log2", "log10", "cbrt",
]

///|
let math_binary : Array[String] = ["pow", "atan2", "hypot"]

///|
fn intr_call(name : String, args : Array[String]) -> String {
  match name {
    "sqrt" | "abs" | "floor" | "ceil" | "round" | "trunc" =>
      "Double::\{name}(\{args[0]})"
    "to_int" => "\{args[0]}.to_int()"
    "to_double" => "\{args[0]}.to_double()"
    "length" => "\{args[0]}.length()"
    // `[a, depth]`: same shape as the (nested) array `a`
    "zeros_like" | "deep_copy" => {
      fn go(x : String, d : Int, k : Int) -> String {
        if d <= 1 {
          if name == "zeros_like" {
            "Array::make(\{x}.length(), 0.0)"
          } else {
            "\{x}.copy()"
          }
        } else {
          "\{x}.map(fn(r\{k}) { \{go("r\{k}", d - 1, k + 1)} })"
        }
      }

      let mut d = 0
      for c in args[1] {
        d = d * 10 + (c.to_int() - '0'.to_int())
      }
      go(args[0], d, 1)
    }
    _ => "@math.\{name}(\{args.join(", ")})"
  }
}

///|
pub fn render(e : IExpr) -> String {
  match e {
    INum(s) => if s.has_prefix("-") { "(\{s})" } else { s }
    IBool(b) => b.to_string()
    IVar(v) => v
    IBin(op, a, b) => "(\{render(a)} \{op} \{render(b)})"
    IUn(op, a) => "(\{op}\{render(a)})"
    IIntr(name, args) => intr_call(name, args.map(render))
    IIndex(a, i) => "\{a}[\{render(i)}]"
    ICond(c, a, b) => "(if \{render(c)} { \{render(a)} } else { \{render(b)} })"
    IPath(b, accs, t) => render_path(render(b), accs[:], t, 0)
    IMakei(i, n, e) => "Array::makei(\{render(n)}, fn(\{i}) { \{render(e)} })"
    IStruct(n, fs) =>
      "\{n}::{ " + fs.map(fn(f) { "\{f.0}: \{render(f.1)}" }).join(", ") + " }"
    IEnum(n, tag, vs) => {
      let ctor = fn(v : (String, Array[(String?, IExpr)])) {
        if v.1.length() == 0 {
          "\{n}::\{v.0}"
        } else {
          let args = v.1.map(fn(a) {
            match a.0 {
              Some(l) => "\{l}=\{render(a.1)}"
              None => render(a.1)
            }
          })
          "\{n}::\{v.0}(\{args.join(", ")})"
        }
      }
      if vs.length() == 1 {
        ctor(vs[0])
      } else {
        let t = render(tag)
        let mut s = "{ " + ctor(vs[vs.length() - 1]) + " }"
        for k = vs.length() - 2; k >= 0; k = k - 1 {
          s = "if \{t} == \{k} { \{ctor(vs[k])} } else " + s
        }
        "(" + s + ")"
      }
    }
  }
}

///|
fn is_arith(op : String) -> Bool {
  op is ("+" | "-" | "*" | "/" | "%")
}

///|
fn is_float_lit(s : String) -> Bool {
  s.contains(".") || s.contains("e") || s.contains("E")
}

///|
/// Static type of an IR expression.
fn ity(types : Map[String, Ty], e : IExpr) -> Ty {
  match e {
    INum(s) => if is_float_lit(s) { TDouble } else { TInt }
    IBool(_) => TBool
    IVar(v) => types.get(v).unwrap_or(TInt)
    IBin(op, a, _) => if is_arith(op) { ity(types, a) } else { TBool }
    IUn("!", _) => TBool
    IUn(_, a) => ity(types, a)
    IIntr("length" | "to_int", _) => TInt
    IIntr("zeros_like" | "deep_copy", [a, ..]) => ity(types, a)
    IIntr(_, _) => TDouble
    IIndex(a, _) =>
      match types.get(a) {
        Some(TArray(t)) | Some(TFixedArray(t)) => t
        _ => TInt
      }
    ICond(_, a, _) => ity(types, a)
    IStruct(n, _) | IEnum(n, _, _) => TStruct(n)
    IMakei(i, _, e) => {
      let t = types.copy()
      t.set(i, TInt)
      TArray(ity(t, e))
    }
    IPath(_, _, t) => t
  }
}

///|
fn has_deriv(t : Ty) -> Bool {
  t == TDouble || is_diff_array(t)
}

///|
/// An array of Doubles or a (nested) array of such arrays: `Array[Array[Double]]`.
fn is_diff_array(t : Ty) -> Bool {
  match t {
    TArray(TDouble) | TFixedArray(TDouble) => true
    TArray(e) => is_diff_array(e)
    _ => false
  }
}

///|
/// An array whose elements are arrays (rows are references).
fn is_nested_array(t : Ty) -> Bool {
  t is (TArray(TArray(_) | TFixedArray(_)) | TFixedArray(TArray(_) | TFixedArray(_)))
}

///|
/// Nesting depth of an array type (`Array[Double]` is 1).
fn array_depth(t : Ty) -> Int {
  match t {
    TArray(e) | TFixedArray(e) => 1 + array_depth(e)
    _ => 0
  }
}

///|
fn elem_type(t : Ty) -> Ty {
  match t {
    TArray(e) | TFixedArray(e) => e
    _ => TInt
  }
}

// ---------------------------------------------------------------------------
// Analyses

///|
fn expr_reads(e : IExpr, out : Set[String]) -> Unit {
  match e {
    IVar(v) => out.insert(v)
    IPath(b, _, _) => expr_reads(b, out)
    IStruct(_, fs) =>
      for f in fs {
        expr_reads(f.1, out)
      }
    IMakei(_, n, e) => {
      expr_reads(n, out)
      expr_reads(e, out)
    }
    IEnum(_, t, vs) => {
      expr_reads(t, out)
      for v in vs {
        for a in v.1 {
          expr_reads(a.1, out)
        }
      }
    }
    IIndex(a, i) => {
      out.insert(a)
      expr_reads(i, out)
    }
    IBin(_, a, b) => {
      expr_reads(a, out)
      expr_reads(b, out)
    }
    IUn(_, a) => expr_reads(a, out)
    IIntr(_, args) =>
      for a in args {
        expr_reads(a, out)
      }
    ICond(c, a, b) => {
      expr_reads(c, out)
      expr_reads(a, out)
      expr_reads(b, out)
    }
    INum(_) | IBool(_) => ()
  }
}

///|
fn stmt_reads(s : IStmt, out : Set[String]) -> Unit {
  match s {
    IAssign(_, e) | IPush(_, e) => expr_reads(e, out)
    IFStore(v, _, e) => {
      out.insert(v)
      expr_reads(e, out)
    }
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
    ICallS(_, _, args) =>
      for a in args {
        expr_reads(a, out)
      }
    ICopy(_, src) => out.insert(src)
  }
}

///|
/// Variables and arrays a statement may write. Array arguments of calls are
/// conservatively treated as written.
fn stmt_writes(s : IStmt, out : Set[String]) -> Unit {
  match s {
    IAssign(v, _)
    | IStore(v, _, _)
    | IAlloc(v, _, _)
    | IPush(v, _)
    | ICopy(v, _)
    | IFStore(v, _, _) => out.insert(v)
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
    ICallS(outs, _, args) => {
      for o in outs {
        if o is Some(v) {
          out.insert(v)
        }
      }
      for a in args {
        if a is IVar(v) {
          out.insert(v)
        }
      }
    }
  }
}

///|
/// Scalar (re)definitions: how often each variable is assigned, and whether
/// any assignment happens inside a loop.
fn assign_info(body : Array[IStmt]) -> (Map[String, Int32], Set[String]) {
  let counts : Map[String, Int32] = Map([])
  let in_loop : Set[String] = Set([])
  fn note(v : String, depth : Int32) {
    counts.set(v, counts.get(v).unwrap_or(0) + 1)
    if depth > 0 {
      in_loop.insert(v)
    }
  }

  fn go(ss : Array[IStmt], depth : Int32) -> Unit {
    for s in ss {
      match s {
        IAssign(v, _) | IAlloc(v, _, _) | ICopy(v, _) => note(v, depth)
        ICallS(outs, _, _) =>
          for o in outs {
            if o is Some(v) {
              note(v, depth)
            }
          }
        IIf(_, t, e) => {
          go(t, depth)
          go(e, depth)
        }
        IWhile(_, b) => go(b, depth + 1)
        IStore(_, _, _) | IPush(_, _) | IFStore(_, _, _) => ()
      }
    }
  }

  go(body, 0)
  (counts, in_loop)
}

///|
/// Variables whose old value must be put on the tape before being overwritten.
fn saved_vars(lf : LFn) -> (Set[String], Map[String, Int32]) {
  let (counts, in_loop) = assign_info(lf.body)
  let saved = Set([])
  for v, n in counts {
    if n > 1 || in_loop.contains(v) {
      saved.insert(v)
    }
  }
  (saved, counts)
}

///|
/// `zeros_like(a)` / `deep_copy(a)` for an array `a : t` (`IAssign` it).
fn shape_op(op : String, a : IExpr, t : Ty) -> IExpr {
  IIntr(op, [a, INum(array_depth(t).to_string())])
}

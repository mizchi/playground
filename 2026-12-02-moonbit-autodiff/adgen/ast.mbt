///|
#derive(Debug)
pub(all) suberror ParseError {
  ParseError(String)
}

///|
#derive(Eq, Debug)
pub(all) enum Ty {
  TDouble
  TInt
  TBool
  TUnit
  TArray(Ty)
  TFixedArray(Ty)
  TTuple(Array[Ty])
  TStruct(String)
  TFunc(Array[Ty], Ty) // `(A, B) -> R` (only for inlined code)
}

///|
pub fn Ty::to_moonbit(self : Ty) -> String {
  match self {
    TDouble => "Double"
    TInt => "Int"
    TBool => "Bool"
    TUnit => "Unit"
    TArray(t) => "Array[\{t.to_moonbit()}]"
    TFixedArray(t) => "FixedArray[\{t.to_moonbit()}]"
    TTuple(ts) => "(" + ts.map(fn(t) { t.to_moonbit() }).join(", ") + ")"
    TStruct(n) => n
    TFunc(ps, r) =>
      "(" + ps.map(fn(t) { t.to_moonbit() }).join(", ") + ") -> " + r.to_moonbit()
  }
}

///|
pub fn Ty::is_array(self : Ty) -> Bool {
  self is (TArray(_) | TFixedArray(_))
}

///|
#derive(Debug)
pub(all) enum Expr {
  Num(String, Bool) // literal text, is_float
  BoolLit(Bool)
  Var(String)
  Bin(String, Expr, Expr)
  Un(String, Expr)
  Call(String, Array[Expr]) // `f(..)`, `@math.sin(..)`, `Double::from_int(..)`
  Method(Expr, String, Array[Expr]) // `x.sqrt()`
  Index(Expr, Expr)
  If(Expr, Block, Block?)
  BlockE(Block)
  Tuple(Array[Expr])
  ArrayLit(Array[Expr]) // `[a, b, c]`
  Field(Expr, String) // `p.x`
  /// `P::{ a: e, .. }` / `{ ..p, a: e }`: type name, fields, spread source
  StructLit(String?, Array[(String, Expr)], Expr?)
  /// `fn(x, y : Double) -> T { .. }`, `x => e`, local `fn f(..) { .. }`
  /// (params, result type, body, own name for local named functions)
  Lambda(Array[(String, Ty?)], Ty?, Block, String?)
  Labeled(String, Expr) // `init=e` in an argument list
  /// `match e { pat (if guard)? => body, .. }`
  Match(Expr, Array[(Pat, Expr?, Expr)])
}

///|
/// Patterns of `match` arms.
#derive(Debug)
pub(all) enum Pat {
  PWild
  PVar(String)
  PLit(Expr) // a number or boolean literal
  PRange(Expr, Expr, Bool) // `lo..<hi` / `lo..=hi`
  PTuple(Array[Pat])
  /// `V(p, ..)` / `E::V(label=p, label~)`: name, (label, pattern), has `..`
  PCtor(String, Array[(String?, Pat)], Bool)
  PStruct(Array[(String, Pat)], Bool) // `{ a, b: p, .. }`
  POr(Array[Pat])
  PAs(Pat, String)
}

///|
#derive(Debug)
pub(all) struct Block {
  stmts : Array[Stmt]
  tail : Expr?
}

///|
#derive(Debug)
pub(all) enum Stmt {
  Let(String, Bool, Ty?, Expr) // name, mut, annotation, value
  LetTuple(Array[String?], Expr) // `let (a, _, b) = f(..)`
  Assign(String, String, Expr) // name, op ("=", "+=", ...), value
  IndexAssign(Expr, Expr, String, Expr) // array, index, op, value
  ExprS(Expr)
  While(Expr, Block)
  ForRange(String, Expr, Expr, Bool, Block) // var, lo, hi, inclusive, body
  ForC(String, Expr, Expr, Stmt?, Block) // var, init, cond, update, body
  Return(Expr?)
  Break
  Continue
  Guard(Expr, Block) // `guard c else { .. }`
  ForEach(String?, String, Expr, Block) // `for (i,)? x in xs { .. }`
  FieldAssign(Expr, String, Expr) // `p.a.b = e`, `p.a += e`
}

///|
#derive(Eq, Debug)
pub(all) enum Mode {
  Forward
  Reverse
  Differentiable
}

///|
/// `#autodiff.forward(d_f, Dual, Const, Dual)` etc.
#derive(Debug)
pub(all) struct AdAttr {
  mode : Mode
  out_name : String
  acts : Array[String]
  /// type arguments for a generic function: `"T=Double"`
  targs : Array[String]
  line : Int32
}

///|
#derive(Debug)
pub(all) struct FnDecl {
  vis : String // "", "pub ", "pub(all) " ...
  name : String
  tparams : Array[String] // type parameters of a generic function
  params : Array[(String, Ty)]
  ret : Ty
  body : Block?
  attrs : Array[AdAttr]
  line : Int32
}

///|
/// A top-level `struct` with named fields: (name, type, mutable).
#derive(Debug)
pub(all) struct StructDef {
  name : String
  fields : Array[(String, Ty, Bool)]
}

///|
/// A top-level `enum`: variants with their (optionally labeled) payloads.
#derive(Debug)
pub(all) struct EnumDef {
  name : String
  variants : Array[(String, Array[(String?, Ty)])]
}

///|
/// Everything `generate` needs from a source file.
#derive(Debug)
pub(all) struct Module {
  decls : Array[FnDecl]
  globals : Map[String, Ty] // top-level `let` / `const` with a known type
  structs : Map[String, StructDef]
  enums : Map[String, EnumDef]
}

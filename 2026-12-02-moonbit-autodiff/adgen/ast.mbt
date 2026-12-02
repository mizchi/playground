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
  IndexAssign(String, Expr, String, Expr) // array, index, op, value
  ExprS(Expr)
  While(Expr, Block)
  ForRange(String, Expr, Expr, Bool, Block) // var, lo, hi, inclusive, body
  ForC(String, Expr, Expr, Stmt?, Block) // var, init, cond, update, body
  Return(Expr?)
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
  line : Int32
}

///|
#derive(Debug)
pub(all) struct FnDecl {
  vis : String // "", "pub ", "pub(all) " ...
  name : String
  params : Array[(String, Ty)]
  ret : Ty
  body : Block?
  attrs : Array[AdAttr]
  line : Int32
}

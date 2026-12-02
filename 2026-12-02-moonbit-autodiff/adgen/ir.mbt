///|
/// Normalized IR. All locals are alpha-renamed to unique names and hoisted, so
/// every statement is a plain assignment, store, `if` or `while`.
#derive(Debug)
pub(all) enum IExpr {
  INum(String) // literal already spelled with its final type
  IBool(Bool)
  IVar(String)
  IBin(String, IExpr, IExpr)
  IUn(String, IExpr)
  IIntr(String, Array[IExpr]) // math intrinsics, `to_double`, `length`
  ICall(String, Array[IExpr]) // call to another differentiable fn
  IIndex(String, IExpr)
}

///|
#derive(Debug)
pub(all) enum IStmt {
  IAssign(String, IExpr)
  IStore(String, IExpr, IExpr)
  IIf(IExpr, Array[IStmt], Array[IStmt])
  IWhile(IExpr, Array[IStmt])
  IAlloc(String, IExpr, IExpr) // `let a = Array::make(n, init)`
}

///|
pub(all) struct LFn {
  decl : FnDecl
  locals : Array[(String, Ty)] // hoisted locals in declaration order
  types : Map[String, Ty] // params + locals
  body : Array[IStmt]
  ret_var : String? // `__ret` for Double-returning functions
  /// variables that must be saved on the tape before being overwritten
  saved : Set[String]
  /// array params written by the function body
  written_params : Set[String]
  /// number of static assignments per local
  assign_count : Map[String, Int32]
}

///|
let math_unary : Array[String] = [
  "sin", "cos", "tan", "asin", "acos", "atan", "sinh", "cosh", "tanh", "asinh", "acosh",
  "atanh", "exp", "expm1", "ln", "ln_1p", "log2", "log10", "cbrt", "floor", "ceil",
  "round", "trunc",
]

///|
let math_binary : Array[String] = ["pow", "atan2", "hypot"]

///|
pub fn render(e : IExpr) -> String {
  match e {
    INum(s) => if s.has_prefix("-") { "(\{s})" } else { s }
    IBool(b) => b.to_string()
    IVar(v) => v
    IBin(op, a, b) => "(\{render(a)} \{op} \{render(b)})"
    IUn(op, a) => "(\{op}\{render(a)})"
    IIntr(name, args) =>
      match (name, args) {
        ("sqrt", [a]) => "Double::sqrt(\{render(a)})"
        ("abs", [a]) => "Double::abs(\{render(a)})"
        ("to_double", [a]) => "\{render(a)}.to_double()"
        ("length", [a]) => "\{render(a)}.length()"
        _ => "@math.\{name}(\{render_args(args)})"
      }
    ICall(f, args) => "\{f}(\{render_args(args)})"
    IIndex(a, i) => "\{a}[\{render(i)}]"
  }
}

///|
fn render_args(args : Array[IExpr]) -> String {
  args.map(render).join(", ")
}

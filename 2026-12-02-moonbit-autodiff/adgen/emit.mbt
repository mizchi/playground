///|
priv struct Emitter {
  lines : Array[String]
  mut indent : Int32
  mut counter : Int32
}

///|
fn Emitter::new() -> Emitter {
  { lines: [], indent: 1, counter: 0, }
}

///|
fn Emitter::line(self : Emitter, s : String) -> Unit {
  self.lines.push(" ".repeat(self.indent * 2) + s)
}

///|
fn Emitter::open(self : Emitter, s : String) -> Unit {
  self.line(s)
  self.indent += 1
}

///|
fn Emitter::close(self : Emitter, s : String) -> Unit {
  self.indent -= 1
  self.line(s)
}

///|
fn Emitter::fresh(self : Emitter, prefix : String) -> String {
  self.counter += 1
  "\{prefix}\{self.counter}"
}

///|
fn Emitter::to_string(self : Emitter) -> String {
  self.lines.join("\n")
}

///|
fn default_value(t : Ty) -> String {
  match t {
    TDouble => "0.0"
    TInt => "0"
    TBool => "false"
    TArray(_) => "[]"
    TFixedArray(e) => "FixedArray::make(0, \{default_value(e)})"
    TUnit => "()"
  }
}

///|
fn zeros_like(t : Ty, arr : String) -> String {
  match t {
    TFixedArray(_) => "FixedArray::make(\{arr}.length(), 0.0)"
    _ => "Array::make(\{arr}.length(), 0.0)"
  }
}

///|
fn alloc_expr(t : Ty, n : String, init : String) -> String {
  match t {
    TFixedArray(_) => "FixedArray::make(\{n}, \{init})"
    _ => "Array::make(\{n}, \{init})"
  }
}

///|
/// Shape a list of result expressions as MoonBit would expect: Unit, a single
/// value, or a tuple.
fn tuple_of(xs : Array[String]) -> String {
  match xs.length() {
    0 => "()"
    1 => xs[0]
    _ => "(" + xs.join(", ") + ")"
  }
}

///|
fn tuple_type(n : Int32) -> String {
  match n {
    0 => "Unit"
    1 => "Double"
    _ => "(" + Array::make(n, "Double").join(", ") + ")"
  }
}

///|
fn is_double_array(t : Ty) -> Bool {
  t is (TArray(TDouble) | TFixedArray(TDouble))
}

///|
/// Static type of an IR expression.
fn ity(types : Map[String, Ty], fns : Map[String, FnDecl], e : IExpr) -> Ty {
  match e {
    INum(s) =>
      if s.contains(".") || s.contains("e") || s.contains("E") {
        TDouble
      } else {
        TInt
      }
    IBool(_) => TBool
    IVar(v) => types.get(v).unwrap_or(TInt)
    IBin(op, a, _) => if is_arith(op) { ity(types, fns, a) } else { TBool }
    IUn("!", _) => TBool
    IUn(_, a) => ity(types, fns, a)
    IIntr("length", _) => TInt
    IIntr(_, _) => TDouble
    ICall(f, _) => fns.get(f).map(fn(d) { d.ret }).unwrap_or(TDouble)
    IIndex(a, _) =>
      match types.get(a) {
        Some(TArray(t)) | Some(TFixedArray(t)) => t
        _ => TInt
      }
  }
}

///|
priv struct Parser {
  toks : Array[Token]
  mut pos : Int32
  /// inside a `match` guard, `x =>` ends the guard instead of starting a lambda
  mut in_guard : Bool
}

///|
fn Parser::peek(self : Parser) -> Token {
  self.toks[self.pos]
}

///|
fn Parser::peek_at(self : Parser, k : Int32) -> Token {
  let i = self.pos + k
  if i < self.toks.length() {
    self.toks[i]
  } else {
    self.toks[self.toks.length() - 1]
  }
}

///|
fn Parser::next(self : Parser) -> Token {
  let t = self.toks[self.pos]
  if t.kind != EOF {
    self.pos += 1
  }
  t
}

///|
fn Parser::at(self : Parser, text : String) -> Bool {
  let t = self.peek()
  (t.kind == Sym || t.kind == Ident) && t.text == text
}

///|
fn Parser::fail(self : Parser, msg : String) -> ParseError {
  let t = self.peek()
  ParseError("line \{t.line}: \{msg} (found `\{t.text}`)")
}

///|
fn Parser::expect(self : Parser, text : String) -> Unit raise ParseError {
  if self.at(text) {
    ignore(self.next())
  } else {
    raise self.fail("expected `\{text}`")
  }
}

///|
fn Parser::ident(self : Parser) -> String raise ParseError {
  let t = self.peek()
  if t.kind == Ident {
    ignore(self.next())
    t.text
  } else {
    raise self.fail("expected identifier")
  }
}

///|
fn Parser::skip_semis(self : Parser) -> Unit {
  while self.at(";") {
    ignore(self.next())
  }
}

// ---------------------------------------------------------------------------
// Types

///|
fn Parser::parse_type(self : Parser) -> Ty raise ParseError {
  if self.at("(") {
    ignore(self.next())
    let ts = []
    while !self.at(")") {
      ts.push(self.parse_type())
      if self.at(",") {
        ignore(self.next())
      } else {
        break
      }
    }
    self.expect(")")
    if self.at("->") {
      ignore(self.next())
      return TFunc(ts, self.parse_type())
    }
    return match ts.length() {
      0 => TUnit
      1 => ts[0]
      _ => TTuple(ts)
    }
  }
  let name = self.ident()
  match name {
    "Double" => TDouble
    "Int" | "Int32" => TInt
    "Bool" => TBool
    "Unit" => TUnit
    "Array" | "FixedArray" => {
      self.expect("[")
      let inner = self.parse_type()
      self.expect("]")
      if name == "Array" {
        TArray(inner)
      } else {
        TFixedArray(inner)
      }
    }
    _ =>
      match name.iter().next() {
        Some(c) if c >= 'A' && c <= 'Z' && !self.at("[") => TStruct(name)
        _ => raise ParseError("unsupported type `\{name}`")
      }
  }
}

// ---------------------------------------------------------------------------
// Expressions

///|
fn binop_prec(op : String) -> Int32 {
  match op {
    "||" => 1
    "&&" => 2
    "==" | "!=" | "<" | ">" | "<=" | ">=" => 3
    "+" | "-" => 4
    "*" | "/" | "%" => 5
    _ => -1
  }
}

///|
fn Parser::parse_expr(self : Parser) -> Expr raise ParseError {
  self.parse_binary(1)
}

///|
fn Parser::parse_binary(
  self : Parser,
  min_prec : Int32,
) -> Expr raise ParseError {
  let mut lhs = self.parse_unary()
  while true {
    let t = self.peek()
    if t.kind != Sym || t.nl_before {
      break
    }
    let prec = binop_prec(t.text)
    if prec < min_prec {
      break
    }
    ignore(self.next())
    let rhs = self.parse_binary(prec + 1)
    lhs = Bin(t.text, lhs, rhs)
  }
  lhs
}

///|
fn Parser::parse_unary(self : Parser) -> Expr raise ParseError {
  if self.at("-") {
    ignore(self.next())
    let e = self.parse_unary()
    match e {
      Num(s, f) => Num("-" + s, f)
      _ => Un("-", e)
    }
  } else if self.at("!") {
    ignore(self.next())
    Un("!", self.parse_unary())
  } else {
    self.parse_postfix()
  }
}

///|
fn Parser::parse_args(self : Parser) -> Array[Expr] raise ParseError {
  self.expect("(")
  let args = []
  while !self.at(")") {
    let t1 = self.peek_at(1)
    if self.peek().kind == Ident && t1.kind == Sym && t1.text == "=" {
      // labeled argument `init=e`
      let name = self.ident()
      ignore(self.next())
      args.push(Labeled(name, self.parse_expr()))
    } else {
      args.push(self.parse_expr())
    }
    if self.at(",") {
      ignore(self.next())
    } else {
      break
    }
  }
  self.expect(")")
  args
}

///|
/// `(x, y : Double)` of a closure.
fn Parser::parse_lambda_params(
  self : Parser,
) -> Array[(String, Ty?)] raise ParseError {
  self.expect("(")
  let ps = []
  while !self.at(")") {
    let n = self.ident()
    let ty = if self.at(":") {
      ignore(self.next())
      Some(self.parse_type())
    } else {
      None
    }
    ps.push((n, ty))
    if self.at(",") {
      ignore(self.next())
    } else {
      break
    }
  }
  self.expect(")")
  ps
}

///|
/// The rest of `fn (name)? (params) (-> T)? { body }` after `fn` / the name.
fn Parser::parse_fn_lambda(
  self : Parser,
  name : String?,
) -> Expr raise ParseError {
  let ps = self.parse_lambda_params()
  let ret = if self.at("->") {
    ignore(self.next())
    Some(self.parse_type())
  } else {
    None
  }
  if self.at("raise") || self.at("noraise") || self.at("async") {
    raise self.fail("closures that raise are not supported")
  }
  Lambda(ps, ret, self.parse_block(), name)
}

///|
/// Body of an arrow function `.. => e`.
fn Parser::parse_arrow_body(self : Parser) -> Block raise ParseError {
  self.expect("=>")
  { stmts: [], tail: Some(self.parse_expr()) }
}

///|
/// Whether the `(` at the cursor starts the parameter list of `(..) => e`.
fn Parser::at_arrow_params(self : Parser) -> Bool {
  let mut depth = 0
  let mut k = 0
  while true {
    let t = self.peek_at(k)
    if t.kind == EOF {
      return false
    }
    if t.kind == Sym && t.text == "(" {
      depth += 1
    } else if t.kind == Sym && t.text == ")" {
      depth -= 1
      if depth == 0 {
        let n = self.peek_at(k + 1)
        return n.kind == Sym && n.text == "=>"
      }
    }
    k += 1
  }
  false
}

///|
/// The fields of a struct literal, after its `{`.
fn Parser::parse_struct_lit(
  self : Parser,
  name : String?,
) -> Expr raise ParseError {
  self.expect("{")
  let fields = []
  let mut spread = None
  while !self.at("}") {
    if self.at("..") {
      ignore(self.next())
      spread = Some(self.parse_expr())
    } else {
      let f = self.ident()
      if self.at(":") {
        ignore(self.next())
        fields.push((f, self.parse_expr()))
      } else {
        fields.push((f, Var(f))) // punning: `{ x, y }`
      }
    }
    if self.at(",") || self.at(";") {
      ignore(self.next())
    } else {
      break
    }
  }
  self.expect("}")
  StructLit(name, fields, spread)
}

///|
fn Parser::parse_postfix(self : Parser) -> Expr raise ParseError {
  let mut e = self.parse_primary()
  while true {
    let t = self.peek()
    if t.text == "." && t.kind == Sym {
      ignore(self.next())
      let m = self.ident()
      if self.at("(") && !self.peek().nl_before {
        e = Method(e, m, self.parse_args())
      } else {
        e = Field(e, m)
      }
    } else if t.text == "[" && t.kind == Sym && !t.nl_before {
      ignore(self.next())
      let idx = self.parse_expr()
      self.expect("]")
      e = Index(e, idx)
    } else if t.text == "(" &&
      t.kind == Sym &&
      !t.nl_before &&
      e is (Index(_, _) | Field(_, _)) {
      // `fs[i](x)`: calling a closure taken from an array
      e = Method(e, "__call", self.parse_args())
    } else {
      break
    }
  }
  e
}

///|
fn Parser::parse_primary(self : Parser) -> Expr raise ParseError {
  let t = self.peek()
  match t.kind {
    IntLit => {
      ignore(self.next())
      Num(t.text, false)
    }
    FloatLit => {
      ignore(self.next())
      Num(t.text, true)
    }
    PkgIdent => {
      ignore(self.next())
      // @pkg.fn(args)  or  @pkg.Type::method(args)
      self.expect(".")
      let mut name = t.text + "." + self.ident()
      if self.at("::") {
        ignore(self.next())
        name = name + "::" + self.ident()
      }
      if self.at("(") && !self.peek().nl_before {
        Call(name, self.parse_args())
      } else {
        Var(name) // a package constant such as `@math.PI`
      }
    }
    Ident =>
      match t.text {
        "true" => {
          ignore(self.next())
          BoolLit(true)
        }
        "false" => {
          ignore(self.next())
          BoolLit(false)
        }
        "if" => self.parse_if()
        "match" => self.parse_match()
        "fn" => {
          ignore(self.next())
          self.parse_fn_lambda(None)
        }
        _ => {
          ignore(self.next())
          if self.at("=>") && !self.in_guard {
            return Lambda([(t.text, None)], None, self.parse_arrow_body(), None)
          }
          if self.at("::") {
            ignore(self.next())
            if self.at("{") {
              return self.parse_struct_lit(Some(t.text))
            }
            let m = self.ident()
            Call(t.text + "::" + m, self.parse_args())
          } else if self.at("(") && !self.peek().nl_before {
            Call(t.text, self.parse_args())
          } else {
            Var(t.text)
          }
        }
      }
    Sym =>
      if t.text == "(" && !self.in_guard && self.at_arrow_params() {
        let ps = self.parse_lambda_params()
        Lambda(ps, None, self.parse_arrow_body(), None)
      } else if t.text == "(" {
        ignore(self.next())
        let e = self.parse_expr()
        if self.at(",") {
          let es = [e]
          while self.at(",") {
            ignore(self.next())
            if self.at(")") {
              break
            }
            es.push(self.parse_expr())
          }
          self.expect(")")
          Tuple(es)
        } else {
          self.expect(")")
          e
        }
      } else if t.text == "{" {
        let t1 = self.peek_at(1)
        let t2 = self.peek_at(2)
        if (t1.kind == Sym && t1.text == "..") ||
          (t1.kind == Ident && t2.kind == Sym && t2.text == ":") {
          self.parse_struct_lit(None)
        } else {
          BlockE(self.parse_block())
        }
      } else if t.text == "[" {
        ignore(self.next())
        let es = []
        while !self.at("]") {
          es.push(self.parse_expr())
          if self.at(",") {
            ignore(self.next())
          } else {
            break
          }
        }
        self.expect("]")
        ArrayLit(es)
      } else {
        raise self.fail("unexpected symbol")
      }
    _ => raise self.fail("unsupported expression")
  }
}

///|
fn Parser::parse_if(self : Parser) -> Expr raise ParseError {
  self.expect("if")
  let cond = self.parse_expr()
  let thn = self.parse_block()
  if self.at("else") {
    ignore(self.next())
    if self.at("if") {
      let e = self.parse_if()
      If(cond, thn, Some({ stmts: [], tail: Some(e), }))
    } else {
      If(cond, thn, Some(self.parse_block()))
    }
  } else {
    If(cond, thn, None)
  }
}

///|
fn Parser::parse_match(self : Parser) -> Expr raise ParseError {
  self.expect("match")
  let scrut = self.parse_expr()
  self.expect("{")
  let arms = []
  self.skip_semis()
  while !self.at("}") {
    let pat = self.parse_pattern()
    let guard_ = if self.at("if") {
      ignore(self.next())
      self.in_guard = true
      let g = self.parse_expr()
      self.in_guard = false
      Some(g)
    } else {
      None
    }
    self.expect("=>")
    // an arm body may be any statement (`x += 1`, `return e`, ..)
    let body = match self.parse_stmt() {
      ExprS(e) => e
      s => BlockE({ stmts: [s], tail: None })
    }
    arms.push((pat, guard_, body))
    while self.at(";") || self.at(",") {
      ignore(self.next())
    }
  }
  self.expect("}")
  Match(scrut, arms)
}

///|
fn Parser::parse_pattern(self : Parser) -> Pat raise ParseError {
  let first = self.parse_pat_as()
  if !self.at("|") {
    return first
  }
  let alts = [first]
  while self.at("|") {
    ignore(self.next())
    alts.push(self.parse_pat_as())
  }
  POr(alts)
}

///|
fn Parser::parse_pat_as(self : Parser) -> Pat raise ParseError {
  let p = self.parse_pat_atom()
  if self.at("as") {
    ignore(self.next())
    PAs(p, self.ident())
  } else {
    p
  }
}

///|
fn Parser::parse_pat_lit(self : Parser) -> Expr raise ParseError {
  let neg = if self.at("-") {
    ignore(self.next())
    true
  } else {
    false
  }
  let t = self.next()
  let sign = if neg { "-" } else { "" }
  match t.kind {
    IntLit => Num(sign + t.text, false)
    FloatLit => Num(sign + t.text, true)
    _ => raise ParseError("line \{t.line}: expected a literal pattern")
  }
}

///|
fn Parser::parse_pat_atom(self : Parser) -> Pat raise ParseError {
  let t = self.peek()
  if t.kind == IntLit || t.kind == FloatLit || self.at("-") {
    let lo = self.parse_pat_lit()
    if self.at("..<") || self.at("..=") {
      let inclusive = self.next().text == "..="
      return PRange(lo, self.parse_pat_lit(), inclusive)
    }
    return PLit(lo)
  }
  if self.at("(") {
    ignore(self.next())
    let ps = []
    let mut comma = false
    while !self.at(")") {
      ps.push(self.parse_pattern())
      if self.at(",") {
        comma = true
        ignore(self.next())
      } else {
        break
      }
    }
    self.expect(")")
    return if ps.length() == 1 && !comma { ps[0] } else { PTuple(ps) }
  }
  if self.at("{") {
    ignore(self.next())
    let fields = []
    let mut rest = false
    while !self.at("}") {
      if self.at("..") {
        ignore(self.next())
        rest = true
      } else {
        let f = self.ident()
        if self.at(":") {
          ignore(self.next())
          fields.push((f, self.parse_pattern()))
        } else {
          fields.push((f, PVar(f)))
        }
      }
      if self.at(",") || self.at(";") {
        ignore(self.next())
      } else {
        break
      }
    }
    self.expect("}")
    return PStruct(fields, rest)
  }
  let name = self.ident()
  match name {
    "_" => return PWild
    "true" => return PLit(BoolLit(true))
    "false" => return PLit(BoolLit(false))
    _ => ()
  }
  let upper = match name.iter().next() {
    Some(c) => c >= 'A' && c <= 'Z'
    None => false
  }
  if !upper && !self.at("::") {
    return PVar(name)
  }
  let mut cname = name
  if self.at("::") {
    ignore(self.next())
    cname = name + "::" + self.ident()
  }
  let args = []
  let mut rest = false
  if self.at("(") {
    ignore(self.next())
    while !self.at(")") {
      if self.at("..") {
        ignore(self.next())
        rest = true
      } else if self.peek().kind == Ident && self.peek_at(1).text == "~" {
        let l = self.ident()
        ignore(self.next())
        args.push((Some(l), PVar(l)))
      } else if self.peek().kind == Ident && self.peek_at(1).text == "=" {
        let l = self.ident()
        ignore(self.next())
        args.push((Some(l), self.parse_pattern()))
      } else {
        args.push((None, self.parse_pattern()))
      }
      if self.at(",") {
        ignore(self.next())
      } else {
        break
      }
    }
    self.expect(")")
  }
  PCtor(cname, args, rest)
}

// ---------------------------------------------------------------------------
// Statements

///|
fn Parser::parse_block(self : Parser) -> Block raise ParseError {
  self.expect("{")
  let stmts : Array[Stmt] = []
  let mut tail : Expr? = None
  self.skip_semis()
  while !self.at("}") {
    if tail is Some(e) {
      // the previous "tail" was actually an expression statement
      stmts.push(ExprS(e))
      tail = None
    }
    match self.parse_stmt() {
      ExprS(e) => tail = Some(e)
      s => stmts.push(s)
    }
    self.skip_semis()
  }
  self.expect("}")
  // `if` without else used as a trailing statement is not a value
  if tail is Some(If(_, _, None) as e) {
    stmts.push(ExprS(e))
    tail = None
  }
  { stmts, tail, }
}

///|
fn is_assign_op(s : String) -> Bool {
  s is ("=" | "+=" | "-=" | "*=" | "/=")
}

///|
fn Parser::parse_stmt(self : Parser) -> Stmt raise ParseError {
  let t = self.peek()
  if t.kind == Ident {
    match t.text {
      "let" => {
        ignore(self.next())
        if self.at("(") {
          ignore(self.next())
          let pats : Array[String?] = []
          while !self.at(")") {
            let n = self.ident()
            pats.push(if n == "_" { None } else { Some(n) })
            if self.at(",") {
              ignore(self.next())
            } else {
              break
            }
          }
          self.expect(")")
          self.expect("=")
          return LetTuple(pats, self.parse_expr())
        }
        let is_mut = if self.at("mut") {
          ignore(self.next())
          true
        } else {
          false
        }
        let name = self.ident()
        let ann = if self.at(":") {
          ignore(self.next())
          Some(self.parse_type())
        } else {
          None
        }
        self.expect("=")
        return Let(name, is_mut, ann, self.parse_expr())
      }
      "while" => {
        ignore(self.next())
        let cond = self.parse_expr()
        return While(cond, self.parse_block())
      }
      "for" => return self.parse_for()
      "return" => {
        ignore(self.next())
        if self.at("}") || self.at(";") {
          return Return(None)
        }
        return Return(Some(self.parse_expr()))
      }
      "break" | "continue" => {
        ignore(self.next())
        let n = self.peek()
        if !(n.nl_before || self.at("}") || self.at(";")) {
          raise self.fail("`\{t.text}` with a value is not supported")
        }
        return if t.text == "break" { Break } else { Continue }
      }
      "fn" if self.peek_at(1).kind == Ident => {
        // a local named function
        ignore(self.next())
        let name = self.ident()
        return Let(name, false, None, self.parse_fn_lambda(Some(name)))
      }
      "guard" => {
        ignore(self.next())
        let cond = self.parse_expr()
        if !self.at("else") {
          raise self.fail("`guard` needs an `else` block")
        }
        ignore(self.next())
        return Guard(cond, self.parse_block())
      }
      _ => ()
    }
    // assignment forms: `x = e`, `x += e`, `a[i] = e`
    let t1 = self.peek_at(1)
    if t1.kind == Sym && is_assign_op(t1.text) {
      ignore(self.next())
      ignore(self.next())
      return Assign(t.text, t1.text, self.parse_expr())
    }
    if t1.kind == Sym && (t1.text == "." || t1.text == "[") {
      // `p.a.b = e`, `a[i][j] = e`, `p.xs[i] = e`
      let save = self.pos
      let lhs = self.parse_postfix()
      let op = self.peek()
      if op.kind == Sym && is_assign_op(op.text) {
        match lhs {
          Field(_, _) => {
            ignore(self.next())
            return FieldAssign(lhs, op.text, self.parse_expr())
          }
          Index(a, i) => {
            ignore(self.next())
            return IndexAssign(a, i, op.text, self.parse_expr())
          }
          _ => ()
        }
      }
      self.pos = save
    }
  }
  ExprS(self.parse_expr())
}

///|
fn Parser::parse_for(self : Parser) -> Stmt raise ParseError {
  self.expect("for")
  let v = self.ident()
  if self.at(",") {
    // `for i, x in xs`
    ignore(self.next())
    let x = self.ident()
    self.expect("in")
    let arr = self.parse_expr()
    return ForEach(Some(v), x, arr, self.parse_block())
  }
  if self.at("in") {
    ignore(self.next())
    let lo = self.parse_binary(4)
    let inclusive = if self.at("..<") {
      false
    } else if self.at("..=") || self.at("..<=") {
      true
    } else if self.at("{") {
      return ForEach(None, v, lo, self.parse_block())
    } else {
      raise self.fail("unsupported `for .. in` iteration")
    }
    ignore(self.next())
    let hi = self.parse_binary(4)
    ForRange(v, lo, hi, inclusive, self.parse_block())
  } else {
    self.expect("=")
    let init = self.parse_expr()
    self.expect(";")
    let cond = self.parse_expr()
    self.expect(";")
    let upd = if self.at("{") { None } else { Some(self.parse_stmt()) }
    ForC(v, init, cond, upd, self.parse_block())
  }
}

// ---------------------------------------------------------------------------
// Top level

///|
fn Parser::parse_attr(self : Parser) -> AdAttr? raise ParseError {
  // at `#`
  let line = self.peek().line
  ignore(self.next())
  let t = self.peek()
  if t.kind != Ident || t.text != "autodiff" || self.peek_at(1).text != "." {
    // not ours: skip `#name(...)`
    ignore(self.next())
    while self.at(".") {
      ignore(self.next())
      ignore(self.next())
    }
    if self.at("(") && !self.peek().nl_before {
      self.skip_balanced("(", ")")
    }
    return None
  }
  ignore(self.next())
  ignore(self.next())
  let mode = match self.ident() {
    "forward" => Forward
    "reverse" => Reverse
    "differentiable" => Differentiable
    m => raise ParseError("line \{line}: unknown autodiff mode `\{m}`")
  }
  if mode == Differentiable {
    if self.at("(") {
      self.expect("(")
      self.expect(")")
    }
    return Some({ mode, out_name: "", acts: [], targs: [], line, })
  }
  self.expect("(")
  let out_name = self.ident()
  let acts = []
  let targs = []
  while self.at(",") {
    ignore(self.next())
    if self.at(")") {
      break
    }
    if self.peek().kind == StrLit {
      let t = self.next().text
      targs.push(t.unsafe_substring(start=1, end=t.length() - 1))
    } else {
      acts.push(self.ident())
    }
  }
  self.expect(")")
  Some({ mode, out_name, acts, targs, line, })
}

///|
fn Parser::skip_balanced(self : Parser, open : String, close : String) -> Unit {
  let mut depth = 0
  while self.peek().kind != EOF {
    let t = self.next()
    if t.kind == Sym && t.text == open {
      depth += 1
    } else if t.kind == Sym && t.text == close {
      depth -= 1
      if depth == 0 {
        return
      }
    }
  }
}

///|
/// Parse the signature (and, if `want_body`, the body) of a `fn` at the cursor.
fn Parser::parse_fn(
  self : Parser,
  vis : String,
  attrs : Array[AdAttr],
  want_body : Bool,
) -> FnDecl? raise ParseError {
  let line = self.peek().line
  self.expect("fn")
  let tparams = []
  if self.at("[") {
    // `fn[T : Bound + Bound, U]`: the bounds are not needed
    ignore(self.next())
    while !self.at("]") && self.peek().kind != EOF {
      tparams.push(self.ident())
      if self.at(":") {
        while !self.at(",") && !self.at("]") && self.peek().kind != EOF {
          ignore(self.next())
        }
      }
      if self.at(",") {
        ignore(self.next())
      }
    }
    self.expect("]")
  }
  let mut name = self.ident()
  if self.at("::") {
    // a method `fn Type::name(self : Type, ..)`
    ignore(self.next())
    name = name + "::" + self.ident()
  }
  if !self.at("(") {
    if attrs.length() > 0 {
      raise self.fail("unsupported function signature")
    }
    self.skip_to_body_end()
    return None
  }
  let save = self.pos
  let params = []
  let parsed_sig = try {
    self.expect("(")
    while !self.at(")") {
      let pn = self.ident()
      self.expect(":")
      params.push((pn, self.parse_type()))
      if self.at(",") {
        ignore(self.next())
      } else {
        break
      }
    }
    self.expect(")")
    let ret = if self.at("->") {
      ignore(self.next())
      self.parse_type()
    } else {
      TUnit
    }
    Some(ret)
  } catch {
    e => if attrs.length() > 0 { raise e } else { None }
  }
  // the derivatives of a method `T::f` are methods of `T` as well
  let attrs = match name.find("::") {
    Some(k) => {
      let ty = name.unsafe_substring(start=0, end=k + 2)
      attrs.map(fn(a) {
        if a.mode == Differentiable { a } else { { ..a, out_name: ty + a.out_name } }
      })
    }
    None => attrs
  }
  match parsed_sig {
    None => {
      self.pos = save
      self.skip_to_body_end()
      None
    }
    Some(ret) =>
      if self.at("raise") || self.at("noraise") || !self.at("{") {
        if attrs.length() > 0 {
          raise self.fail("unsupported function signature")
        }
        self.skip_to_body_end()
        Some({ vis, name, tparams, params, ret, body: None, attrs, line, })
      } else if want_body {
        let body = self.parse_block()
        Some({ vis, name, tparams, params, ret, body: Some(body), attrs, line, })
      } else if params.iter().any(fn(p) { has_fn_type(p.1) }) || has_fn_type(ret) {
        // functions taking or returning functions are inlined into their
        // callers, so their bodies are needed (when we can parse them)
        let at = self.pos
        let body = Some(self.parse_block()) catch {
          _ => {
            self.pos = at
            self.skip_balanced("{", "}")
            None
          }
        }
        Some({ vis, name, tparams, params, ret, body, attrs, line, })
      } else {
        self.skip_balanced("{", "}")
        Some({ vis, name, tparams, params, ret, body: None, attrs, line, })
      }
  }
}

///|
fn Parser::skip_to_body_end(self : Parser) -> Unit {
  while self.peek().kind != EOF && !self.at("{") {
    if self.at("(") {
      self.skip_balanced("(", ")")
    } else {
      ignore(self.next())
    }
  }
  self.skip_balanced("{", "}")
}

///|
/// Scan a source file and return every top-level function whose signature we
/// understand. Functions carrying `#autodiff.*` attributes are parsed fully.
pub fn parse_file(src : String) -> Array[FnDecl] raise ParseError {
  parse_module(src).decls
}

///|
/// Type of a top-level constant from its annotation or literal value.
fn global_type(ann : Ty?, e : Expr) -> Ty? {
  match (ann, e) {
    (Some(t), _) => Some(t)
    (None, Num(_, true)) => Some(TDouble)
    (None, Num(_, false)) => Some(TInt)
    (None, BoolLit(_)) => Some(TBool)
    (None, ArrayLit([Num(_, f), ..])) =>
      Some(TArray(if f { TDouble } else { TInt }))
    _ => None
  }
}

///|
/// `let NAME (: T)? = e` / `const NAME (: T)? = e` at the top level.
fn Parser::parse_global(self : Parser) -> (String, Ty)? {
  let save = self.pos
  let r = try {
    ignore(self.next()) // let / const
    let name = self.ident()
    let ann = if self.at(":") {
      ignore(self.next())
      Some(self.parse_type())
    } else {
      None
    }
    self.expect("=")
    let e = self.parse_expr()
    global_type(ann, e).map(fn(t) { (name, t) })
  } catch {
    _ => None
  }
  if r is None {
    self.pos = save
    ignore(self.next())
  }
  r
}

///|
/// `struct Name { (mut)? field : T ... }`; `None` for anything else (generic
/// structs, tuple structs, unsupported field types).
fn Parser::parse_struct(self : Parser) -> StructDef? {
  let save = self.pos
  let r = try {
    self.expect("struct")
    let name = self.ident()
    self.expect("{")
    let fields = []
    self.skip_semis()
    while !self.at("}") {
      let is_mut = if self.at("mut") {
        ignore(self.next())
        true
      } else {
        false
      }
      let f = self.ident()
      self.expect(":")
      fields.push((f, self.parse_type(), is_mut))
      while self.at(";") || self.at(",") {
        ignore(self.next())
      }
    }
    self.expect("}")
    Some({ name, fields, })
  } catch {
    _ => None
  }
  if r is None {
    self.pos = save
    ignore(self.next())
  }
  r
}

///|
/// `enum Name { A; B(Double, Int); C(x~ : Double) }`; `None` for anything else
/// (generic enums, unsupported payload types).
fn Parser::parse_enum(self : Parser) -> EnumDef? {
  let save = self.pos
  let r = try {
    self.expect("enum")
    let name = self.ident()
    self.expect("{")
    let variants = []
    self.skip_semis()
    while !self.at("}") {
      let v = self.ident()
      let payload = []
      if self.at("(") {
        ignore(self.next())
        while !self.at(")") {
          let label = if self.peek().kind == Ident && self.peek_at(1).text == "~" {
            let l = self.ident()
            ignore(self.next())
            self.expect(":")
            Some(l)
          } else {
            None
          }
          payload.push((label, self.parse_type()))
          if self.at(",") {
            ignore(self.next())
          } else {
            break
          }
        }
        self.expect(")")
      }
      variants.push((v, payload))
      while self.at(";") || self.at(",") {
        ignore(self.next())
      }
    }
    self.expect("}")
    Some({ name, variants })
  } catch {
    _ => None
  }
  if r is None {
    self.pos = save
    ignore(self.next())
  }
  r
}

///|
/// Scan a source file: every top-level function whose signature we understand
/// (bodies only for functions carrying `#autodiff.*` attributes), top-level
/// constants and structs.
pub fn parse_module(src : String) -> Module raise ParseError {
  let p = { toks: tokenize(src), pos: 0, in_guard: false }
  let out = []
  let globals : Map[String, Ty] = Map([])
  let structs : Map[String, StructDef] = Map([])
  let enums : Map[String, EnumDef] = Map([])
  let mut attrs : Array[AdAttr] = []
  while p.peek().kind != EOF {
    let t = p.peek()
    if t.kind == Sym && t.text == "#" && t.nl_before {
      if p.parse_attr() is Some(a) {
        attrs.push(a)
      }
      continue
    }
    if t.kind == Ident && t.nl_before {
      let mut vis = ""
      if t.text == "pub" || t.text == "priv" {
        ignore(p.next())
        vis = t.text
        if p.at("(") {
          ignore(p.next())
          vis = vis + "(" + p.ident() + ")"
          p.expect(")")
        }
        vis = vis + " "
      }
      if p.at("fn") {
        if p.parse_fn(vis, attrs, attrs.length() > 0) is Some(f) {
          out.push(f)
        }
        attrs = []
        continue
      }
      if p.at("let") || p.at("const") {
        if p.parse_global() is Some((n, ty)) {
          globals.set(n, ty)
        }
        attrs = []
        continue
      }
      if p.at("struct") {
        if p.parse_struct() is Some(sd) {
          structs.set(sd.name, sd)
        }
        attrs = []
        continue
      }
      if p.at("enum") {
        if p.parse_enum() is Some(ed) {
          enums.set(ed.name, ed)
        }
        attrs = []
        continue
      }
      if vis != "" {
        attrs = []
        continue
      }
    }
    // anything else: skip a token (balanced for braces so that bodies of
    // impls, structs etc. are ignored). Attributes only bind to a following fn.
    if t.nl_before {
      attrs = []
    }
    if t.kind == Sym && t.text == "{" {
      p.skip_balanced("{", "}")
    } else {
      ignore(p.next())
    }
  }
  { decls: out, globals, structs, enums }
}

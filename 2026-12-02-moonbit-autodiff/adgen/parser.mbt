///|
priv struct Parser {
  toks : Array[Token]
  mut pos : Int32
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
    _ => raise ParseError("unsupported type `\{name}`")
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
    args.push(self.parse_expr())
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
        raise self.fail("field access `.\{m}` is not supported")
      }
    } else if t.text == "[" && t.kind == Sym && !t.nl_before {
      ignore(self.next())
      let idx = self.parse_expr()
      self.expect("]")
      e = Index(e, idx)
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
      Call(name, self.parse_args())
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
        _ => {
          ignore(self.next())
          if self.at("::") {
            ignore(self.next())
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
      if t.text == "(" {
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
        BlockE(self.parse_block())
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
      "break" | "continue" =>
        raise self.fail("`\{t.text}` is not supported by autodiff")
      _ => ()
    }
    // assignment forms: `x = e`, `x += e`, `a[i] = e`
    let t1 = self.peek_at(1)
    if t1.kind == Sym && is_assign_op(t1.text) {
      ignore(self.next())
      ignore(self.next())
      return Assign(t.text, t1.text, self.parse_expr())
    }
    if t1.kind == Sym && t1.text == "[" {
      let save = self.pos
      ignore(self.next())
      ignore(self.next())
      let idx = self.parse_expr()
      self.expect("]")
      let op = self.peek()
      if op.kind == Sym && is_assign_op(op.text) {
        ignore(self.next())
        return IndexAssign(t.text, idx, op.text, self.parse_expr())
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
  if self.at("in") {
    ignore(self.next())
    let lo = self.parse_binary(4)
    let inclusive = if self.at("..<") {
      false
    } else if self.at("..=") || self.at("..<=") {
      true
    } else {
      raise self.fail("only `a..<b` / `a..<=b` ranges are supported")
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
    return Some({ mode, out_name: "", acts: [], line, })
  }
  self.expect("(")
  let out_name = self.ident()
  let acts = []
  while self.at(",") {
    ignore(self.next())
    if self.at(")") {
      break
    }
    acts.push(self.ident())
  }
  self.expect(")")
  Some({ mode, out_name, acts, line, })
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
  if self.at("[") {
    // generic functions are not differentiable here
    if attrs.length() > 0 {
      raise self.fail("generic functions are not supported by autodiff")
    }
    self.skip_to_body_end()
    return None
  }
  let name = self.ident()
  if self.at("::") || !self.at("(") {
    if attrs.length() > 0 {
      raise self.fail("methods are not supported by autodiff")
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
        Some({ vis, name, params, ret, body: None, attrs, line, })
      } else if want_body {
        let body = self.parse_block()
        Some({ vis, name, params, ret, body: Some(body), attrs, line, })
      } else {
        self.skip_balanced("{", "}")
        Some({ vis, name, params, ret, body: None, attrs, line, })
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
  let p = { toks: tokenize(src), pos: 0, }
  let out = []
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
  out
}

///|
/// Incrementally builds the body of a new `LFn`.
priv struct Builder {
  types : Map[String, Ty]
  locals : Array[(String, Ty)]
  blocks : Array[Array[IStmt]]
  mut counter : Int32
}

///|
fn Builder::new(types : Map[String, Ty]) -> Builder {
  let t = Map([])
  for k, v in types {
    t.set(k, v)
  }
  { types: t, locals: [], blocks: [[]], counter: 0, }
}

///|
/// A fresh local `prefix<N>` that collides with no existing name.
fn Builder::fresh(self : Builder, prefix : String, ty : Ty) -> String {
  while true {
    self.counter += 1
    let n = "\{prefix}\{self.counter}"
    if !self.types.contains(n) {
      self.decl_local(n, ty)
      return n
    }
  }
  ""
}

///|
/// A fresh name derived from `base` (e.g. `x__d`), avoiding collisions.
fn Builder::derived(self : Builder, base : String, ty : Ty) -> String {
  let mut n = base
  let mut k = 1
  while self.types.contains(n) {
    n = "\{base}\{k}"
    k += 1
  }
  self.decl_local(n, ty)
  n
}

///|
fn Builder::decl_local(self : Builder, name : String, ty : Ty) -> Unit {
  self.types.set(name, ty)
  self.locals.push((name, ty))
}

///|
fn Builder::emit(self : Builder, s : IStmt) -> Unit {
  self.blocks[self.blocks.length() - 1].push(s)
}

///|
fn Builder::block(self : Builder, f : () -> Unit) -> Array[IStmt] {
  self.blocks.push([])
  f()
  self.blocks.pop().unwrap()
}

///|
fn Builder::block_r(
  self : Builder,
  f : () -> Unit raise ParseError,
) -> Array[IStmt] raise ParseError {
  self.blocks.push([])
  f()
  self.blocks.pop().unwrap()
}

///|
/// Bind `e` to a fresh temporary unless it is already atomic.
fn Builder::atom(self : Builder, prefix : String, e : IExpr) -> IExpr {
  match e {
    INum(_) | IBool(_) | IVar(_) => e
    _ => {
      let t = self.fresh(prefix, ity(self.types, e))
      self.emit(IAssign(t, e))
      IVar(t)
    }
  }
}

///|
fn Builder::body(self : Builder) -> Array[IStmt] {
  self.blocks[0]
}

// ---------------------------------------------------------------------------
// Printing

///|
fn default_value(t : Ty) -> String {
  match t {
    TDouble => "0.0"
    TInt => "0"
    TBool => "false"
    TArray(_) => "[]"
    TFixedArray(e) => "FixedArray::make(0, \{default_value(e)})"
    TUnit => "()"
    TTuple(ts) => "(" + ts.map(default_value).join(", ") + ")"
    TStruct(_) | TFunc(_, _) => "panic()"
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
fn tuple_of(xs : Array[String]) -> String {
  match xs.length() {
    0 => "()"
    1 => xs[0]
    _ => "(" + xs.join(", ") + ")"
  }
}

///|
fn ret_type(ts : Array[Ty]) -> Ty {
  match ts.length() {
    0 => TUnit
    1 => ts[0]
    _ => TTuple(ts)
  }
}

///|
priv struct Printer {
  lf : LFn
  inline : Set[String] // single top-level assignment: printed as `let`
  lines : Array[String]
  mut indent : Int32
  mut counter : Int32
}

///|
fn Printer::line(self : Printer, s : String) -> Unit {
  self.lines.push(" ".repeat(self.indent * 2) + s)
}

///|
fn Printer::stmts(self : Printer, ss : Array[IStmt]) -> Unit {
  for s in ss {
    self.stmt(s)
  }
}

///|
fn Printer::stmt(self : Printer, s : IStmt) -> Unit {
  match s {
    IAssign(v, e) if self.inline.contains(v) =>
      self.line("let \{v} = \{render(e)}")
    IAssign(v, IBin("+" | "-" as op, IVar(v2), e)) if v == v2 =>
      self.line("\{v} \{op}= \{render(e)}")
    IAssign(v, e) => self.line("\{v} = \{render(e)}")
    IStore(a, i, e) => self.line("\{a}[\{render(i)}] = \{render(e)}")
    IIf(c, t, e) => {
      self.line("if \{render(c)} {")
      self.indent += 1
      self.stmts(t)
      self.indent -= 1
      if e.length() > 0 {
        self.line("} else {")
        self.indent += 1
        self.stmts(e)
        self.indent -= 1
      }
      self.line("}")
    }
    IWhile(c, b) => {
      self.line("while \{render(c)} {")
      self.indent += 1
      self.stmts(b)
      self.indent -= 1
      self.line("}")
    }
    IAlloc(a, n, init) => {
      let ty = self.lf.types.get(a).unwrap()
      let kw = if self.inline.contains(a) { "let " } else { "" }
      self.line("\{kw}\{a} = \{alloc_expr(ty, render(n), render(init))}")
    }
    IPush(a, e) => self.line("\{a}.push(\{render(e)})")
    IFStore(v, f, e) => self.line("\{v}.\{f} = \{render(e)}")
    ICopy(dst, src) => {
      let kw = if self.inline.contains(dst) { "let " } else { "" }
      self.line("\{kw}\{dst} = \{src}.copy()")
    }
    ICallS(outs, f, args) => {
      let call = "\{f}(\{args.map(render).join(", ")})"
      match outs {
        [] => self.line(call)
        [Some(o)] if self.inline.contains(o) => self.line("let \{o} = \{call}")
        [Some(o)] => self.line("\{o} = \{call}")
        _ if outs.iter().all(fn(o) { o is None }) =>
          self.line("let _ = \{call}")
        _ if outs
          .iter()
          .all(fn(o) { o is None || self.inline.contains(o.unwrap()) }) => {
          let pats = outs.map(fn(o) { o.unwrap_or("_") })
          self.line("let (\{pats.join(", ")}) = \{call}")
        }
        _ => {
          // MoonBit has no tuple assignment to existing variables
          let pats = []
          let moves = []
          for o in outs {
            match o {
              None => pats.push("_")
              Some(v) => {
                self.counter += 1
                let t = "__o\{self.counter}"
                pats.push(t)
                let kw = if self.inline.contains(v) { "let " } else { "" }
                moves.push("\{kw}\{v} = \{t}")
              }
            }
          }
          self.line("let (\{pats.join(", ")}) = \{call}")
          for m in moves {
            self.line(m)
          }
        }
      }
    }
  }
}

///|
/// Remove assignments to locals whose value is never used (e.g. adjoints of
/// constants: `k__b += g` with nothing reading `k__b`). IR expressions are
/// pure, so dropping such an assignment is always safe.
fn dead_stores(lf : LFn) -> LFn {
  let keep = Set([])
  for p in lf.params {
    keep.insert(p.0)
  }
  for r in lf.rets {
    keep.insert(r)
  }
  let mut body = lf.body
  while true {
    let reads = Set([])
    fn count(ss : Array[IStmt]) -> Unit {
      for s in ss {
        match s {
          // `v = f(v, ..)` does not keep `v` alive by itself
          IAssign(v, e) => {
            let r = Set([])
            expr_reads(e, r)
            for x in r {
              if x != v {
                reads.insert(x)
              }
            }
          }
          IIf(c, t, e) => {
            expr_reads(c, reads)
            count(t)
            count(e)
          }
          IWhile(c, b) => {
            expr_reads(c, reads)
            count(b)
          }
          _ => stmt_reads(s, reads)
        }
      }
    }

    count(body)
    let dead = fn(v : String) { !keep.contains(v) && !reads.contains(v) }
    let mut removed = false
    fn sweep(ss : Array[IStmt]) -> Array[IStmt] {
      let out = []
      for s in ss {
        match s {
          IAssign(v, _) | IAlloc(v, _, _) | ICopy(v, _) if dead(v) =>
            removed = true
          ICallS(outs, f, args) if outs.iter().any(fn(o) { o is Some(v) && dead(v) }) => {
            removed = true
            out.push(
              ICallS(
                outs.map(fn(o) {
                  match o {
                    Some(v) if dead(v) => None
                    _ => o
                  }
                }),
                f,
                args,
              ),
            )
          }
          IIf(c, t, e) => {
            let t2 = sweep(t)
            let e2 = sweep(e)
            if t2.length() == 0 && e2.length() == 0 {
              removed = true
            } else {
              out.push(IIf(c, t2, e2))
            }
          }
          IWhile(c, b) => out.push(IWhile(c, sweep(b)))
          _ => out.push(s)
        }
      }
      out
    }

    body = sweep(body)
    if !removed {
      break
    }
  }
  { ..lf, body, }
}

///|
/// Print an `LFn` as a MoonBit function with all locals hoisted.
fn print_fn(lf : LFn) -> String {
  let lf = dead_stores(lf)
  let (counts, _) = assign_info(lf.body)
  // a local assigned exactly once, at the top level, and not read before that
  // is declared at its assignment
  let inline = Set([])
  let reads = Set([])
  for s in lf.body {
    stmt_reads(s, reads)
    let defs = match s {
      IAssign(v, _) | IAlloc(v, _, _) | ICopy(v, _) => [v]
      ICallS(outs, _, _) => outs.filter_map(fn(o) { o })
      _ => []
    }
    for v in defs {
      if counts.get(v) == Some(1) && !reads.contains(v) {
        inline.insert(v)
      }
    }
  }
  let p : Printer = { lf, inline, lines: [], indent: 1, counter: 0 }
  // locals that the body never mentions (e.g. adjoints of constants)
  let used = Set([])
  for s in lf.body {
    stmt_reads(s, used)
    stmt_writes(s, used)
  }
  for r in lf.rets {
    used.insert(r)
  }
  for l in lf.locals {
    if inline.contains(l.0) || !used.contains(l.0) {
      continue
    }
    // locals that are only ever pushed to (tapes) do not need `mut`
    let m = if counts.contains(l.0) { "mut " } else { "" }
    p.line("let \{m}\{l.0} : \{l.1.to_moonbit()} = \{default_value(l.1)}")
  }
  p.stmts(lf.body)
  if lf.rets.length() > 0 {
    p.line(tuple_of(lf.rets))
  }
  // parameters the body does not need (e.g. of a linear function in a
  // reverse helper) are marked as intentionally unused
  let params = lf.params
    .map(fn(x) {
      let n = if used.contains(x.0) { x.0 } else { "_" + x.0 }
      "\{n} : \{x.1.to_moonbit()}"
    })
    .join(", ")
  let head = "\{lf.vis}fn \{lf.name}(\{params}) -> \{ret_type(lf.ret_types()).to_moonbit()} {"
  let doc = if lf.doc == "" { "" } else { "/// \{lf.doc}\n" }
  "///|\n" + doc + head + "\n" + p.lines.join("\n") + "\n}"
}

///|
/// A fresh array of zeros shaped like array `a : t`.
fn Builder::zeros(self : Builder, a : IExpr, t : Ty) -> IExpr {
  let z = self.fresh("__z", t)
  if is_nested_array(t) {
    self.emit(IAssign(z, shape_op("zeros_like", a, t)))
  } else {
    self.emit(IAlloc(z, IIntr("length", [a]), INum("0.0")))
  }
  IVar(z)
}

// IR construction helpers -----------------------------------------------------

///|
fn num(s : String) -> IExpr {
  INum(s)
}

///|
fn add(a : IExpr, b : IExpr) -> IExpr {
  IBin("+", a, b)
}

///|
fn sub(a : IExpr, b : IExpr) -> IExpr {
  IBin("-", a, b)
}

///|
fn mul(a : IExpr, b : IExpr) -> IExpr {
  IBin("*", a, b)
}

///|
fn div(a : IExpr, b : IExpr) -> IExpr {
  IBin("/", a, b)
}

///|
fn neg(a : IExpr) -> IExpr {
  IUn("-", a)
}

///|
fn math(name : String, args : Array[IExpr]) -> IExpr {
  IIntr(name, args)
}

///|
/// d/dx f(x) for a unary intrinsic, given the argument `x` and result `r`.
/// `None` means the derivative is identically zero.
fn unary_partial(name : String, x : IExpr, r : IExpr) -> IExpr? {
  let one = num("1.0")
  let sq = mul(x, x)
  match name {
    "sin" => Some(math("cos", [x]))
    "cos" => Some(neg(math("sin", [x])))
    "tan" => Some(add(one, mul(r, r)))
    "asin" => Some(div(one, math("sqrt", [sub(one, sq)])))
    "acos" => Some(div(num("-1.0"), math("sqrt", [sub(one, sq)])))
    "atan" => Some(div(one, add(one, sq)))
    "sinh" => Some(math("cosh", [x]))
    "cosh" => Some(math("sinh", [x]))
    "tanh" => Some(sub(one, mul(r, r)))
    "asinh" => Some(div(one, math("sqrt", [add(sq, one)])))
    "acosh" => Some(div(one, math("sqrt", [sub(sq, one)])))
    "atanh" => Some(div(one, sub(one, sq)))
    "exp" => Some(r)
    "expm1" => Some(add(r, one))
    "ln" => Some(div(one, x))
    "ln_1p" => Some(div(one, add(one, x)))
    "log2" => Some(div(one, mul(x, num("0.6931471805599453"))))
    "log10" => Some(div(one, mul(x, num("2.302585092994046"))))
    "sqrt" => Some(div(num("0.5"), r))
    "cbrt" => Some(div(one, mul(mul(num("3.0"), r), r)))
    "abs" => Some(ICond(IBin(">=", x, num("0.0")), one, num("-1.0")))
    _ => None // floor, ceil, round, trunc, to_double
  }
}

///|
let needs_result : Array[String] = [
  "tan", "tanh", "exp", "expm1", "sqrt", "cbrt",
]

///|
/// Partials of binary intrinsics w.r.t. (a, b), given the result `r`.
fn binary_partials(
  name : String,
  a : IExpr,
  b : IExpr,
  r : IExpr,
) -> (IExpr, IExpr) {
  match name {
    "pow" =>
      (mul(b, math("pow", [a, sub(b, num("1.0"))])), mul(r, math("ln", [a])))
    "atan2" => {
      // atan2(y = a, x = b)
      let d = add(mul(a, a), mul(b, b))
      (div(b, d), div(neg(a), d))
    }
    _ => (div(a, r), div(b, r)) // hypot
  }
}

///|
fn binary_needs_result(name : String, b_active : Bool) -> Bool {
  name == "hypot" || (name == "pow" && b_active)
}

// Forward mode ---------------------------------------------------------------

///|
priv struct Fwd {
  ctx : Ctx
  b : Builder
  tan : Map[String, String]
}

///|
fn Fwd::ty(self : Fwd, e : IExpr) -> Ty {
  ity(self.b.types, e)
}

///|
fn Fwd::tan_of(self : Fwd, v : String) -> IExpr? {
  self.tan.get(v).map(fn(x) { IVar(x) })
}

///|
fn opt_add(a : IExpr?, b : IExpr?) -> IExpr? {
  match (a, b) {
    (None, x) | (x, None) => x
    (Some(x), Some(y)) => Some(add(x, y))
  }
}

///|
fn opt_sub(a : IExpr?, b : IExpr?) -> IExpr? {
  match (a, b) {
    (x, None) => x
    (None, Some(y)) => Some(neg(y))
    (Some(x), Some(y)) => Some(sub(x, y))
  }
}

///|
fn opt_mul(a : IExpr?, k : IExpr) -> IExpr? {
  a.map(fn(x) { mul(x, k) })
}

///|
/// Emit code computing `e` and its tangent; returns (value, tangent) atoms.
fn Fwd::expr(self : Fwd, e : IExpr) -> (IExpr, IExpr?) {
  if self.ty(e) != TDouble {
    return (e, None)
  }
  let b = self.b
  match e {
    INum(_) | IBool(_) => (e, None)
    IVar(v) => (e, self.tan_of(v))
    IIndex(a, i) => (e, self.tan_of(a).map(fn(ta) { IIndex(ta.to_name(), i) }))
    IUn(op, a) => {
      let (va, ta) = self.expr(a)
      (b.atom("__v", IUn(op, va)), ta.map(fn(t) { b.atom("__d", neg(t)) }))
    }
    IBin(op, x, y) => {
      let (vx, tx) = self.expr(x)
      let (vy, ty) = self.expr(y)
      let v = b.atom("__v", IBin(op, vx, vy))
      let t = match op {
        "+" => opt_add(tx, ty)
        "-" => opt_sub(tx, ty)
        "*" => opt_add(opt_mul(tx, vy), opt_mul(ty, vx))
        "/" => opt_sub(tx, opt_mul(ty, v)).map(fn(n) { div(n, vy) })
        _ => tx // `%`: derivative w.r.t. the dividend only
      }
      (v, t.map(fn(t) { b.atom("__d", t) }))
    }
    IIntr(name, [x]) => {
      let (vx, tx) = self.expr(x)
      let v = b.atom("__v", IIntr(name, [vx]))
      let t = match (tx, unary_partial(name, vx, v)) {
        (Some(t), Some(p)) => Some(b.atom("__d", mul(t, p)))
        _ => None
      }
      (v, t)
    }
    IIntr(name, [x, y]) => {
      let (vx, tx) = self.expr(x)
      let (vy, ty) = self.expr(y)
      let v = b.atom("__v", IIntr(name, [vx, vy]))
      let (px, py) = binary_partials(name, vx, vy, v)
      let t = opt_add(opt_mul(tx, px), opt_mul(ty, py))
      (v, t.map(fn(t) { b.atom("__d", t) }))
    }
    IIntr(_, _) | IPath(_, _, _) | IStruct(_, _) | IEnum(_, _, _) | IMakei(_, _, _) =>
      (e, None)
    ICond(c, x, y) => {
      let (vx, tx) = self.expr(x)
      let (vy, ty) = self.expr(y)
      let v = b.atom("__v", ICond(c, vx, vy))
      let t = if tx is None && ty is None {
        None
      } else {
        Some(
          b.atom(
            "__d",
            ICond(c, tx.unwrap_or(num("0.0")), ty.unwrap_or(num("0.0"))),
          ),
        )
      }
      (v, t)
    }
  }
}

///|
fn IExpr::to_name(self : IExpr) -> String {
  match self {
    IVar(v) => v
    _ => abort("not a variable")
  }
}

///|
fn Fwd::stmts(self : Fwd, ss : Array[IStmt]) -> Unit raise ParseError {
  for s in ss {
    self.stmt(s)
  }
}

///|
/// Tangent of an array-valued expression (a variable, a row `m[i]`): an
/// array aliasing the tangent of what `e` aliases, or fresh zeros.
fn Fwd::tan_ref(self : Fwd, e : IExpr, t : Ty) -> IExpr {
  match e {
    IVar(x) if self.tan_of(x) is Some(tx) => tx
    IIndex(m, i) if self.tan_of(m) is Some(tm) => IIndex(tm.to_name(), i)
    IIntr("deep_copy", [IVar(x), d]) if self.tan_of(x) is Some(tx) =>
      IIntr("deep_copy", [tx, d])
    _ => self.b.zeros(self.b.atom("__a", e), t)
  }
}

///|
fn Fwd::stmt(self : Fwd, s : IStmt) -> Unit raise ParseError {
  let b = self.b
  match s {
    IAssign(v, e) if self.b.types.get(v) is Some(t) && t.is_array() => {
      b.emit(IAssign(v, e))
      if self.tan_of(v) is Some(tv) {
        b.emit(IAssign(tv.to_name(), self.tan_ref(e, t)))
      }
    }
    IAssign(v, e) =>
      match self.tan_of(v) {
        Some(tv) => {
          let (val, t) = self.expr(e)
          b.emit(IAssign(tv.to_name(), t.unwrap_or(num("0.0"))))
          b.emit(IAssign(v, val))
        }
        None => b.emit(IAssign(v, e))
      }
    IStore(a, i, e) if elem_type(self.ty(IVar(a))).is_array() => {
      let k = b.atom("__k", i)
      b.emit(IStore(a, k, e))
      if self.tan_of(a) is Some(ta) {
        b.emit(IStore(ta.to_name(), k, self.tan_ref(e, elem_type(self.ty(IVar(a))))))
      }
    }
    IStore(a, i, e) => {
      let k = b.atom("__k", i)
      let (val, t) = self.expr(e)
      if self.tan_of(a) is Some(ta) {
        b.emit(IStore(ta.to_name(), k, t.unwrap_or(num("0.0"))))
      }
      b.emit(IStore(a, k, val))
    }
    IIf(c, t, e) => {
      let t2 = b.block_r(fn() raise ParseError { self.stmts(t) })
      let e2 = b.block_r(fn() raise ParseError { self.stmts(e) })
      b.emit(IIf(c, t2, e2))
    }
    IWhile(c, body) =>
      b.emit(IWhile(c, b.block_r(fn() raise ParseError { self.stmts(body) })))
    IAlloc(a, n, init) if self.ty(init).is_array() => {
      let k = b.atom("__k", n)
      b.emit(IAlloc(a, k, init))
      if self.tan_of(a) is Some(ta) {
        b.emit(IAlloc(ta.to_name(), k, self.tan_ref(init, self.ty(init))))
      }
    }
    IAlloc(a, n, init) => {
      let k = b.atom("__k", n)
      let (iv, ti) = self.expr(init)
      if self.tan_of(a) is Some(ta) {
        b.emit(IAlloc(ta.to_name(), k, ti.unwrap_or(num("0.0"))))
      }
      b.emit(IAlloc(a, k, iv))
    }
    IFStore(_, _, _) => abort("struct stores only appear in wrappers")
    IPush(a, e) => {
      let (val, t) = self.expr(e)
      b.emit(IPush(a, val))
      if self.tan_of(a) is Some(ta) {
        b.emit(IPush(ta.to_name(), t.unwrap_or(num("0.0"))))
      }
    }
    ICopy(dst, src) => {
      b.emit(ICopy(dst, src))
      if self.tan_of(dst) is Some(td) {
        match self.tan_of(src) {
          Some(ts) => b.emit(ICopy(td.to_name(), ts.to_name()))
          None => {
            let z = b.zeros(IVar(src), self.ty(IVar(src)))
            b.emit(IAssign(td.to_name(), z))
          }
        }
      }
    }
    ICallS(_, f, _) if self.ctx.nondiff.contains(f) => b.emit(s)
    ICallS(outs, f, args) => {
      let helper = self.ctx.fwd_helper(f)
      let callee = self.ctx.lfns.get(f).unwrap()
      let new_args = []
      for i, arg in args {
        let pty = callee.params[i].1
        if is_diff_array(pty) {
          new_args.push(arg)
          new_args.push(
            match self.tan_of(arg.to_name()) {
              Some(t) => t
              None => b.zeros(arg, pty)
            },
          )
        } else if pty == TDouble {
          let (va, ta) = self.expr(arg)
          new_args.push(va)
          new_args.push(ta.unwrap_or(num("0.0")))
        } else {
          new_args.push(arg)
        }
      }
      // the helper returns a tangent for each Double result
      let rtys = callee.ret_types()
      let touts = []
      for k, o in outs {
        if rtys[k] == TDouble {
          touts.push(
            match o {
              Some(v) => self.tan.get(v)
              None => None
            },
          )
        }
      }
      b.emit(ICallS([..outs, ..touts], helper, new_args))
    }
  }
}

///|
/// Forward-mode derivative of `src`. `acts` has one activity per parameter
/// (`Const` / `Dual`), `ret_act` applies to every result (`Const` / `Dual` /
/// `DualOnly`). Results are returned as (values..., tangents...).
fn forward(
  ctx : Ctx,
  src : LFn,
  name : String,
  vis : String,
  doc : String,
  acts : Array[String],
  ret_act : String,
) -> LFn raise ParseError {
  let b = Builder::new(src.types)
  for l in src.locals {
    b.locals.push(l)
  }
  let g : Fwd = { ctx, b, tan: Map([]), }
  let params = []
  for i, p in src.params {
    let (pn, pty) = p
    params.push(p)
    match acts[i] {
      "Const" => ()
      "Dual" =>
        if has_deriv(pty) {
          let t = b.derived(pn + "__d", pty)
          b.locals.pop() |> ignore // a parameter, not a local
          g.tan.set(pn, t)
          params.push((t, pty))
        } else {
          raise ParseError(
            "fn `\{src.name}`: `Dual` is not valid for parameter `\{pn} : \{pty.to_moonbit()}`",
          )
        }
      a =>
        raise ParseError(
          "fn `\{src.name}`: activity `\{a}` is not valid in forward mode (use Const or Dual)",
        )
    }
  }
  for l in src.locals {
    if has_deriv(l.1) {
      g.tan.set(l.0, b.derived(l.0 + "__d", l.1))
    }
  }
  g.stmts(src.body)
  let tans = src.rets
    .filter(fn(r) { src.types.get(r) == Some(TDouble) })
    .map(fn(r) { g.tan.get(r).unwrap() })
  let rets = match ret_act {
    "Const" => src.rets
    "Dual" => [..src.rets, ..tans]
    "DualOnly" => tans
    a =>
      raise ParseError(
        "fn `\{src.name}`: return activity `\{a}` is not valid in forward mode (use Const, Dual or DualOnly)",
      )
  }
  {
    name,
    vis,
    doc,
    params,
    rets,
    locals: b.locals,
    types: b.types,
    body: b.body(),
  }
}

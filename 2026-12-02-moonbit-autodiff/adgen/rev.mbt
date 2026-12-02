///|
priv struct Rev {
  ctx : Ctx
  src : LFn
  b : Builder
  adj : Map[String, String]
  saved : Set[String]
  counts : Map[String, Int32]
  stacks : Map[String, (String, String)] // "d"/"i"/"b" -> (tape, cursor)
  mut cache : Map[String, IExpr]
  /// "<top-level index>/<var>": first definitions whose previous value is
  /// never observed, so it need not be taped
  first_defs : Set[String]
}

///|
fn first_definitions(body : Array[IStmt]) -> Set[String] {
  let out = Set([])
  let touched = Set([])
  for idx, s in body {
    stmt_reads(s, touched)
    let defs = match s {
      IAssign(v, _) | IAlloc(v, _, _) | ICopy(v, _) => [v]
      ICallS(outs, _, _) => outs.filter_map(fn(o) { o })
      _ => []
    }
    for v in defs {
      if !touched.contains(v) {
        out.insert("\{idx}/\{v}")
      }
    }
    stmt_writes(s, touched)
  }
  out
}

///|
/// Whether the old value of `v`, overwritten by statement `idx` of `ss`, has
/// to be taped.
fn Rev::must_save(
  self : Rev,
  ss : Array[IStmt],
  idx : Int32,
  v : String,
) -> Bool {
  self.saved.contains(v) &&
  !(physical_equal(ss, self.src.body) && self.first_defs.contains("\{idx}/\{v}"))
}

///|
fn Rev::ty(self : Rev, e : IExpr) -> Ty {
  ity(self.b.types, e)
}

///|
fn Rev::tape(self : Rev, t : Ty) -> (String, String) {
  let (k, base) = match t {
    TDouble => ("d", "d")
    TBool => ("b", "b")
    TInt => ("i", "i")
    _ => (t.to_moonbit(), "a") // array references
  }
  match self.stacks.get(k) {
    Some(x) => x
    None => {
      let st = self.b.derived("__s" + base, TArray(t))
      let cur = self.b.derived("__p" + base, TInt)
      self.stacks.set(k, (st, cur))
      (st, cur)
    }
  }
}

///|
fn Rev::push(self : Rev, t : Ty, e : IExpr) -> Unit {
  self.b.emit(IPush(self.tape(t).0, e))
}

///|
/// Read the next value off the tape (walking backwards with a cursor; the
/// tape itself is never shrunk).
fn Rev::pop(self : Rev, t : Ty) -> IExpr {
  let (st, cur) = self.tape(t)
  self.b.emit(IAssign(cur, sub(IVar(cur), num("1"))))
  IIndex(st, IVar(cur))
}

///|
fn Rev::active(self : Rev, e : IExpr) -> Bool {
  match e {
    IVar(v) => self.ty(e) == TDouble && self.adj.contains(v)
    IIndex(a, _) => self.ty(e) == TDouble && self.adj.contains(a)
    IBin(_, a, b) => self.active(a) || self.active(b)
    IUn(_, a) => self.active(a)
    IIntr("to_double" | "length" | "to_int", _) => false
    IPath(_, _, _) | IStruct(_, _) | IEnum(_, _, _) | IMakei(_, _, _) => false
    IIntr(_, args) => args.iter().any(fn(a) { self.active(a) })
    ICond(_, a, b) => self.active(a) || self.active(b)
    INum(_) | IBool(_) => false
  }
}

///|
/// Primal value of `e` in the current (restored) state, as an atom.
fn Rev::val(self : Rev, e : IExpr) -> IExpr {
  match e {
    INum(_)
    | IBool(_)
    | IVar(_)
    | IIndex(_, _)
    | IPath(_, _, _)
    | IStruct(_, _)
    | IMakei(_, _, _)
    | IEnum(_, _, _) => e
    _ if self.ty(e) != TDouble => e
    _ => {
      let key = render(e)
      if self.cache.get(key) is Some(t) {
        return t
      }
      let rebuilt = match e {
        IBin(op, a, b) => IBin(op, self.val(a), self.val(b))
        IUn(op, a) => IUn(op, self.val(a))
        IIntr(name, args) => IIntr(name, args.map(fn(a) { self.val(a) }))
        ICond(c, a, b) => ICond(c, self.val(a), self.val(b))
        _ => e
      }
      let t = self.b.atom("__v", rebuilt)
      self.cache.set(key, t)
      t
    }
  }
}

///|
/// Adjoint of an array-valued expression (a variable, a row `m[i]`): an
/// array aliasing the adjoint of what `e` aliases, or fresh zeros.
fn Rev::adj_ref(self : Rev, e : IExpr, t : Ty) -> IExpr {
  match e {
    IVar(x) if self.adj.get(x) is Some(ax) => IVar(ax)
    IIndex(m, i) if self.adj.get(m) is Some(am) => IIndex(am, i)
    _ => self.b.zeros(self.b.atom("__a", e), t)
  }
}

///|
fn Rev::seed(self : Rev, e : IExpr) -> IExpr {
  self.b.atom("__g", e)
}

///|
/// Accumulate `g * de/dx` into the adjoint of every active leaf x of `e`.
fn Rev::bp(self : Rev, e : IExpr, g : IExpr) -> Unit {
  if !self.active(e) {
    return
  }
  let b = self.b
  match e {
    IVar(v) => {
      let a = self.adj.get(v).unwrap()
      b.emit(IAssign(a, add(IVar(a), g)))
    }
    IIndex(arr, i) => {
      let a = self.adj.get(arr).unwrap()
      b.emit(IStore(a, i, add(IIndex(a, i), g)))
    }
    IPath(_, _, _) | IStruct(_, _) | IEnum(_, _, _) | IMakei(_, _, _) => ()
    IUn(_, x) => self.bp(x, self.seed(neg(g)))
    IBin(op, x, y) =>
      match op {
        "+" => {
          self.bp(x, g)
          self.bp(y, g)
        }
        "-" => {
          self.bp(x, g)
          if self.active(y) {
            self.bp(y, self.seed(neg(g)))
          }
        }
        "*" => {
          if self.active(x) {
            self.bp(x, self.seed(mul(g, self.val(y))))
          }
          if self.active(y) {
            self.bp(y, self.seed(mul(g, self.val(x))))
          }
        }
        "/" => {
          if self.active(x) {
            self.bp(x, self.seed(div(g, self.val(y))))
          }
          if self.active(y) {
            let r = self.val(e)
            self.bp(y, self.seed(div(neg(mul(g, r)), self.val(y))))
          }
        }
        _ => self.bp(x, g) // `%`
      }
    IIntr(name, [x]) => {
      let vx = self.val(x)
      let r = if needs_result.contains(name) { self.val(e) } else { num("0.0") }
      if unary_partial(name, vx, r) is Some(p) {
        self.bp(x, self.seed(mul(g, p)))
      }
    }
    IIntr(name, [x, y]) => {
      let vx = self.val(x)
      let vy = self.val(y)
      let r = if binary_needs_result(name, self.active(y)) {
        self.val(e)
      } else {
        num("0.0")
      }
      let (px, py) = binary_partials(name, vx, vy, r)
      if self.active(x) {
        self.bp(x, self.seed(mul(g, px)))
      }
      if self.active(y) {
        self.bp(y, self.seed(mul(g, py)))
      }
    }
    IIntr(_, _) => ()
    ICond(c, x, y) => {
      // temporaries created inside a branch are only valid there
      let saved_cache = self.cache.copy()
      let t = b.block(fn() { self.bp(x, g) })
      self.cache = saved_cache.copy()
      let f = b.block(fn() { self.bp(y, g) })
      self.cache = saved_cache
      b.emit(IIf(c, t, f))
    }
    INum(_) | IBool(_) => ()
  }
}

///|
/// `v = v + c` / `v = v - c` on an Int with a literal `c` is undone by the
/// inverse update instead of being taped.
fn Rev::invertible(self : Rev, s : IStmt) -> IStmt? {
  match s {
    IAssign(v, IBin("+" | "-" as op, IVar(v2), INum(c))) if v == v2 &&
      self.src.types.get(v) == Some(TInt) =>
      Some(
        IAssign(v, IBin(if op == "+" { "-" } else { "+" }, IVar(v), INum(c))),
      )
    _ => None
  }
}

///|
/// Single-assignment variables in loops whose value can be recomputed in the
/// reverse sweep instead of being taped: maps the defining statement index to
/// (variable, index of the statement before whose reversal it is recomputed;
/// -1 when the value is never needed again).
fn Rev::recompute_plan(
  self : Rev,
  ss : Array[IStmt],
) -> Map[Int32, (String, Int32)] {
  let plan = Map([])
  let recomputed : Map[String, Int32] = Map([])
  for d, s in ss {
    guard s is IAssign(v, e) else { continue }
    if !self.saved.contains(v) ||
      self.counts.get(v) != Some(1) ||
      (self.src.types.get(v) is Some(t) && t.is_array() && !(e is (IIndex(_, _) | IVar(_)))) {
      continue
    }
    // last statement (after d) that reads v
    let mut last = -1
    for j in (d + 1)..<ss.length() {
      let r = Set([])
      stmt_reads(ss[j], r)
      if r.contains(v) {
        last = j
      }
    }
    let inputs = Set([])
    expr_reads(e, inputs)
    // an input that is itself recomputed only holds the right value from its
    // own recompute point (before its last use) down to its definition, so it
    // must be recomputed no later than v
    let mut ok = last < 0 ||
      inputs
      .iter()
      .all(fn(u) {
        match recomputed.get(u) {
          Some(ju) => ju >= last
          None => true
        }
      })
    for j in (d + 1)..<(last + 1) {
      if !ok {
        break
      }
      let w = Set([])
      stmt_writes(ss[j], w)
      if w.iter().any(fn(x) { inputs.contains(x) }) {
        ok = false
      }
    }
    if ok {
      plan.set(d, (v, last))
      recomputed.set(v, last)
    }
  }
  plan
}

///|
fn nested_reverse_error(f : String) -> ParseError {
  ParseError(
    "fn `\{f}`: reverse mode cannot differentiate code generated by reverse mode; use forward-over-reverse (`#autodiff.forward` on a wrapper calling the reverse derivative) instead",
  )
}

///|
fn Rev::fwd_sweep(self : Rev, ss : Array[IStmt]) -> Unit raise ParseError {
  let plan = self.recompute_plan(ss)
  let b = self.b
  for idx, s in ss {
    match s {
      // an array reference (`r = m[i]`): its adjoint aliases the same row
      IAssign(v, e) if self.src.types.get(v) is Some(t) && t.is_array() => {
        if !plan.contains(idx) {
          self.save_array(ss, idx, v)
        }
        b.emit(s)
        if self.adj.get(v) is Some(av) {
          b.emit(IAssign(av, self.adj_ref(e, t)))
        }
      }
      IAssign(v, _) => {
        if self.must_save(ss, idx, v) &&
          !plan.contains(idx) &&
          self.invertible(s) is None {
          self.push(self.src.types.get(v).unwrap(), IVar(v))
        }
        b.emit(s)
      }
      IStore(a, i, e) => {
        let k = b.atom("__k", i)
        let elem = elem_type(self.src.types.get(a).unwrap())
        self.push(elem, IIndex(a, k))
        if elem.is_array() {
          // storing a row: the adjoint row is stored alongside
          match self.adj.get(a) {
            Some(aa) => {
              self.push(elem, IIndex(aa, k))
              b.emit(IStore(a, k, e))
              b.emit(IStore(aa, k, self.adj_ref(e, elem)))
            }
            None => b.emit(IStore(a, k, e))
          }
        } else {
          b.emit(IStore(a, k, e))
        }
      }
      IIf(c, t, e) => {
        let t2 = b.block_r(fn() raise ParseError {
          self.fwd_sweep(t)
          self.push(TBool, IBool(true))
        })
        let e2 = b.block_r(fn() raise ParseError {
          self.fwd_sweep(e)
          self.push(TBool, IBool(false))
        })
        b.emit(IIf(c, t2, e2))
      }
      IWhile(c, body) => {
        let n = b.fresh("__n", TInt)
        b.emit(IAssign(n, num("0")))
        let body2 = b.block_r(fn() raise ParseError {
          self.fwd_sweep(body)
          b.emit(IAssign(n, add(IVar(n), num("1"))))
        })
        b.emit(IWhile(c, body2))
        self.push(TInt, IVar(n))
      }
      IAlloc(a, n, init) => {
        // re-allocation (e.g. inside a loop): keep the previous arrays
        self.save_array(ss, idx, a)
        let k = b.atom("__k", n)
        b.emit(IAlloc(a, k, init))
        if self.adj.get(a) is Some(aa) {
          let t = self.ty(init)
          let z = if t.is_array() { self.adj_ref(init, t) } else { num("0.0") }
          b.emit(IAlloc(aa, k, z))
        }
      }
      ICopy(dst, src) => {
        self.save_array(ss, idx, dst)
        b.emit(s)
        if self.adj.get(dst) is Some(aa) {
          let t = self.src.types.get(dst).unwrap()
          if is_nested_array(t) {
            // a shallow copy shares its rows, and so does the adjoint
            match self.adj.get(src) {
              Some(asrc) => b.emit(ICopy(aa, asrc))
              None => b.emit(IAssign(aa, b.zeros(IVar(src), t)))
            }
          } else {
            b.emit(IAlloc(aa, IIntr("length", [IVar(src)]), num("0.0")))
          }
        }
      }
      IFStore(_, _, _) => raise nested_reverse_error(self.src.name)
      ICallS(outs, f, _) if self.ctx.nondiff.contains(f) => {
        self.save_outs(ss, idx, outs)
        b.emit(s)
      }
      ICallS(outs, f, args) => {
        // arrays the callee writes: keep their contents before the call
        for v in self.written_args(f, args) {
          let t = self.src.types.get(v).unwrap()
          let snap = b.fresh("__snap", t)
          b.emit(IAssign(snap, shape_op("deep_copy", IVar(v), t)))
          self.push(t, IVar(snap))
        }
        for o in outs {
          if o is Some(v) && self.must_save(ss, idx, v) {
            self.push(self.src.types.get(v).unwrap(), IVar(v))
          }
        }
        b.emit(s)
      }
      IPush(_, _) => raise nested_reverse_error(self.src.name)
    }
  }
}

///|
/// Array arguments of a call to `f` that `f` writes.
fn Rev::written_args(self : Rev, f : String, args : Array[IExpr]) -> Array[String] {
  guard self.ctx.lfns.get(f) is Some(callee) else { return [] }
  let w = self.ctx.written(f)
  let out = []
  for i, a in args {
    if a is IVar(v) &&
      callee.params[i].1.is_array() &&
      w.contains(callee.params[i].0) &&
      !out.contains(v) {
      out.push(v)
    }
  }
  out
}

///|
fn Rev::save_outs(
  self : Rev,
  ss : Array[IStmt],
  idx : Int32,
  outs : Array[String?],
) -> Unit {
  for o in outs {
    if o is Some(v) && self.must_save(ss, idx, v) {
      self.push(self.src.types.get(v).unwrap(), IVar(v))
    }
  }
}

///|
/// Tape the references of an array (and its adjoint) about to be replaced.
fn Rev::save_array(
  self : Rev,
  ss : Array[IStmt],
  idx : Int32,
  a : String,
) -> Unit {
  if self.must_save(ss, idx, a) {
    let t = self.src.types.get(a).unwrap()
    self.push(t, IVar(a))
    if self.adj.get(a) is Some(aa) {
      self.push(t, IVar(aa))
    }
  }
}

///|
fn Rev::restore_array(
  self : Rev,
  ss : Array[IStmt],
  idx : Int32,
  a : String,
) -> Unit {
  if self.must_save(ss, idx, a) {
    let t = self.src.types.get(a).unwrap()
    if self.adj.get(a) is Some(aa) {
      self.b.emit(IAssign(aa, self.pop(t)))
    }
    self.b.emit(IAssign(a, self.pop(t)))
  }
}

///|
/// `for i in 0..<len(a) { body(i) }` in IR.
fn Rev::each_index(
  self : Rev,
  a : String,
  body : (IExpr) -> Array[IStmt],
) -> Unit {
  let i = self.b.fresh("__i", TInt)
  self.b.emit(IAssign(i, num("0")))
  let stmts = body(IVar(i))
  stmts.push(IAssign(i, add(IVar(i), num("1"))))
  self.b.emit(IWhile(IBin("<", IVar(i), IIntr("length", [IVar(a)])), stmts))
}

///|
fn Rev::rev_call(
  self : Rev,
  ss : Array[IStmt],
  idx : Int32,
  outs : Array[String?],
  f : String,
  args : Array[IExpr],
) -> Unit raise ParseError {
  let b = self.b
  // restore the outputs to their pre-call values
  for k = outs.length() - 1; k >= 0; k = k - 1 {
    if outs[k] is Some(v) && self.must_save(ss, idx, v) {
      b.emit(IAssign(v, self.pop(self.src.types.get(v).unwrap())))
    }
  }
  // arrays the callee wrote are put back as they were before the call (the
  // reverse helper re-runs the callee from there, and leaves them written)
  let written = self.written_args(f, args)
  let snaps = []
  for k = written.length() - 1; k >= 0; k = k - 1 {
    let v = written[k]
    let t = self.src.types.get(v).unwrap()
    let snap = b.fresh("__snap", t)
    b.emit(IAssign(snap, self.pop(t)))
    copy_into(b, v, snap)
    snaps.push((v, snap))
  }
  let callee = self.ctx.lfns.get(f).unwrap()
  let rtys = callee.ret_types()
  let seeds = []
  for k, o in outs {
    if rtys[k] != TDouble {
      continue // the helper takes a seed per Double result
    }
    match o {
      Some(v) if self.adj.contains(v) => {
        let a = self.adj.get(v).unwrap()
        let g = b.fresh("__g", TDouble)
        b.emit(IAssign(g, IVar(a)))
        b.emit(IAssign(a, num("0.0")))
        seeds.push(IVar(g))
      }
      _ => seeds.push(num("0.0"))
    }
  }
  let helper = self.ctx.rev_helper(f)
  let call_args = []
  let grads : Array[String?] = []
  let pending = []
  for i, arg in args {
    let pty = callee.params[i].1
    call_args.push(arg)
    if is_diff_array(pty) {
      let shadow = match self.adj.get(arg.to_name()) {
        Some(aa) => IVar(aa)
        None => b.zeros(arg, pty)
      }
      call_args.push(shadow)
    } else if pty == TDouble {
      if self.active(arg) {
        let gi = b.fresh("__g", TDouble)
        grads.push(Some(gi))
        pending.push((arg, gi))
      } else {
        grads.push(None)
      }
    }
  }
  for s in seeds {
    call_args.push(s)
  }
  b.emit(ICallS(grads, helper, call_args))
  for s in snaps {
    copy_into(b, s.0, s.1)
  }
  for p in pending {
    self.bp(p.0, IVar(p.1))
  }
}

///|
fn Rev::rev_sweep(self : Rev, ss : Array[IStmt]) -> Unit raise ParseError {
  let b = self.b
  let plan = self.recompute_plan(ss)
  // statement index -> definitions to recompute right before reversing it
  let recompute_before : Map[Int32, Array[Int32]] = Map([])
  for d, p in plan {
    if p.1 >= 0 {
      match recompute_before.get(p.1) {
        Some(xs) => xs.push(d)
        None => recompute_before.set(p.1, [d])
      }
    }
  }
  for idx = ss.length() - 1; idx >= 0; idx = idx - 1 {
    self.cache = Map([])
    if recompute_before.get(idx) is Some(defs) {
      defs.sort()
      for d in defs {
        b.emit(ss[d])
        // a recomputed array reference also re-points its adjoint
        if ss[d] is IAssign(v, e) &&
          self.src.types.get(v) is Some(t) &&
          t.is_array() &&
          self.adj.get(v) is Some(av) {
          b.emit(IAssign(av, self.adj_ref(e, t)))
        }
      }
    }
    let restore = !plan.contains(idx)
    match ss[idx] {
      IAssign(v, e) as s => {
        let t = self.src.types.get(v).unwrap()
        if t == TDouble {
          let a = self.adj.get(v).unwrap()
          let g = if self.active(e) {
            let g = b.fresh("__g", TDouble)
            b.emit(IAssign(g, IVar(a)))
            Some(IVar(g))
          } else {
            None
          }
          b.emit(IAssign(a, num("0.0")))
          if self.must_save(ss, idx, v) && restore {
            b.emit(IAssign(v, self.pop(t)))
          }
          if g is Some(g) {
            self.bp(e, g)
          }
        } else if self.invertible(s) is Some(undo) {
          b.emit(undo)
        } else if t.is_array() {
          if restore {
            self.restore_array(ss, idx, v)
          }
        } else if self.must_save(ss, idx, v) && restore {
          b.emit(IAssign(v, self.pop(t)))
        }
      }
      IStore(arr, i, e) => {
        let elem = elem_type(self.src.types.get(arr).unwrap())
        let k = b.atom("__k", i)
        let adj = if elem == TDouble { self.adj.get(arr) } else { None }
        let g = match adj {
          Some(aa) if self.active(e) => {
            let g = b.fresh("__g", TDouble)
            b.emit(IAssign(g, IIndex(aa, k)))
            Some(IVar(g))
          }
          _ => None
        }
        if adj is Some(aa) {
          b.emit(IStore(aa, k, num("0.0")))
        }
        if elem.is_array() && self.adj.get(arr) is Some(aa) {
          b.emit(IStore(aa, k, self.pop(elem)))
        }
        b.emit(IStore(arr, k, self.pop(elem)))
        if g is Some(g) {
          self.bp(e, g)
        }
      }
      IIf(_, t, e) => {
        let c = self.pop(TBool)
        let t2 = b.block_r(fn() raise ParseError { self.rev_sweep(t) })
        let e2 = b.block_r(fn() raise ParseError { self.rev_sweep(e) })
        b.emit(IIf(c, t2, e2))
      }
      IWhile(_, body) => {
        let n = b.fresh("__n", TInt)
        b.emit(IAssign(n, self.pop(TInt)))
        let j = b.fresh("__j", TInt)
        b.emit(IAssign(j, num("0")))
        let body2 = b.block_r(fn() raise ParseError {
          self.rev_sweep(body)
          b.emit(IAssign(j, add(IVar(j), num("1"))))
        })
        b.emit(IWhile(IBin("<", IVar(j), IVar(n)), body2))
      }
      IAlloc(a, _, init) => {
        // every element started as `init`
        if self.adj.get(a) is Some(aa) && self.active(init) {
          let g = b.fresh("__g", TDouble)
          b.emit(IAssign(g, num("0.0")))
          self.each_index(a, fn(i) { [IAssign(g, add(IVar(g), IIndex(aa, i)))] })
          self.bp(init, IVar(g))
        }
        self.restore_array(ss, idx, a)
      }
      ICopy(dst, src) => {
        match (self.adj.get(dst), self.adj.get(src)) {
          _ if is_nested_array(self.src.types.get(dst).unwrap()) => ()
          (Some(ad), Some(as_)) =>
            self.each_index(dst, fn(i) {
              [IStore(as_, i, add(IIndex(as_, i), IIndex(ad, i)))]
            })
          _ => ()
        }
        self.restore_array(ss, idx, dst)
      }
      ICallS(outs, f, _) if self.ctx.nondiff.contains(f) =>
        for k = outs.length() - 1; k >= 0; k = k - 1 {
          if outs[k] is Some(v) && self.must_save(ss, idx, v) {
            b.emit(IAssign(v, self.pop(self.src.types.get(v).unwrap())))
          }
        }
      ICallS(outs, f, args) => self.rev_call(ss, idx, outs, f, args)
      IPush(_, _) | IFStore(_, _, _) =>
        raise nested_reverse_error(self.src.name)
    }
  }
}

///|
/// Reverse-mode derivative of `src`.
/// Parameter activities: Double -> `Const` / `Active`, Double arrays ->
/// `Const` / `Duplicated`. `ret_act` applies to every result: `Const` /
/// `Active` / `ActiveOnly`. With an active result, one seed parameter per
/// result is appended; the function returns (values..., gradients...).
fn reverse(
  ctx : Ctx,
  src : LFn,
  name : String,
  vis : String,
  doc : String,
  acts : Array[String],
  ret_act : String,
  seed_base~ : String = "__seed",
) -> LFn raise ParseError {
  let b = Builder::new(src.types)
  for l in src.locals {
    b.locals.push(l)
  }
  let (saved, counts) = saved_vars(src)
  let g : Rev = {
    ctx,
    src,
    b,
    adj: Map([]),
    saved,
    counts,
    stacks: Map([]),
    cache: Map([]),
    first_defs: first_definitions(src.body),
  }
  let params = []
  let grads = []
  for i, p in src.params {
    let (pn, pty) = p
    params.push(p)
    match (acts[i], pty) {
      ("Const" | "Active", TDouble) => {
        let a = b.derived(pn + "__b", TDouble)
        g.adj.set(pn, a)
        if acts[i] == "Active" {
          grads.push(a)
        }
      }
      ("Const", _) => ()
      ("Duplicated", t) if is_diff_array(t) => {
        let a = b.derived(pn + "__b", t)
        b.locals.pop() |> ignore // a parameter, not a local
        g.adj.set(pn, a)
        params.push((a, t))
      }
      (a, t) =>
        raise ParseError(
          "fn `\{src.name}`: activity `\{a}` is not valid for parameter `\{pn} : \{t.to_moonbit()}` in reverse mode",
        )
    }
  }
  for l in src.locals {
    if has_deriv(l.1) {
      g.adj.set(l.0, b.derived(l.0 + "__b", l.1))
    }
  }
  // seed parameters are reserved before any temporary is created
  // one seed per Double result
  let drets = src.rets.filter(fn(r) { src.types.get(r) == Some(TDouble) })
  let seeds = []
  match ret_act {
    "Active" | "ActiveOnly" =>
      for i, _ in drets {
        let base = if drets.length() == 1 {
          seed_base
        } else {
          "\{seed_base}\{i + 1}"
        }
        let sd = b.derived(base, TDouble)
        b.locals.pop() |> ignore
        params.push((sd, TDouble))
        seeds.push(sd)
      }
    "Const" => ()
    a =>
      raise ParseError(
        "fn `\{src.name}`: return activity `\{a}` is not valid in reverse mode (use Const, Active or ActiveOnly)",
      )
  }
  // forward sweep
  g.fwd_sweep(src.body)
  // the reverse sweep may rewind the result variables (e.g. after an early
  // `return`), so keep the primal results
  let values = src.rets.map(fn(r) {
    if saved.contains(r) {
      let v = b.fresh("__val", src.types.get(r).unwrap())
      b.emit(IAssign(v, IVar(r)))
      v
    } else {
      r
    }
  })
  for i, r in drets {
    if i < seeds.length() {
      b.emit(IAssign(g.adj.get(r).unwrap(), IVar(seeds[i])))
    }
  }
  // the reverse sweep rewinds array writes; keep the primal results of written
  // array parameters so callers observe the same side effects as `src`
  let finals = []
  let written = ctx.written_lf(src)
  for p in src.params {
    if p.1.is_array() && written.contains(p.0) {
      let fin = b.fresh("__final", p.1)
      if is_nested_array(p.1) {
        b.emit(IAssign(fin, shape_op("deep_copy", IVar(p.0), p.1)))
      } else {
        b.emit(ICopy(fin, p.0))
      }
      finals.push((p.0, fin))
    }
  }
  // read cursors start at the end of each tape
  for _, sc in g.stacks {
    b.emit(IAssign(sc.1, IIntr("length", [IVar(sc.0)])))
  }
  g.rev_sweep(src.body)
  for pf in finals {
    copy_into(b, pf.0, pf.1)
  }
  let outs = if ret_act == "ActiveOnly" { [] } else { values }
  for x in grads {
    outs.push(x)
  }
  {
    name,
    vis,
    doc,
    params,
    rets: outs,
    locals: b.locals,
    types: b.types,
    body: b.body(),
  }
}

///|
/// Copy the contents of array `src` into array `dst` element by element
/// (row by row for nested arrays, keeping the rows of `dst`).
fn copy_into(b : Builder, dst : String, src : String) -> Unit {
  let t = b.types.get(dst).unwrap()
  let i = b.fresh("__i", TInt)
  b.emit(IAssign(i, num("0")))
  let body = b.block(fn() {
    if is_nested_array(t) {
      let rt = elem_type(t)
      let rd = b.fresh("__rd", rt)
      let rs = b.fresh("__rs", rt)
      b.emit(IAssign(rd, IIndex(dst, IVar(i))))
      b.emit(IAssign(rs, IIndex(src, IVar(i))))
      copy_into(b, rd, rs)
    } else {
      b.emit(IStore(dst, IVar(i), IIndex(src, IVar(i))))
    }
    b.emit(IAssign(i, add(IVar(i), num("1"))))
  })
  b.emit(IWhile(IBin("<", IVar(i), IIntr("length", [IVar(dst)])), body))
}

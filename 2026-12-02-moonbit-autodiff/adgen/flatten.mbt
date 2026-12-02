// Generated derivatives of functions with struct parameters or results are
// public wrappers taking and returning structs. To call one from code that
// is differentiated again (second derivatives), the wrapper is flattened
// back into the convention of lowered functions: every struct parameter and
// result passed field by field, and the writable fields of struct parameters
// it writes returned as extra results.

///|
/// Whether `n` is a struct (not an enum) all of whose nested fields are
/// scalars, arrays of scalars or such structs.
fn Ctx::plain_struct(self : Ctx, n : String) -> Bool {
  guard self.structs.get(n) is Some(sd) else { return false }
  sd.fields.iter().all(fn(f) { self.plain_type(f.1) })
}

///|
fn Ctx::plain_type(self : Ctx, t : Ty) -> Bool {
  match t {
    TStruct(n) => self.plain_struct(n)
    // an array of structs is passed as one array per (scalar) field
    TArray(TStruct(n)) | TFixedArray(TStruct(n)) =>
      self.plain_struct(n) &&
      struct_leaves(self.structs, n).iter().all(fn(l) { !l.1.is_array() })
    TArray(e) | TFixedArray(e) => self.plain_type(e)
    TTuple(ts) => ts.iter().all(fn(x) { self.plain_type(x) })
    TFunc(_, _) => false
    _ => true
  }
}

///|
/// The flattened form of wrapper `lf` (named `name`) and the indices of the
/// struct parameters it writes; `None` when it has an array of structs as a
/// result or local.
fn Ctx::flatten_wrapper(self : Ctx, lf : LFn, name : String) -> (LFn, Array[Int])? {
  for _, t in lf.types {
    if !self.plain_type(t) {
      return None
    }
  }
  let soa : Set[String] = Set([])
  for p in lf.params {
    if soa_elem(p.1) is Some(_) {
      soa.insert(p.0)
    }
  }
  for l in lf.locals {
    if soa_elem(l.1) is Some(_) {
      return None
    }
  }
  // struct parameters written through `p.x = ..`
  let written : Set[String] = Set([])
  fn scan(ss : Array[IStmt]) -> Unit {
    for s in ss {
      match s {
        IFStore(v, _, _) => written.insert(v)
        IIf(_, t, e) => {
          scan(t)
          scan(e)
        }
        IWhile(_, b) => scan(b)
        _ => ()
      }
    }
  }

  scan(lf.body)
  let types : Map[String, Ty] = Map([])
  for k, v in lf.types {
    if !(v is TStruct(_)) {
      types.set(k, v)
    }
  }
  // leaf variable of struct variable `v` at `path`
  let leaf_names : Map[String, String] = Map([])
  let fresh = fn(base : String, t : Ty) {
    let mut n = base
    let mut k = 1
    while types.contains(n) || lf.types.contains(n) {
      n = "\{base}\{k}"
      k += 1
    }
    types.set(n, t)
    n
  }
  let leaves_of = fn(v : String, n : String) {
    struct_leaves(self.structs, n).map(fn(l) {
      let key = v + "." + l.0
      match leaf_names.get(key) {
        Some(x) => (l, x)
        None => {
          let lt = if soa.contains(v) { TArray(l.1) } else { l.1 }
          let x = fresh(v + "_" + l.0.replace_all(old=".", new="_"), lt)
          leaf_names.set(key, x)
          (l, x)
        }
      }
    })
  }
  let params = []
  let prologue = []
  let writes = []
  for i, p in lf.params {
    match p.1 {
      TStruct(n) => {
        let is_written = written.contains(p.0)
        if is_written {
          writes.push(i)
        }
        for x in leaves_of(p.0, n) {
          let ((_, lt, _), v) = x
          if is_written && !lt.is_array() {
            // parameters are immutable: the written copy lives in a local
            let pn = fresh(v + "_in", lt)
            params.push((pn, lt))
            prologue.push(IAssign(v, IVar(pn)))
          } else {
            params.push((v, lt))
          }
        }
      }
      t =>
        match soa_elem(t) {
          // field arrays are written in place
          Some(n) =>
            for x in leaves_of(p.0, n) {
              params.push((x.1, types.get(x.1).unwrap()))
            }
          None => params.push((p.0, t))
        }
    }
  }
  let locals = []
  for l in lf.locals {
    match l.1 {
      TStruct(n) =>
        for x in leaves_of(l.0, n) {
          locals.push((x.1, x.0.1))
        }
      t => locals.push((l.0, t))
    }
  }
  // locals for the written copies of parameters
  for s in prologue {
    if s is IAssign(v, _) {
      locals.push((v, types.get(v).unwrap()))
    }
  }
  let mut failed = false
  let leaf = fn(v : String, path : String) -> String {
    match leaf_names.get(v + "." + path) {
      Some(x) => x
      None => {
        failed = true
        v
      }
    }
  }
  fn expr(e : IExpr) -> IExpr {
    match e {
      INum(_) | IBool(_) => e
      IVar(v) => {
        if lf.types.get(v) is Some(TStruct(_)) || soa.contains(v) {
          failed = true
        }
        e
      }
      IIntr("length", [IVar(v)]) if soa.contains(v) =>
        match self.structs.get(soa_elem(lf.types.get(v).unwrap()).unwrap()) {
          Some(sd) if sd.fields.length() > 0 =>
            IIntr("length", [IVar(leaf(v, struct_leaves(self.structs, sd.name)[0].0))])
          _ => {
            failed = true
            e
          }
        }
      // `Array::makei(ps.length(), fn(e) { ps[e].x })` is the field array
      IMakei(i, _, IPath(IIndex(v, IVar(j)), accs, _)) if soa.contains(v) &&
        i == j &&
        accs.iter().all(fn(a) { a is AField(_) }) =>
        IVar(leaf(v, accs.map(fn(a) {
            match a {
              AField(f) => f
              _ => ""
            }
          }).join(".")))
      IBin(op, a, b) => IBin(op, expr(a), expr(b))
      IUn(op, a) => IUn(op, expr(a))
      IIntr(f, args) => IIntr(f, args.map(expr))
      IIndex(a, i) => IIndex(a, expr(i))
      ICond(c, a, b) => ICond(expr(c), expr(a), expr(b))
      IPath(IVar(v), accs, _) => {
        let segs = []
        for a in accs {
          match a {
            AField(f) => segs.push(f)
            ATag(_, _) => segs.push("tag")
            APay(en, vn, _, i, _) => {
              let ed = self.enums.get(en).unwrap()
              match ed.variants.search_by(fn(x) { x.0 == vn }) {
                Some(k) => segs.push(payload_field(ed, k, i))
                None => failed = true
              }
            }
          }
        }
        IVar(leaf(v, segs.join(".")))
      }
      IMakei(i, n, x) => IMakei(i, expr(n), expr(x))
      IPath(_, _, _) | IStruct(_, _) | IEnum(_, _, _) => {
        failed = true
        e
      }
    }
  }

  // the scalars of a packed struct value, by path
  fn unpack(e : IExpr, prefix : String, out : Array[(String, IExpr)]) -> Unit {
    match e {
      IStruct(_, fs) =>
        for f in fs {
          unpack(f.1, join_path(prefix, f.0), out)
        }
      IEnum(en, tag, vs) => {
        let ed = self.enums.get(en).unwrap()
        out.push((join_path(prefix, "tag"), expr(tag)))
        for k, v in vs {
          for i, a in v.1 {
            unpack(a.1, join_path(prefix, payload_field(ed, k, i)), out)
          }
        }
      }
      _ => out.push((prefix, expr(e)))
    }
  }

  fn stmts(ss : Array[IStmt]) -> Array[IStmt] {
    let out = []
    for s in ss {
      match s {
        IAssign(v, e) if lf.types.get(v) is Some(TStruct(n)) =>
          match e {
            IStruct(_, _) | IEnum(_, _, _) => {
              let vals = []
              unpack(e, "", vals)
              let reads = Set([])
              for x in vals {
                expr_reads(x.1, reads)
              }
              if leaves_of(v, n).iter().any(fn(x) { reads.contains(x.1) }) {
                failed = true
              }
              for x in vals {
                out.push(IAssign(leaf(v, x.0), x.1))
              }
            }
            IVar(w) =>
              for x in leaves_of(v, n) {
                out.push(IAssign(x.1, IVar(leaf(w, x.0.0))))
              }
            _ => failed = true
          }
        IAssign(v, e) => out.push(IAssign(v, expr(e)))
        IFStore(v, path, e) => out.push(IAssign(leaf(v, path), expr(e)))
        IStore(a, i, e) => out.push(IStore(a, expr(i), expr(e)))
        IIf(c, t, e) => out.push(IIf(expr(c), stmts(t), stmts(e)))
        // copying field arrays back into an array of structs: they are
        // written in place already
        IWhile(_, b) if b
          .iter()
          .any(fn(x) {
            (x is IFStore(base, _, _) && base.contains("[")) ||
            (x is IStore(a, _, _) && soa.contains(a))
          }) => ()
        IWhile(c, b) => out.push(IWhile(expr(c), stmts(b)))
        IAlloc(a, n, x) => out.push(IAlloc(a, expr(n), expr(x)))
        ICallS(outs, f, args) => out.push(ICallS(outs, f, args.map(expr)))
        IPush(a, e) => out.push(IPush(a, expr(e)))
        ICopy(_, _) => out.push(s)
      }
    }
    out
  }

  let body = [..prologue, ..stmts(lf.body)]
  let rets = []
  for r in lf.rets {
    match lf.types.get(r) {
      Some(TStruct(n)) =>
        for x in leaves_of(r, n) {
          rets.push(x.1)
        }
      _ => rets.push(r)
    }
  }
  for i in writes {
    guard lf.params[i].1 is TStruct(n) else { continue }
    for x in leaves_of(lf.params[i].0, n) {
      if x.0.2 && !x.0.1.is_array() {
        rets.push(x.1)
      }
    }
  }
  if failed {
    return None
  }
  Some(({ name, vis: "", doc: "", params, rets, locals, types, body }, writes))
}

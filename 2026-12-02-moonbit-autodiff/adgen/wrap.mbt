// Public derivatives of functions with struct parameters or results.
//
// Lowering passes structs field by field, so forward / reverse only ever see
// scalars and arrays. The derivative of such a flattened function is wrapped
// here: struct parameters (and their tangents / shadows) are unpacked into the
// scalar parameters at entry, struct results are packed at exit, and written
// struct fields are stored back.

///|
fn join_path(prefix : String, f : String) -> String {
  if prefix == "" {
    f
  } else {
    prefix + "." + f
  }
}

///|
/// The scalar at field path `path` (`a.b`, `shape.Circle_0`) of a value of
/// type `ty`.
fn Ctx::path(self : Ctx, base : IExpr, ty : Ty, path : String) -> IExpr {
  let accs = []
  let mut t = ty
  for seg in path.split(".") {
    let seg = seg.to_owned()
    guard t is TStruct(n) else { break }
    match self.enums.get(n) {
      Some(ed) =>
        if seg == "tag" {
          accs.push(ATag(n, ed.variants.map(fn(v) { (v.0, v.1.map(fn(p) { p.0 })) })))
          t = TInt
        } else {
          for k, v in ed.variants {
            for i, p in v.1 {
              if payload_field(ed, k, i) == seg {
                accs.push(
                  APay(n, v.0, v.1.map(fn(p) { p.0 }), i, ed.variants.length() == 1),
                )
                t = p.1
              }
            }
          }
        }
      None => {
        accs.push(AField(seg))
        let sd = self.structs.get(n).unwrap()
        match sd.fields.search_by(fn(f) { f.0 == seg }) {
          Some(i) => t = sd.fields[i].1
          None => ()
        }
      }
    }
  }
  IPath(base, accs, t)
}

///|
/// `P::{ a: leaf("a"), q: Q::{ b: leaf("q.b") } }`; an enum is rebuilt from its
/// tag and the payload of every variant.
fn Ctx::pack(
  self : Ctx,
  n : String,
  prefix : String,
  leaf : (String) -> IExpr,
) -> IExpr {
  if self.enums.get(n) is Some(ed) {
    let vs = []
    for k, v in ed.variants {
      let args = []
      for i, p in v.1 {
        let fp = join_path(prefix, payload_field(ed, k, i))
        args.push(
          (
            p.0,
            match p.1 {
              TStruct(m) => self.pack(m, fp, leaf)
              _ => leaf(fp)
            },
          ),
        )
      }
      vs.push((v.0, args))
    }
    return IEnum(n, leaf(join_path(prefix, "tag")), vs)
  }
  let sd = self.structs.get(n).unwrap()
  IStruct(
    n,
    sd.fields.map(fn(f) {
      let p = join_path(prefix, f.0)
      match f.1 {
        TStruct(m) => (f.0, self.pack(m, p, leaf))
        _ => (f.0, leaf(p))
      }
    }),
  )
}

///|
/// Element struct of an array of structs.
fn soa_elem(t : Ty) -> String? {
  match t {
    TArray(TStruct(n)) | TFixedArray(TStruct(n)) => Some(n)
    _ => None
  }
}

///|
/// Field `path` of a struct parameter `base : ty`; for an array of structs, a
/// new array of that field of every element.
fn Ctx::leaf_of(self : Ctx, base : String, ty : Ty, path : String) -> IExpr {
  match soa_elem(ty) {
    Some(n) =>
      IMakei(
        "__e",
        IIntr("length", [IVar(base)]),
        self.path(IIndex(base, IVar("__e")), TStruct(n), path),
      )
    None => self.path(IVar(base), ty, path)
  }
}

///|
/// Copy field arrays back into the elements of an array of structs `base`:
/// `arr_of(path)` is the array holding the new values of a changed field.
/// Fields are stored one by one (`base[i].x = xs[i]`) unless an immutable
/// field changed: then each element is rebuilt.
fn Ctx::write_back(
  self : Ctx,
  b : Builder,
  base : String,
  n : String,
  arr_of : (String) -> String?,
  out : Array[IStmt],
) -> Unit {
  let info = struct_leaves(self.structs, n)
  if !info.iter().any(fn(l) { arr_of(l.0) is Some(_) }) {
    return
  }
  let i = b.fresh("__i", TInt)
  let rebuild = info
    .iter()
    .any(fn(l) { arr_of(l.0) is Some(_) && !l.2 && !l.1.is_array() })
  let body = []
  if rebuild {
    body.push(
      IStore(
        base,
        IVar(i),
        self.pack(n, "", fn(path) {
          match arr_of(path) {
            Some(a) => IIndex(a, IVar(i))
            None => self.path(IIndex(base, IVar(i)), TStruct(n), path)
          }
        }),
      ),
    )
  } else {
    for l in info {
      // an immutable array field shares its rows: nothing to store
      if arr_of(l.0) is Some(a) && (l.2 || !l.1.is_array()) {
        body.push(IFStore("\{base}[\{i}]", l.0, IIndex(a, IVar(i))))
      }
    }
  }
  if body.length() == 0 {
    return
  }
  body.push(IAssign(i, IBin("+", IVar(i), INum("1"))))
  out.push(IAssign(i, INum("0")))
  out.push(IWhile(IBin("<", IVar(i), IIntr("length", [IVar(base)])), body))
}

///|
/// A fresh array of zeros shaped like array variable `a : t` (a statement).
fn zeros_stmt(v : String, a : String, t : Ty) -> IStmt {
  if is_nested_array(t) {
    IAssign(v, shape_op("zeros_like", IVar(a), t))
  } else {
    IAlloc(v, IIntr("length", [IVar(a)]), INum("0.0"))
  }
}

///|
/// Which source result (component, field path) each scalar result belongs to;
/// `None` for the written-back fields.
fn ret_owner(iface : Iface, n : Int) -> Array[(Int, String)?] {
  let owner : Array[(Int, String)?] = Array::make(n, None)
  for c, r in iface.rets {
    for l in r.1 {
      owner[l.1] = Some((c, l.0))
    }
  }
  owner
}

///|
/// Index of the in-out entry of scalar result `k`, if any.
fn inout_of(iface : Iface, k : Int) -> (Int, String)? {
  for x in iface.inout {
    if x.2 == k {
      return Some((x.0, x.1))
    }
  }
  None
}

///|
fn has_double_leaf(ctx : Ctx, t : Ty) -> Bool {
  match t {
    TDouble => true
    TStruct(n) => struct_leaves(ctx.structs, n).iter().any(fn(l) { l.1 == TDouble })
    _ => false
  }
}

///|
fn wrap_forward(
  ctx : Ctx,
  iface : Iface,
  src : LFn,
  name : String,
  vis : String,
  doc : String,
  acts : Array[String],
  ret_act : String,
) -> LFn raise ParseError {
  let flat_acts = []
  for i, p in iface.params {
    let (_, pty, leaves) = p
    match pty {
      TStruct(_) | TArray(TStruct(_)) | TFixedArray(TStruct(_)) => {
        if !(acts[i] is ("Const" | "Dual")) {
          raise ParseError(
            "fn `\{src.name}`: activity `\{acts[i]}` is not valid in forward mode (use Const or Dual)",
          )
        }
        for l in leaves {
          flat_acts.push(
            if acts[i] == "Dual" && has_deriv(src.types.get(l.1).unwrap()) {
              "Dual"
            } else {
              "Const"
            },
          )
        }
      }
      _ => flat_acts.push(acts[i])
    }
  }
  if !(ret_act is ("Const" | "Dual" | "DualOnly")) {
    raise ParseError(
      "fn `\{src.name}`: return activity `\{ret_act}` is not valid in forward mode (use Const, Dual or DualOnly)",
    )
  }
  let has_d = src.rets.iter().any(fn(r) { src.types.get(r) == Some(TDouble) })
  let d = forward(ctx, src, name, vis, doc, flat_acts, if has_d {
    "Dual"
  } else {
    "Const"
  })
  // tangent parameter of each scalar parameter
  let tan_of : Map[String, String] = Map([])
  let mut j = 0
  for i, p in src.params {
    j += 1
    if flat_acts[i] == "Dual" {
      tan_of.set(p.0, d.params[j].0)
      j += 1
    }
  }
  let b = Builder::new(d.types)
  for l in d.locals {
    b.locals.push(l)
  }
  let params = []
  let body = []
  let tan_struct : Map[Int, String] = Map([])
  for i, p in iface.params {
    let (pn, pty, leaves) = p
    params.push((pn, pty))
    match pty {
      TStruct(_) | TArray(TStruct(_)) | TFixedArray(TStruct(_)) => {
        if acts[i] == "Dual" {
          let t = b.derived(pn + "__d", pty)
          b.locals.pop() |> ignore // a parameter, not a local
          params.push((t, pty))
          tan_struct.set(i, t)
        }
        for l in leaves {
          b.locals.push((l.1, d.types.get(l.1).unwrap()))
          body.push(IAssign(l.1, ctx.leaf_of(pn, pty, l.0)))
          if tan_of.get(l.1) is Some(tn) {
            b.locals.push((tn, d.types.get(tn).unwrap()))
            body.push(
              IAssign(tn, ctx.leaf_of(tan_struct.get(i).unwrap(), pty, l.0)),
            )
          }
        }
      }
      _ => if tan_of.get(pn) is Some(tn) { params.push((tn, pty)) }
    }
  }
  for s in d.body {
    body.push(s)
  }
  // written fields of arrays of structs are copied back into the elements
  let written = ctx.written_lf(src)
  for i, p in iface.params {
    if soa_elem(p.1) is Some(n) {
      let by_path : Map[String, String] = Map([])
      for l in p.2 {
        by_path.set(l.0, l.1)
      }
      let changed = fn(path : String) {
        by_path.get(path).filter(fn(v) { written.contains(v) })
      }
      ctx.write_back(b, p.0, n, changed, body)
      if tan_struct.get(i) is Some(ts) {
        ctx.write_back(
          b,
          ts,
          n,
          fn(path) { changed(path).bind(fn(v) { tan_of.get(v) }) },
          body,
        )
      }
    }
  }
  // results of `d`: values, then the tangents of the Double values
  let n = src.rets.length()
  let tan_ret : Map[Int, String] = Map([])
  if has_d {
    let mut t = n
    for k, r in src.rets {
      if src.types.get(r) == Some(TDouble) {
        tan_ret.set(k, d.rets[t])
        t += 1
      }
    }
  }
  for x in iface.inout {
    let (pi, path, k) = x
    body.push(IFStore(iface.params[pi].0, path, IVar(d.rets[k])))
    if tan_struct.get(pi) is Some(t) && tan_ret.get(k) is Some(tv) {
      body.push(IFStore(t, path, IVar(tv)))
    }
  }
  let vals = []
  let tans = []
  for r in iface.rets {
    let (ty, leaves) = r
    match ty {
      TStruct(sn) => {
        let idx : Map[String, Int] = Map([])
        for l in leaves {
          idx.set(l.0, l.1)
        }
        if ret_act != "DualOnly" {
          let v = b.fresh("__r", ty)
          body.push(
            IAssign(
              v,
              ctx.pack(sn, "", fn(p) { IVar(d.rets[idx.get(p).unwrap()]) }),
            ),
          )
          vals.push(v)
        }
        if ret_act != "Const" {
          let v = b.fresh("__r", ty)
          body.push(
            IAssign(
              v,
              ctx.pack(sn, "", fn(p) {
                let k = idx.get(p).unwrap()
                // non-Double fields of a tangent carry the primal value
                match tan_ret.get(k) {
                  Some(t) => IVar(t)
                  None => IVar(d.rets[k])
                }
              }),
            ),
          )
          tans.push(v)
        }
      }
      _ => {
        let k = leaves[0].1
        vals.push(d.rets[k])
        if tan_ret.get(k) is Some(t) {
          tans.push(t)
        }
      }
    }
  }
  let rets = match ret_act {
    "Const" => vals
    "Dual" => [..vals, ..tans]
    _ => tans
  }
  { name, vis, doc, params, rets, locals: b.locals, types: b.types, body }
}

///|
fn wrap_reverse(
  ctx : Ctx,
  iface : Iface,
  src : LFn,
  name : String,
  vis : String,
  doc : String,
  acts : Array[String],
  ret_act : String,
) -> LFn raise ParseError {
  if !(ret_act is ("Const" | "Active" | "ActiveOnly")) {
    raise ParseError(
      "fn `\{src.name}`: return activity `\{ret_act}` is not valid in reverse mode (use Const, Active or ActiveOnly)",
    )
  }
  let flat_acts = []
  // a Double leaf is `Active`, a Double-array leaf (an array field, or any
  // field of an array of structs) `Duplicated`
  let leaf_act = fn(l : (String, String)) {
    match src.types.get(l.1) {
      Some(TDouble) => "Active"
      Some(t) if is_diff_array(t) => "Duplicated"
      _ => "Const"
    }
  }
  for i, p in iface.params {
    let (pn, pty, leaves) = p
    let sn = match pty {
      TStruct(sn) => Some(sn)
      _ => soa_elem(pty)
    }
    match sn {
      Some(sn) =>
        match acts[i] {
          "Const" =>
            for _ in leaves {
              flat_acts.push("Const")
            }
          "Active" =>
            // the gradient is returned as a value of the same type
            for l in leaves {
              flat_acts.push(leaf_act(l))
            }
          "Duplicated" if ctx.enums.contains(sn) =>
            raise ParseError(
              "fn `\{src.name}`: enum parameter `\{pn} : \{sn}` cannot be `Duplicated` (enums are immutable); use `Active` to get its gradient as a `\{sn}`",
            )
          "Duplicated" => {
            for l in struct_leaves(ctx.structs, sn) {
              if l.1 == TDouble && !l.2 {
                raise ParseError(
                  "fn `\{src.name}`: `Duplicated` struct `\{sn}` needs all of its Double fields to be `mut` (gradients are accumulated into the shadow)",
                )
              }
            }
            for l in leaves {
              flat_acts.push(leaf_act(l))
            }
          }
          a =>
            raise ParseError(
              "fn `\{src.name}`: activity `\{a}` is not valid for parameter `\{pn} : \{pty.to_moonbit()}` in reverse mode",
            )
        }
      None => flat_acts.push(acts[i])
    }
  }
  let drets = []
  for k, r in src.rets {
    if src.types.get(r) == Some(TDouble) {
      drets.push(k)
    }
  }
  let d = reverse(
    ctx,
    src,
    name,
    vis,
    doc,
    flat_acts,
    if drets.length() > 0 {
      "Active"
    } else {
      "Const"
    },
    seed_base="__dy",
  )
  // shadow parameter of each scalar (array) parameter; seeds come last
  let shadow_of : Map[String, String] = Map([])
  let mut j = 0
  for i, p in src.params {
    j += 1
    if flat_acts[i] == "Duplicated" {
      shadow_of.set(p.0, d.params[j].0)
      j += 1
    }
  }
  let dseeds = d.params[j:].to_owned()
  let b = Builder::new(d.types)
  for l in d.locals {
    b.locals.push(l)
  }
  let params = []
  let body = []
  let shadow_struct : Map[Int, String] = Map([])
  for i, p in iface.params {
    let (pn, pty, leaves) = p
    params.push((pn, pty))
    match pty {
      TStruct(_) | TArray(TStruct(_)) | TFixedArray(TStruct(_)) => {
        if acts[i] == "Duplicated" {
          let t = b.derived(pn + "__b", pty)
          b.locals.pop() |> ignore // a parameter, not a local
          params.push((t, pty))
          shadow_struct.set(i, t)
        }
        for l in leaves {
          let lt = d.types.get(l.1).unwrap()
          b.locals.push((l.1, lt))
          body.push(IAssign(l.1, ctx.leaf_of(pn, pty, l.0)))
          // array leaves: the shadow is the shadow's field, or new zeros
          if shadow_of.get(l.1) is Some(sh) {
            b.locals.push((sh, lt))
            match shadow_struct.get(i) {
              Some(ss) => body.push(IAssign(sh, ctx.leaf_of(ss, pty, l.0)))
              None => body.push(zeros_stmt(sh, l.1, lt))
            }
          }
        }
      }
      _ => if shadow_of.get(pn) is Some(sh) { params.push((sh, pty)) }
    }
  }
  // public seeds: one per result with a Double inside
  let seed_for : Map[Int, String] = Map([])
  if ret_act != "Const" {
    let comps_d = []
    for c, r in iface.rets {
      if has_double_leaf(ctx, r.0) {
        comps_d.push(c)
      }
    }
    for k, c in comps_d {
      let base = if comps_d.length() == 1 { "__seed" } else { "__seed\{k + 1}" }
      let ty = iface.rets[c].0
      let sd = b.derived(base, ty)
      b.locals.pop() |> ignore
      params.push((sd, ty))
      seed_for.set(c, sd)
    }
  }
  let owner = ret_owner(iface, src.rets.length())
  for q, k in drets {
    let ds = dseeds[q].0
    b.locals.push((ds, TDouble))
    let v = match owner[k] {
      Some((c, path)) =>
        match (seed_for.get(c), iface.rets[c].0) {
          (Some(sd), TStruct(_) as ty) => ctx.path(IVar(sd), ty, path)
          (Some(sd), _) => IVar(sd)
          (None, _) => INum("0.0")
        }
      None =>
        // a written-back field is seeded from the shadow, like an array
        match inout_of(iface, k) {
          Some((pi, path)) =>
            match shadow_struct.get(pi) {
              Some(sh) => ctx.path(IVar(sh), iface.params[pi].1, path)
              None => INum("0.0")
            }
          None => INum("0.0")
        }
    }
    body.push(IAssign(ds, v))
  }
  for s in d.body {
    body.push(s)
  }
  let n = src.rets.length()
  let dvals = d.rets[0:n].to_owned()
  let dgrads = d.rets[n:].to_owned()
  let pub_grads = []
  let mut gk = 0
  let mut fi = 0
  let written = ctx.written_lf(src)
  for i, p in iface.params {
    let grad_of : Map[String, String] = Map([])
    if soa_elem(p.1) is Some(n) {
      // field arrays of an array of structs: written fields and the shadow
      // go back into the elements
      let by_path : Map[String, String] = Map([])
      for l in p.2 {
        by_path.set(l.0, l.1)
      }
      ctx.write_back(
        b,
        p.0,
        n,
        fn(path) { by_path.get(path).filter(fn(v) { written.contains(v) }) },
        body,
      )
      match shadow_struct.get(i) {
        Some(ss) =>
          ctx.write_back(
            b,
            ss,
            n,
            fn(path) { by_path.get(path).bind(fn(v) { shadow_of.get(v) }) },
            body,
          )
        None =>
          for l in p.2 {
            if shadow_of.get(l.1) is Some(sh) {
              grad_of.set(l.0, sh)
            }
          }
      }
    }
    for l in p.2 {
      if soa_elem(p.1) is Some(_) {
        ()
      } else if p.1 is TStruct(_) &&
        flat_acts[fi] == "Duplicated" &&
        shadow_struct.get(i) is None {
        // an array field of an `Active` struct: its gradient is the new array
        grad_of.set(l.0, shadow_of.get(l.1).unwrap())
      }
      if flat_acts[fi] == "Active" {
        let g = dgrads[gk]
        gk += 1
        match shadow_struct.get(i) {
          Some(sh) => {
            let written = iface.inout.iter().any(fn(x) { x.0 == i && x.1 == l.0 })
            body.push(
              IFStore(sh, l.0, if written {
                IVar(g)
              } else {
                add(ctx.path(IVar(sh), p.1, l.0), IVar(g))
              }),
            )
          }
          None => grad_of.set(l.0, g)
        }
      }
      fi += 1
    }
    match p.1 {
      TStruct(sn) if acts[i] == "Active" => {
        // non-Double fields of a gradient carry the primal value
        let primal : Map[String, String] = Map([])
        for l in p.2 {
          primal.set(l.0, l.1)
        }
        let v = b.fresh("__gr", p.1)
        body.push(
          IAssign(
            v,
            ctx.pack(sn, "", fn(path) {
              IVar(grad_of.get(path).unwrap_or(primal.get(path).unwrap()))
            }),
          ),
        )
        pub_grads.push(v)
      }
      TArray(TStruct(sn)) | TFixedArray(TStruct(sn)) if acts[i] == "Active" => {
        let primal : Map[String, String] = Map([])
        for l in p.2 {
          primal.set(l.0, l.1)
        }
        let v = b.fresh("__gr", TArray(TStruct(sn)))
        body.push(
          IAssign(
            v,
            IMakei(
              "__e",
              IIntr("length", [IVar(p.0)]),
              ctx.pack(sn, "", fn(path) {
                IIndex(
                  grad_of.get(path).unwrap_or(primal.get(path).unwrap()),
                  IVar("__e"),
                )
              }),
            ),
          ),
        )
        pub_grads.push(v)
      }
      _ =>
        for l in p.2 {
          if grad_of.get(l.0) is Some(g) {
            pub_grads.push(g)
          }
        }
    }
  }
  for x in iface.inout {
    body.push(IFStore(iface.params[x.0].0, x.1, IVar(dvals[x.2])))
  }
  let vals = []
  if ret_act != "ActiveOnly" {
    for r in iface.rets {
      let (ty, leaves) = r
      match ty {
        TStruct(sn) => {
          let idx : Map[String, Int] = Map([])
          for l in leaves {
            idx.set(l.0, l.1)
          }
          let v = b.fresh("__r", ty)
          body.push(
            IAssign(
              v,
              ctx.pack(sn, "", fn(p) { IVar(dvals[idx.get(p).unwrap()]) }),
            ),
          )
          vals.push(v)
        }
        _ => vals.push(dvals[leaves[0].1])
      }
    }
  }
  {
    name,
    vis,
    doc,
    params,
    rets: [..vals, ..pub_grads],
    locals: b.locals,
    types: b.types,
    body,
  }
}

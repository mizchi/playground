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
/// `P::{ a: leaf("a"), q: Q::{ b: leaf("q.b") } }`
fn Ctx::pack(
  self : Ctx,
  n : String,
  prefix : String,
  leaf : (String) -> IExpr,
) -> IExpr {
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
      TStruct(_) => {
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
      TStruct(_) => {
        if acts[i] == "Dual" {
          let t = b.derived(pn + "__d", pty)
          b.locals.pop() |> ignore // a parameter, not a local
          params.push((t, pty))
          tan_struct.set(i, t)
        }
        for l in leaves {
          b.locals.push((l.1, d.types.get(l.1).unwrap()))
          body.push(IAssign(l.1, IField(pn, l.0)))
          if tan_of.get(l.1) is Some(tn) {
            b.locals.push((tn, d.types.get(tn).unwrap()))
            body.push(IAssign(tn, IField(tan_struct.get(i).unwrap(), l.0)))
          }
        }
      }
      _ => if tan_of.get(pn) is Some(tn) { params.push((tn, pty)) }
    }
  }
  for s in d.body {
    body.push(s)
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
  for i, p in iface.params {
    let (pn, pty, leaves) = p
    match pty {
      TStruct(sn) =>
        match acts[i] {
          "Const" =>
            for _ in leaves {
              flat_acts.push("Const")
            }
          "Duplicated" => {
            for l in struct_leaves(ctx.structs, sn) {
              if l.1 == TDouble && !l.2 {
                raise ParseError(
                  "fn `\{src.name}`: `Duplicated` struct `\{sn}` needs all of its Double fields to be `mut` (gradients are accumulated into the shadow)",
                )
              }
            }
            for l in leaves {
              flat_acts.push(
                if src.types.get(l.1) == Some(TDouble) {
                  "Active"
                } else {
                  "Const"
                },
              )
            }
          }
          a =>
            raise ParseError(
              "fn `\{src.name}`: activity `\{a}` is not valid for parameter `\{pn} : \{sn}` in reverse mode",
            )
        }
      _ => flat_acts.push(acts[i])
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
      TStruct(_) => {
        if acts[i] == "Duplicated" {
          let t = b.derived(pn + "__b", pty)
          b.locals.pop() |> ignore // a parameter, not a local
          params.push((t, pty))
          shadow_struct.set(i, t)
        }
        for l in leaves {
          b.locals.push((l.1, d.types.get(l.1).unwrap()))
          body.push(IAssign(l.1, IField(pn, l.0)))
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
          (Some(sd), TStruct(_)) => IField(sd, path)
          (Some(sd), _) => IVar(sd)
          (None, _) => INum("0.0")
        }
      None =>
        // a written-back field is seeded from the shadow, like an array
        match inout_of(iface, k) {
          Some((pi, path)) =>
            match shadow_struct.get(pi) {
              Some(sh) => IField(sh, path)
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
  for i, p in iface.params {
    for l in p.2 {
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
                add(IField(sh, l.0), IVar(g))
              }),
            )
          }
          None => pub_grads.push(g)
        }
      }
      fi += 1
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

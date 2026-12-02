///|
/// Shared state of one generation run: every lowered function (sources,
/// generated derivatives and internal helpers) by name, so that derivatives of
/// derivatives can be generated.
priv struct Ctx {
  lfns : Map[String, LFn]
  generating : Set[String] // helpers whose generation has started
  helper_out : Array[LFn]
  written_cache : Map[String, Set[String]]
  nondiff : Set[String] // non-differentiable functions (no derivative flows)
  structs : Map[String, StructDef]
  enums : Map[String, EnumDef]
}

///|
/// Parameters (and arrays passed to callees) that `f` may write.
fn Ctx::written(self : Ctx, f : String) -> Set[String] {
  if self.written_cache.get(f) is Some(w) {
    return w
  }
  let w : Set[String] = Set([])
  self.written_cache.set(f, w) // recursion guard
  guard self.lfns.get(f) is Some(lf) else { return w }
  self.written_into(lf, w)
  w
}

///|
fn Ctx::written_lf(self : Ctx, lf : LFn) -> Set[String] {
  let w : Set[String] = Set([])
  self.written_into(lf, w)
  w
}

///|
fn Ctx::written_into(self : Ctx, lf : LFn, w : Set[String]) -> Unit {
  // `r = m[i]`, `r = m`, `m[i] = r`: writes through `r` write `m`
  let aliases : Array[(String, String)] = []
  fn go(ss : Array[IStmt]) -> Unit {
    for s in ss {
      match s {
        IAssign(r, IIndex(m, _) | IVar(m)) if lf.types.get(r) is Some(t) && t.is_array() => aliases.push((r, m))
        IStore(m, _, IVar(r)) | IAlloc(m, _, IVar(r)) if lf.types.get(r) is Some(t) && t.is_array() => {
          w.insert(m)
          aliases.push((r, m))
        }
        IStore(a, _, _)
        | IAlloc(a, _, _)
        | IPush(a, _)
        | ICopy(a, _)
        | IFStore(a, _, _) => w.insert(a)
        IAssign(_, _) => ()
        IIf(_, t, e) => {
          go(t)
          go(e)
        }
        IWhile(_, b) => go(b)
        ICallS(_, g, args) =>
          match self.lfns.get(g) {
            _ if self.nondiff.contains(g) => ()
            Some(callee) => {
              let cw = self.written(g)
              for i, a in args {
                if a is IVar(v) && cw.contains(callee.params[i].0) {
                  w.insert(v)
                }
              }
            }
            None =>
              for a in args {
                if a is IVar(v) {
                  w.insert(v)
                }
              }
          }
      }
    }
  }

  go(lf.body)
  let mut changed = true
  while changed {
    changed = false
    for e in aliases {
      if w.contains(e.0) && !w.contains(e.1) {
        w.insert(e.1)
        changed = true
      }
    }
  }
}

///|
fn Ctx::source(self : Ctx, f : String) -> LFn raise ParseError {
  match self.lfns.get(f) {
    Some(lf) => lf
    None => raise ParseError("fn `\{f}` is not available for differentiation")
  }
}

///|
/// Internal forward-mode helper of `f`: every Double / Double-array parameter
/// is `Dual`, returns (values..., tangents of the Double values...).
fn Ctx::fwd_helper(self : Ctx, f : String) -> String raise ParseError {
  let name = "__ad_fwd_" + helper_base(f)
  if !self.generating.contains(name) {
    self.generating.insert(name)
    let src = self.source(f)
    let acts = src.params.map(fn(p) {
      if has_deriv(p.1) {
        "Dual"
      } else {
        "Const"
      }
    })
    let lf = forward(self, src, name, "", "", acts, "Dual")
    self.lfns.set(name, lf)
    self.helper_out.push(lf)
  }
  name
}

///|
/// Name stem of the helpers of `f` (flattened copies keep the source name;
/// methods `T::m` become `T_m`).
fn helper_base(f : String) -> String {
  let f = if f.has_prefix(flat_prefix) {
    f.unsafe_substring(start=flat_prefix.length(), end=f.length())
  } else {
    f
  }
  let f = if f.has_prefix(mono_prefix) {
    f.unsafe_substring(start=mono_prefix.length(), end=f.length())
  } else {
    f
  }
  let f = if f.has_prefix(lift_prefix) {
    "lift_" + f.unsafe_substring(start=lift_prefix.length(), end=f.length())
  } else {
    f
  }
  mangle(f)
}

///|
/// A plain identifier for a (method) name: `T::m` -> `T_m`.
fn mangle(f : String) -> String {
  f.replace_all(old="::", new="_")
}

///|
let flat_prefix = "__ad_flat_"

///|
/// Activity of a parameter in reverse helpers.
fn Ctx::rev_act(_self : Ctx, t : Ty) -> String {
  match t {
    TDouble => "Active"
    _ if is_diff_array(t) => "Duplicated"
    _ => "Const"
  }
}

///|
/// Internal reverse-mode helper of `f`: Double parameters are `Active`, Double
/// arrays `Duplicated`, one seed per Double result; returns the Double
/// gradients.
fn Ctx::rev_helper(self : Ctx, f : String) -> String raise ParseError {
  let name = "__ad_rev_" + helper_base(f)
  if !self.generating.contains(name) {
    self.generating.insert(name)
    let src = self.source(f)
    let acts = src.params.map(fn(p) { self.rev_act(p.1) })
    let lf = reverse(self, src, name, "", "", acts, "ActiveOnly")
    self.lfns.set(name, lf)
    self.helper_out.push(lf)
  }
  name
}

///|
fn split_acts(
  d : FnDecl,
  a : AdAttr,
) -> (Array[String], String) raise ParseError {
  let n = d.params.length()
  let has_ret = d.ret != TUnit
  let expected = if has_ret { n + 1 } else { n }
  if a.acts.length() != expected {
    raise ParseError(
      "line \{a.line}: `\{d.name}` takes \{n} parameter(s)\{if has_ret { " and returns a value" } else { "" }}, so \{expected} activities are expected but \{a.acts.length()} were given",
    )
  }
  let acts = a.acts[0:n].to_owned()
  let ret = if has_ret { a.acts[n] } else { "Const" }
  (acts, ret)
}

///|
/// Whether `f` and everything it (transitively) calls has been lowered.
fn Ctx::closure_ready(self : Ctx, f : String, seen : Set[String]) -> Bool {
  if seen.contains(f) || self.nondiff.contains(f) {
    return true
  }
  seen.insert(f)
  guard self.lfns.get(f) is Some(lf) else { return false }
  let calls = []
  fn go(ss : Array[IStmt]) -> Unit {
    for s in ss {
      match s {
        ICallS(_, g, _) => calls.push(g)
        IIf(_, t, e) => {
          go(t)
          go(e)
        }
        IWhile(_, b) => go(b)
        _ => ()
      }
    }
  }

  go(lf.body)
  calls.iter().all(fn(g) { self.closure_ready(g, seen) })
}

///|
/// Every IR function called (directly or nested) from `ss`.
fn called(ss : Array[IStmt], out : Array[String]) -> Unit {
  for s in ss {
    match s {
      ICallS(_, f, _) => out.push(f)
      IIf(_, t, e) => {
        called(t, out)
        called(e, out)
      }
      IWhile(_, b) => called(b, out)
      _ => ()
    }
  }
}

///|
/// Enums are scalarized like structs: a synthetic struct with an Int `tag` and
/// one field per payload value of every variant (`V_0`, `V_1`, ..). Recursive
/// types cannot be scalarized and are left out (using one is an error).
fn add_enum_structs(m : Module) -> Unit {
  for en, ed in m.enums {
    let fields = [("tag", TInt, false)]
    for k, v in ed.variants {
      for i, p in v.1 {
        fields.push((payload_field(ed, k, i), p.1, false))
      }
    }
    m.structs.set(en, { name: en, fields })
  }
  let recursive = []
  for n, _ in m.structs {
    let seen : Set[String] = Set([])
    fn reaches(x : String) -> Bool {
      guard m.structs.get(x) is Some(sd) else { return false }
      for f in sd.fields {
        if f.1 is TStruct(y) {
          if y == n {
            return true
          }
          if !seen.contains(y) {
            seen.insert(y)
            if reaches(y) {
              return true
            }
          }
        }
      }
      false
    }

    if reaches(n) {
      recursive.push(n)
    }
  }
  for n in recursive {
    m.structs.remove(n)
  }
}

///|
/// Transform a MoonBit source file: every function annotated with
/// `#autodiff.forward(...)` / `#autodiff.reverse(...)` gets a derivative
/// function. Annotated functions may call the derivatives generated for other
/// functions, which is how higher-order derivatives are written.
/// Returns the content of the generated file.
pub fn generate(
  src : String,
  source_name~ : String = "",
) -> String raise ParseError {
  let m = parse_module(src)
  add_enum_structs(m)
  let mono : Mono = {
    generics: Map([]),
    instances: Map([]),
    queue: [],
    decls: m.decls,
    shown: Map([]),
    lifted: Map([]),
  }
  // generic functions are templates; one with `#autodiff.forward` /
  // `reverse` is differentiated at the instance its attribute names
  // (`"T=Vec2"`, by default every type parameter is `Double`)
  let decls = []
  for d in m.decls {
    if d.tparams.length() == 0 {
      decls.push(d)
      continue
    }
    mono.generics.set(d.name, d)
    let by_inst : Map[String, FnDecl] = Map([])
    for a in d.attrs {
      if a.mode == Differentiable {
        continue
      }
      let (inst, shown) = instance_named(d, attr_type_args(a))
      mono.shown.set(inst.name, shown)
      match by_inst.get(inst.name) {
        Some(prev) => prev.attrs.push(a)
        None => by_inst.set(inst.name, { ..inst, vis: d.vis, attrs: [a] })
      }
    }
    for _, inst in by_inst {
      mono.instances.set(inst.name, inst)
      decls.push(inst)
    }
  }
  let writes = struct_writes(decls)
  let sigs : Map[String, Sig] = Map([])
  let plain : Map[String, Sig] = Map([])
  let out_names : Set[String] = Set([])
  let flat_of : Map[String, String] = Map([])
  for d in decls {
    if d.attrs.length() > 0 {
      let flat = if uses_structs(d) || d.name.contains("::") {
        flat_prefix + mangle(d.name)
      } else {
        d.name
      }
      flat_of.set(d.name, flat)
      sigs.set(d.name, sig_of_decl(d, flat, writes.get(d.name).unwrap_or([])))
      for a in d.attrs {
        if a.mode != Differentiable {
          out_names.insert(a.out_name)
        }
      }
    }
  }
  for d in decls {
    if d.attrs.length() == 0 && !sigs.contains(d.name) {
      plain.set(d.name, sig_of_decl(d, d.name, []))
    }
  }
  let ctx : Ctx = {
    lfns: Map([]),
    generating: Set([]),
    helper_out: [],
    written_cache: Map([]),
    nondiff: Set([
      ..plain.keys(),
      ..mono.generics
        .values()
        .filter(fn(g) { !g.attrs.iter().any(fn(a) { a.mode == Differentiable }) })
        .map(fn(g) { g.name }),
    ]),
    structs: m.structs,
    enums: m.enums,
  }
  let outputs : Array[Array[LFn]] = decls.map(fn(_) { [] })
  let ifaces : Map[String, Iface] = Map([])
  let pending = []
  for i, d in decls {
    if d.attrs.length() > 0 {
      pending.push(i)
    }
  }
  // a function is lowered once the derivatives it calls exist, and
  // differentiated once everything it calls has been lowered
  let out_deps : Map[Int32, Array[String]] = Map([])
  for i in pending {
    let calls = Set([])
    if decls[i].body is Some(b) {
      collect_calls(b, calls)
    }
    let deps = []
    for c in calls {
      if c.has_prefix("::") {
        // a method call: any generated method of that name
        for o in out_names {
          if o.has_suffix(c) {
            deps.push(o)
          }
        }
      } else if out_names.contains(c) {
        deps.push(c)
      }
    }
    out_deps.set(i, deps)
  }
  let lowered : Set[Int32] = Set([])
  while pending.length() > 0 {
    let mut progress = false
    for i in pending {
      if !lowered.contains(i) &&
        out_deps
        .get(i)
        .unwrap()
        .iter()
        .all(fn(c) { sigs.contains(c) && ctx.lfns.contains(c) }) {
        let d = decls[i]
        let flat = flat_of.get(d.name).unwrap()
        let (lf, iface) = lower_fn(
          sigs,
          plain,
          m.globals,
          m.structs,
          m.enums,
          mono,
          d,
          flat,
          writes.get(d.name).unwrap_or([]),
        )
        ctx.lfns.set(flat, lf)
        ifaces.set(d.name, iface)
        lowered.insert(i)
        progress = true
      }
    }
    // instances of generic functions requested while lowering
    while mono.queue.length() > 0 {
      let inst = mono.queue.remove(0)
      let i = decls.length()
      decls.push(inst)
      outputs.push([])
      pending.push(i)
      writes.set(
        inst.name,
        struct_writes([..decls]).get(inst.name).unwrap_or([]),
      )
      flat_of.set(inst.name, sigs.get(inst.name).unwrap().flat)
      out_deps.set(i, [])
      progress = true
    }
    let done = []
    for k, i in pending {
      let d = decls[i]
      let flat = flat_of.get(d.name).unwrap()
      if !lowered.contains(i) || !ctx.closure_ready(flat, Set([])) {
        continue
      }
      done.push(k)
      progress = true
      let iface = ifaces.get(d.name).unwrap()
      let wrapped = iface.wrapped()
      // error messages name the source function
      let shown = mono.shown.get(d.name).unwrap_or(d.name)
      let lf = { ..ctx.lfns.get(flat).unwrap(), name: shown }
      for a in d.attrs {
        let mode = match a.mode {
          Forward => "forward"
          Reverse => "reverse"
          Differentiable => continue
        }
        let attr_text = "#autodiff.\{mode}(\{[a.out_name, ..a.acts].join(", ")})"
        let (acts, ret) = split_acts({ ..d, name: shown }, a)
        let doc = if a.mode == Forward {
          "Forward-mode derivative of `\{shown}` generated from `\{attr_text}`."
        } else {
          "Reverse-mode derivative of `\{shown}` generated from `\{attr_text}`."
        }
        let gen = match (a.mode, wrapped) {
          (Forward, false) => forward(ctx, lf, a.out_name, d.vis, doc, acts, ret)
          (Forward, true) =>
            wrap_forward(ctx, iface, lf, a.out_name, d.vis, doc, acts, ret)
          (_, false) => reverse(ctx, lf, a.out_name, d.vis, doc, acts, ret)
          (_, true) =>
            wrap_reverse(ctx, iface, lf, a.out_name, d.vis, doc, acts, ret)
        }
        ctx.lfns.set(a.out_name, gen)
        // a wrapper is called from differentiated code through its
        // flattened form
        let (flat_name, flat_writes) = if wrapped {
          let fname = flat_prefix + mangle(a.out_name)
          match ctx.flatten_wrapper(gen, fname) {
            Some((flf, w)) => {
              ctx.lfns.set(fname, flf)
              (fname, w)
            }
            None => ("", [])
          }
        } else {
          (a.out_name, [])
        }
        sigs.set(a.out_name, {
          params: gen.param_types(),
          rets: gen.ret_types(),
          flat: flat_name,
          writes: flat_writes,
        })
        outputs[i].push(gen)
      }
    }
    for k = done.length() - 1; k >= 0; k = k - 1 {
      pending.remove(done[k]) |> ignore
    }
    if !progress {
      // lowering errors are raised as soon as a function is lowered, so a
      // stuck worklist means the remaining functions depend on each other
      let names = pending.map(fn(i) { "`\{decls[i].name}`" }).join(", ")
      raise ParseError(
        "cyclic dependency between differentiated functions: \{names}",
      )
    }
  }
  let printed = []
  for o in outputs {
    for lf in o {
      printed.push(lf)
    }
  }
  for h in ctx.helper_out {
    printed.push(h)
  }
  // flattened copies of functions with structs, where generated code calls them
  let seen : Set[String] = Set([])
  let mut k = 0
  while k < printed.length() {
    let calls = []
    called(printed[k].body, calls)
    for f in calls {
      if (f.has_prefix(flat_prefix) ||
        f.has_prefix(mono_prefix) ||
        f.has_prefix(lift_prefix)) &&
        !seen.contains(f) {
        seen.insert(f)
        let base = helper_base(f)
        let doc = if f.has_prefix(flat_prefix) {
          "`\{base}` with struct parameters and results passed field by field (called by generated code)."
        } else if f.has_prefix(lift_prefix) {
          "A recursive local function lifted to the top level, its captured variables passed as parameters (called by generated code)."
        } else {
          "An instance of a generic function (called by generated code)."
        }
        printed.push({ ..ctx.lfns.get(f).unwrap(), vis: "", doc })
      }
    }
    k += 1
  }
  let parts = printed.map(print_fn)
  let header = "// Code generated by adgen\{if source_name == "" { "" } else { " from " + source_name }}. DO NOT EDIT.\n"
  header + "\n" + parts.join("\n\n") + "\n"
}

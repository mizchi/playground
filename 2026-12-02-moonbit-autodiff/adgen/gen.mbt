///|
/// Shared state of one generation run: every lowered function (sources,
/// generated derivatives and internal helpers) by name, so that derivatives of
/// derivatives can be generated.
priv struct Ctx {
  lfns : Map[String, LFn]
  generating : Set[String] // helpers whose generation has started
  helper_out : Array[String]
  written_cache : Map[String, Set[String]]
  nondiff : Set[String] // non-differentiable functions (no derivative flows)
  structs : Map[String, StructDef]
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
  fn go(ss : Array[IStmt]) -> Unit {
    for s in ss {
      match s {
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
  w
}

///|
/// Whether `f` may write to an array or struct parameter.
fn Ctx::writes_ref_params(self : Ctx, f : String) -> Bool {
  if self.nondiff.contains(f) {
    return false
  }
  let w = self.written(f)
  match self.lfns.get(f) {
    Some(lf) =>
      lf.params
      .iter()
      .any(fn(p) { (p.1.is_array() || p.1 is TStruct(_)) && w.contains(p.0) })
    None => true
  }
}

///|
/// Double fields of a struct, and whether all of them are mutable (needed to
/// accumulate gradients into a shadow).
fn Ctx::double_fields(self : Ctx, n : String) -> (Array[String], Bool) {
  match self.structs.get(n) {
    Some(sd) => {
      let fs = sd.fields.filter(fn(f) { f.1 == TDouble })
      (fs.map(fn(f) { f.0 }), fs.iter().all(fn(f) { f.2 }))
    }
    None => ([], false)
  }
}

///|
/// A copy of struct `v` whose Double fields are zero.
fn Ctx::zero_struct(self : Ctx, v : String, t : Ty) -> IExpr {
  match t {
    TStruct(n) => IStructZero(v, self.double_fields(n).0)
    _ => abort("not a struct")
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
/// Internal forward-mode helper of `f`: every Double / Double-array / struct
/// parameter is `Dual`, returns (values..., tangents...).
fn Ctx::fwd_helper(self : Ctx, f : String) -> String raise ParseError {
  let name = "__ad_fwd_" + f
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
    self.helper_out.push(print_fn(lf))
  }
  name
}

///|
/// Activity of a parameter in reverse helpers.
fn Ctx::rev_act(self : Ctx, t : Ty) -> String {
  match t {
    TDouble => "Active"
    TStruct(n) if self.double_fields(n).1 => "Duplicated"
    _ if is_double_array(t) => "Duplicated"
    _ => "Const"
  }
}

///|
/// Internal reverse-mode helper of `f`: Double parameters are `Active`, Double
/// arrays (and structs with mutable Double fields) `Duplicated`, one seed per
/// result; returns the Double gradients.
fn Ctx::rev_helper(self : Ctx, f : String) -> String raise ParseError {
  let name = "__ad_rev_" + f
  if !self.generating.contains(name) {
    self.generating.insert(name)
    let src = self.source(f)
    let acts = src.params.map(fn(p) { self.rev_act(p.1) })
    let lf = reverse(self, src, name, "", "", acts, "ActiveOnly")
    self.lfns.set(name, lf)
    self.helper_out.push(print_fn(lf))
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
  let decls = m.decls
  let sigs : Map[String, Sig] = Map([])
  let plain : Map[String, Sig] = Map([])
  let out_names : Set[String] = Set([])
  for d in decls {
    if d.attrs.length() > 0 {
      sigs.set(d.name, sig_of_decl(d))
      for a in d.attrs {
        if a.mode != Differentiable {
          out_names.insert(a.out_name)
        }
      }
    }
  }
  for d in decls {
    if d.attrs.length() == 0 && !sigs.contains(d.name) {
      plain.set(d.name, sig_of_decl(d))
    }
  }
  let ctx : Ctx = {
    lfns: Map([]),
    generating: Set([]),
    helper_out: [],
    written_cache: Map([]),
    nondiff: Set(plain.keys().collect()),
    structs: m.structs,
  }
  let outputs : Array[Array[String]] = decls.map(fn(_) { [] })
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
    out_deps.set(
      i,
      calls.iter().filter(fn(c) { out_names.contains(c) }).collect(),
    )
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
        ctx.lfns.set(d.name, lower_fn(sigs, plain, m.globals, m.structs, d))
        lowered.insert(i)
        progress = true
      }
    }
    let done = []
    for k, i in pending {
      let d = decls[i]
      if !lowered.contains(i) || !ctx.closure_ready(d.name, Set([])) {
        continue
      }
      done.push(k)
      progress = true
      let lf = ctx.lfns.get(d.name).unwrap()
      for a in d.attrs {
        let mode = match a.mode {
          Forward => "forward"
          Reverse => "reverse"
          Differentiable => continue
        }
        let attr_text = "#autodiff.\{mode}(\{[a.out_name, ..a.acts].join(", ")})"
        let (acts, ret) = split_acts(d, a)
        let gen = if a.mode == Forward {
          forward(
            ctx,
            lf,
            a.out_name,
            d.vis,
            "Forward-mode derivative of `\{d.name}` generated from `\{attr_text}`.",
            acts,
            ret,
          )
        } else {
          reverse(
            ctx,
            lf,
            a.out_name,
            d.vis,
            "Reverse-mode derivative of `\{d.name}` generated from `\{attr_text}`.",
            acts,
            ret,
          )
        }
        ctx.lfns.set(a.out_name, gen)
        sigs.set(a.out_name, {
          params: gen.param_types(),
          rets: gen.ret_types(),
        })
        outputs[i].push(print_fn(gen))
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
  let parts = []
  for o in outputs {
    for p in o {
      parts.push(p)
    }
  }
  for h in ctx.helper_out {
    parts.push(h)
  }
  let header = "// Code generated by adgen\{if source_name == "" { "" } else { " from " + source_name }}. DO NOT EDIT.\n"
  header + "\n" + parts.join("\n\n") + "\n"
}

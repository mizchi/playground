///|
/// Shared state of one generation run: every lowered function (sources,
/// generated derivatives and internal helpers) by name, so that derivatives of
/// derivatives can be generated.
priv struct Ctx {
  lfns : Map[String, LFn]
  in_progress : Set[String]
  helper_out : Array[String]
  written_cache : Map[String, Set[String]]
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
        IStore(a, _, _) | IAlloc(a, _, _) | IPush(a, _) | ICopy(a, _) =>
          w.insert(a)
        IAssign(_, _) => ()
        IIf(_, t, e) => {
          go(t)
          go(e)
        }
        IWhile(_, b) => go(b)
        ICallS(_, g, args) =>
          match self.lfns.get(g) {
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
fn Ctx::writes_array_params(self : Ctx, f : String) -> Bool {
  let w = self.written(f)
  match self.lfns.get(f) {
    Some(lf) =>
      lf.params.iter().any(fn(p) { p.1.is_array() && w.contains(p.0) })
    None => true
  }
}

///|
fn Ctx::source(self : Ctx, f : String) -> LFn raise ParseError {
  if self.in_progress.contains(f) {
    raise ParseError(
      "fn `\{f}`: recursive functions are not supported by autodiff",
    )
  }
  match self.lfns.get(f) {
    Some(lf) => lf
    None => raise ParseError("fn `\{f}` is not available for differentiation")
  }
}

///|
/// Internal forward-mode helper of `f`: every Double / Double-array
/// parameter is `Dual`, returns (values..., tangents...).
fn Ctx::fwd_helper(self : Ctx, f : String) -> String raise ParseError {
  let name = "__ad_fwd_" + f
  if !self.lfns.contains(name) {
    let src = self.source(f)
    let acts = src.params.map(fn(p) {
      if has_deriv(p.1) {
        "Dual"
      } else {
        "Const"
      }
    })
    self.in_progress.insert(f)
    let lf = forward(self, src, name, "", "", acts, "Dual")
    self.in_progress.remove(f)
    self.lfns.set(name, lf)
    self.helper_out.push(print_fn(lf))
  }
  name
}

///|
/// Internal reverse-mode helper of `f`: Double parameters are `Active`, Double
/// arrays `Duplicated`, one seed per result; returns the Double gradients.
fn Ctx::rev_helper(self : Ctx, f : String) -> String raise ParseError {
  let name = "__ad_rev_" + f
  if !self.lfns.contains(name) {
    let src = self.source(f)
    let acts = src.params.map(fn(p) {
      if p.1 == TDouble {
        "Active"
      } else if is_double_array(p.1) {
        "Duplicated"
      } else {
        "Const"
      }
    })
    self.in_progress.insert(f)
    let lf = reverse(self, src, name, "", "", acts, "ActiveOnly")
    self.in_progress.remove(f)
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
/// Transform a MoonBit source file: every function annotated with
/// `#autodiff.forward(...)` / `#autodiff.reverse(...)` gets a derivative
/// function. Annotated functions may call the derivatives generated for other
/// functions, which is how higher-order derivatives are written.
/// Returns the content of the generated file.
pub fn generate(
  src : String,
  source_name~ : String = "",
) -> String raise ParseError {
  let decls = parse_file(src)
  let sigs : Map[String, Sig] = Map([])
  let plain : Set[String] = Set([])
  let annotated : Set[String] = Set([])
  let out_names : Set[String] = Set([])
  for d in decls {
    if d.attrs.length() > 0 {
      sigs.set(d.name, sig_of_decl(d))
      annotated.insert(d.name)
      for a in d.attrs {
        if a.mode != Differentiable {
          out_names.insert(a.out_name)
        }
      }
    } else {
      plain.insert(d.name)
    }
  }
  let ctx : Ctx = {
    lfns: Map([]),
    in_progress: Set([]),
    helper_out: [],
    written_cache: Map([]),
  }
  let outputs : Array[Array[String]] = decls.map(fn(_) { [] })
  let pending = []
  for i, d in decls {
    if d.attrs.length() > 0 {
      pending.push(i)
    }
  }
  // a function can only be processed once everything it calls has been lowered
  // (including derivatives generated from other annotations)
  let deps : Map[Int32, Array[String]] = Map([])
  for i in pending {
    let d = decls[i]
    let calls = Set([])
    match d.body {
      Some(b) => collect_calls(b, calls)
      None => ()
    }
    deps.set(
      i,
      calls
      .iter()
      .filter(fn(c) {
        c != d.name && (annotated.contains(c) || out_names.contains(c))
      })
      .collect(),
    )
  }
  while pending.length() > 0 {
    let next = pending.search_by(fn(i) {
      deps.get(i).unwrap().iter().all(fn(c) { ctx.lfns.contains(c) })
    })
    let i = match next {
      Some(k) => pending.remove(k)
      None => {
        // lowering errors are raised as soon as a function is processed, so
        // a stuck worklist means the remaining functions depend on each other
        let names = pending.map(fn(i) { "`\{decls[i].name}`" }).join(", ")
        raise ParseError(
          "cyclic dependency between differentiated functions: \{names}",
        )
      }
    }
    let d = decls[i]
    let lf = lower_fn(sigs, plain, d)
    ctx.lfns.set(d.name, lf)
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
      sigs.set(a.out_name, { params: gen.param_types(), rets: gen.ret_types(), })
      outputs[i].push(print_fn(gen))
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

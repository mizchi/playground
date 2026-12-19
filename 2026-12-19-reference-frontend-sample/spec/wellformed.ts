// Which MIR is well formed. `check` is the one way to get a `WellFormed`, and
// the interpreter and the optimizer take nothing else. So they read MIR that
// has been checked once, and don't check it again.

import type { Body, Mir, Operand, Rvalue, Ty } from './mir.ts';

declare const checked: unique symbol;
export type WellFormed = Mir & { readonly [checked]: true };

export function check(mir: Mir): { ok: true; mir: WellFormed } | { ok: false; problems: string[] } {
  const found = problems(mir);
  return found.length ? { ok: false, problems: found } : { ok: true, mir: mir as WellFormed };
}

export function problems(mir: Mir): string[] {
  const found: string[] = [];
  const main = mir.fns['main'];
  if (!main) found.push('there is no main');
  else if (main.params.length !== 0 || main.result !== 'int') found.push('main has the wrong type');
  for (const [name, body] of Object.entries(mir.fns)) {
    for (const p of checkBody(mir, body)) found.push(`${name}: ${p}`);
  }
  return found;
}

function checkBody(mir: Mir, body: Body): string[] {
  const found: string[] = [];
  body.params.forEach((t, i) => {
    if (body.locals[i] !== t) found.push(`parameter _${i} isn't a local of type ${t}`);
  });

  const typeOf = (op: Operand, where: string): Ty | undefined => {
    if (op.kind === 'const') return typeof op.value === 'boolean' ? 'bool' : 'int';
    const t = body.locals[op.local];
    if (!t) found.push(`${where}: no local _${op.local}`);
    return t;
  };
  const want = (op: Operand, ty: Ty, where: string) => {
    const t = typeOf(op, where);
    if (t && t !== ty) found.push(`${where}: _${op.kind === 'local' ? op.local : op.value} isn't ${ty}`);
  };
  const rvalueType = (r: Rvalue, where: string): Ty | undefined => {
    switch (r.kind) {
      case 'use': return typeOf(r.op, where);
      case 'neg': want(r.op, 'int', where); return 'int';
      case 'not': want(r.op, 'bool', where); return 'bool';
      case 'binary':
        if (r.op === 'eq' || r.op === 'ne') {
          const a = typeOf(r.left, where);
          const b = typeOf(r.right, where);
          if (a && b && a !== b) found.push(`${where}: ${r.op} compares ${a} with ${b}`);
          return 'bool';
        }
        want(r.left, 'int', where);
        want(r.right, 'int', where);
        return r.op === 'lt' || r.op === 'le' ? 'bool' : 'int';
      case 'call': {
        const callee = mir.fns[r.fn];
        if (!callee) { found.push(`${where}: no function ${r.fn}`); return undefined; }
        if (callee.params.length !== r.args.length) found.push(`${where}: ${r.fn} takes ${callee.params.length} arguments`);
        r.args.forEach((a, i) => { if (callee.params[i]) want(a, callee.params[i], where); });
        return callee.result;
      }
    }
  };
  const target = (n: number, where: string) => {
    if (!Number.isInteger(n) || n < 0 || n >= body.blocks.length) found.push(`${where}: no block bb${n}`);
  };

  if (body.blocks.length === 0) found.push('there are no blocks');
  body.blocks.forEach((b, i) => {
    b.statements.forEach((s, j) => {
      const where = `bb${i}[${j}]`;
      if (s.kind === 'print') { typeOf(s.op, where); return; }
      const dst = body.locals[s.dst];
      if (!dst) { found.push(`${where}: no local _${s.dst}`); return; }
      const t = rvalueType(s.value, where);
      if (t && t !== dst) found.push(`${where}: puts ${t} in _${s.dst}: ${dst}`);
    });
    const where = `bb${i}.terminator`;
    const t = b.terminator;
    switch (t.kind) {
      case 'goto': target(t.target, where); break;
      case 'branch': want(t.cond, 'bool', where); target(t.then, where); target(t.else, where); break;
      case 'return': want(t.op, body.result, where); break;
      case 'unreachable': break;
    }
  });
  return found;
}

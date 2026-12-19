// The search for a slot assignment: linear scan over the blocks in their order.
// It is an untrusted search. spec/check_slots.ts checks what it finds, and the
// optimizer drops an assignment that the check refuses. So nothing here has to
// be right, only quick and usually good.

import type { Body, Operand, Rvalue } from '../spec/mir.ts';
import { successors } from '../spec/check_slots.ts';

const localsOf = (op: Operand) => (op.kind === 'local' ? [op.local] : []);
function localsOfRvalue(r: Rvalue): number[] {
  switch (r.kind) {
    case 'use': case 'neg': case 'not': return localsOf(r.op);
    case 'binary': return [...localsOf(r.left), ...localsOf(r.right)];
    case 'call': return r.args.flatMap(localsOf);
  }
}

export function allocate(body: Body): number[] {
  // Each statement and terminator has a position, in the blocks' order.
  const first = body.locals.map(() => Infinity);
  const last = body.locals.map(() => -Infinity);
  const start: number[] = [];
  const end: number[] = [];
  let position = 0;
  const touch = (l: number) => {
    first[l] = Math.min(first[l], position);
    last[l] = Math.max(last[l], position);
  };
  body.blocks.forEach((b, i) => {
    start[i] = position;
    for (const s of b.statements) {
      if (s.kind === 'assign') { localsOfRvalue(s.value).forEach(touch); touch(s.dst); }
      else localsOf(s.op).forEach(touch);
      position++;
    }
    const t = b.terminator;
    if (t.kind === 'branch') localsOf(t.cond).forEach(touch);
    if (t.kind === 'return') localsOf(t.op).forEach(touch);
    end[i] = position++;
  });

  // A jump backward makes a range run again, so a local that lives in it lives through all of it.
  for (let changed = true; changed;) {
    changed = false;
    body.blocks.forEach((b, i) => {
      for (const s of successors(b.terminator)) {
        if (s > i) continue;
        const [from, to] = [start[s], end[i]];
        body.locals.forEach((_, l) => {
          if (first[l] <= to && last[l] >= from && (first[l] > from || last[l] < to)) {
            first[l] = Math.min(first[l], from);
            last[l] = Math.max(last[l], to);
            changed = true;
          }
        });
      }
    });
  }

  // Parameters keep their slots. The others take the first free slot of their type.
  const slot = body.locals.map((_, l) => (l < body.params.length ? l : -1));
  const freeAt: { type: string; until: number }[] = body.params.map(() => ({ type: '', until: Infinity }));
  const order = body.locals.map((_, l) => l).filter((l) => l >= body.params.length).sort((a, b) => first[a] - first[b]);
  for (const l of order) {
    if (first[l] === Infinity) { slot[l] = freeAt.length; freeAt.push({ type: body.locals[l], until: -1 }); continue; }
    let s = freeAt.findIndex((f, i) => i >= body.params.length && f.type === body.locals[l] && f.until < first[l]);
    if (s < 0) { s = freeAt.length; freeAt.push({ type: body.locals[l], until: 0 }); }
    freeAt[s].until = last[l];
    slot[l] = s;
  }
  return slot;
}

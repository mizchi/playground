// The check of a slot assignment. compiler/allocate.ts searches for one, and is
// trusted with nothing: what it finds is used only if this check accepts it.
// So a bug in the search costs only speed, and this file is what must be right.
//
// An assignment maps each local to a slot. It is accepted if:
//   1. each parameter keeps its own slot, and the slots' types agree;
//   2. no local but a parameter is live where the function starts, so each is
//      written before any read, on every path;
//   3. where a statement writes a local, no other local that is live just after
//      it shares that local's slot.

import type { Body, Operand, Rvalue, Terminator } from './mir.ts';

const reads = (op: Operand): number[] => (op.kind === 'local' ? [op.local] : []);

function readsOf(r: Rvalue): number[] {
  switch (r.kind) {
    case 'use':
    case 'neg':
    case 'not':
      return reads(r.op);
    case 'binary': return [...reads(r.left), ...reads(r.right)];
    case 'call': return r.args.flatMap(reads);
  }
}

function readsOfTerminator(t: Terminator): number[] {
  if (t.kind === 'branch') return reads(t.cond);
  if (t.kind === 'return') return reads(t.op);
  return [];
}

export function successors(t: Terminator): number[] {
  if (t.kind === 'goto') return [t.target];
  if (t.kind === 'branch') return [t.then, t.else];
  return [];
}

// Which locals each block needs from its predecessors: the least fixed point.
export function liveIn(body: Body): Set<number>[] {
  const live = body.blocks.map(() => new Set<number>());
  for (let changed = true; changed;) {
    changed = false;
    for (let b = body.blocks.length - 1; b >= 0; b--) {
      const block = body.blocks[b];
      const now = new Set<number>(successors(block.terminator).flatMap((s) => [...live[s]]));
      readsOfTerminator(block.terminator).forEach((l) => now.add(l));
      for (let i = block.statements.length - 1; i >= 0; i--) {
        const s = block.statements[i];
        if (s.kind === 'assign') {
          now.delete(s.dst);
          readsOf(s.value).forEach((l) => now.add(l));
        } else {
          reads(s.op).forEach((l) => now.add(l));
        }
      }
      if (now.size !== live[b].size || [...now].some((l) => !live[b].has(l))) {
        live[b] = now;
        changed = true;
      }
    }
  }
  return live;
}

export function checkSlots(body: Body, slot: number[]): string[] {
  const found: string[] = [];
  if (slot.length !== body.locals.length) return ['the assignment has the wrong length'];
  const typeOf = new Map<number, string>();
  body.locals.forEach((t, l) => {
    const s = slot[l];
    if (!Number.isInteger(s) || s < 0) found.push(`_${l} has no slot`);
    if (l < body.params.length && s !== l) found.push(`parameter _${l} moved to slot ${s}`);
    if (l >= body.params.length && s < body.params.length) found.push(`_${l} shares a parameter's slot`);
    if (typeOf.has(s) && typeOf.get(s) !== t) found.push(`slot ${s} holds both types`);
    typeOf.set(s, t);
  });
  if (found.length) return found;

  const live = liveIn(body);
  for (const l of live[0]) if (l >= body.params.length) found.push(`_${l} may be read before it is written`);

  body.blocks.forEach((block, b) => {
    const now = new Set<number>(successors(block.terminator).flatMap((s) => [...live[s]]));
    readsOfTerminator(block.terminator).forEach((l) => now.add(l));
    for (let i = block.statements.length - 1; i >= 0; i--) {
      const s = block.statements[i];
      if (s.kind === 'assign') {
        // `now` is what is live just after this statement.
        for (const l of now) {
          if (l !== s.dst && slot[l] === slot[s.dst]) found.push(`bb${b}[${i}] writes _${s.dst}, and _${l} in its slot is live`);
        }
        now.delete(s.dst);
        readsOf(s.value).forEach((l) => now.add(l));
      } else {
        reads(s.op).forEach((l) => now.add(l));
      }
    }
  });
  return found;
}

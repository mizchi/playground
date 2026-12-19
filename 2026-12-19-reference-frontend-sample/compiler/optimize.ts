// The optimizer: passes over checked MIR, in order. `fuel` says how many of them
// run, so that the first budget that changes what a program does names the pass
// at fault (tests/differential.ts does that).

import type { BasicBlock, Body, Mir, Operand, Rvalue, Statement, Terminator, Ty, Value } from '../spec/mir.ts';
import { constant } from '../spec/mir.ts';
import { binary } from '../spec/semantics.ts';
import { checkSlots } from '../spec/check_slots.ts';
import type { WellFormed } from '../spec/wellformed.ts';
import { allocate } from './allocate.ts';

export type Pass = { name: string; run: (body: Body, note: (text: string) => void) => Body };

export const PASSES: Pass[] = [
  { name: 'fold', run: fold },
  { name: 'prune', run: prune },
  { name: 'coalesce', run: coalesce },
];

// Notes say what the optimizer gave up on, and why. They never change what a program does.
export function optimize(mir: WellFormed, fuel = PASSES.length, notes: string[] = []): Mir {
  let fns: Record<string, Body> = mir.fns;
  for (const pass of PASSES.slice(0, fuel)) {
    fns = Object.fromEntries(
      Object.entries(fns).map(([name, body]) => [name, pass.run(body, (text) => notes.push(`${pass.name}: ${name}: ${text}`))]),
    );
  }
  return { fns };
}

// fold: within a block, puts constants in place of the locals that hold them,
// and computes what has only constants. What would be undefined stays as it is.
function fold(body: Body): Body {
  const blocks = body.blocks.map((b): BasicBlock => {
    const known = new Map<number, Value>();
    const sub = (op: Operand): Operand => (op.kind === 'local' && known.has(op.local) ? constant(known.get(op.local)!) : op);
    const statements = b.statements.map((s) => {
      if (s.kind === 'print') return { kind: 'print' as const, op: sub(s.op) };
      let value = substituted(s.value, sub);
      const c = computed(value);
      known.delete(s.dst);
      if (c !== undefined) {
        value = { kind: 'use', op: constant(c) };
        known.set(s.dst, c);
      }
      return { kind: 'assign' as const, dst: s.dst, value };
    });
    let terminator: Terminator = b.terminator;
    if (terminator.kind === 'return') terminator = { kind: 'return', op: sub(terminator.op) };
    if (terminator.kind === 'branch') {
      const cond = sub(terminator.cond);
      terminator = cond.kind === 'const'
        ? { kind: 'goto', target: cond.value ? terminator.then : terminator.else }
        : { ...terminator, cond };
    }
    return { statements, terminator };
  });
  return { ...body, blocks };
}

function substituted(r: Rvalue, sub: (op: Operand) => Operand): Rvalue {
  switch (r.kind) {
    case 'use': case 'neg': case 'not': return { kind: r.kind, op: sub(r.op) };
    case 'binary': return { ...r, left: sub(r.left), right: sub(r.right) };
    case 'call': return { ...r, args: r.args.map(sub) };
  }
}

function computed(r: Rvalue): Value | undefined {
  try {
    if (r.kind === 'use' && r.op.kind === 'const') return r.op.value;
    if (r.kind === 'neg' && r.op.kind === 'const') return binary('sub', 0, r.op.value);
    if (r.kind === 'not' && r.op.kind === 'const') return !r.op.value;
    if (r.kind === 'binary' && r.left.kind === 'const' && r.right.kind === 'const') return binary(r.op, r.left.value, r.right.value);
  } catch {
    // undefined at run time: leave it to run
  }
  return undefined;
}

// prune: drops the blocks that no path from the entry reaches.
function prune(body: Body): Body {
  const reached = new Map<number, number>(); // old index -> new index
  const order: number[] = [];
  const visit = (b: number) => {
    if (reached.has(b)) return;
    reached.set(b, order.length);
    order.push(b);
    const t = body.blocks[b].terminator;
    if (t.kind === 'goto') visit(t.target);
    if (t.kind === 'branch') { visit(t.then); visit(t.else); }
  };
  visit(0);
  const at = (b: number) => reached.get(b)!;
  const blocks = order.map((b): BasicBlock => {
    const t = body.blocks[b].terminator;
    const terminator: Terminator =
      t.kind === 'goto' ? { kind: 'goto', target: at(t.target) }
      : t.kind === 'branch' ? { ...t, then: at(t.then), else: at(t.else) }
      : t;
    return { statements: body.blocks[b].statements, terminator };
  });
  return { ...body, blocks };
}

// coalesce: lets locals whose lives don't overlap share a slot. allocate() searches,
// and checkSlots() decides. A refused search leaves the body as it was.
function coalesce(body: Body, note: (text: string) => void): Body {
  const slot = allocate(body);
  const problems = checkSlots(body, slot);
  if (problems.length) {
    note(`the check refused the slots: ${problems[0]}`);
    return body;
  }
  const locals: Ty[] = [];
  for (let l = 0; l < body.locals.length; l++) locals[slot[l]] = body.locals[l];
  const op = (o: Operand): Operand => (o.kind === 'local' ? { kind: 'local', local: slot[o.local] } : o);
  const blocks = body.blocks.map((b): BasicBlock => ({
    statements: b.statements.flatMap((s): Statement[] => {
      if (s.kind === 'print') return [{ kind: 'print', op: op(s.op) }];
      const value = substituted(s.value, op);
      const dst = slot[s.dst];
      // A copy into its own slot does nothing.
      if (value.kind === 'use' && value.op.kind === 'local' && value.op.local === dst) return [];
      return [{ kind: 'assign', dst, value }];
    }),
    terminator: b.terminator.kind === 'branch' ? { ...b.terminator, cond: op(b.terminator.cond) }
      : b.terminator.kind === 'return' ? { kind: 'return', op: op(b.terminator.op) }
      : b.terminator,
  }));
  return { ...body, locals: locals.map((t) => t ?? 'int'), blocks };
}

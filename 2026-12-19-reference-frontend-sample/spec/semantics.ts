// What MIR means, as an interpreter. Tests compare front ends by running
// their MIR here, never by comparing MIR text.

import type { Operand, Rvalue, Value } from './mir.ts';
import type { WellFormed } from './wellformed.ts';

export type Outcome =
  | { kind: 'returned'; value: Value; output: string[] }
  | { kind: 'undefined'; reason: string; output: string[] } // the program may do anything
  | { kind: 'out_of_fuel'; output: string[] };

export const MIN = -(2 ** 31);
export const MAX = 2 ** 31 - 1;
const MAX_DEPTH = 1000;

class Stop {
  outcome: 'undefined' | 'out_of_fuel';
  reason: string;
  constructor(outcome: 'undefined' | 'out_of_fuel', reason = '') {
    this.outcome = outcome;
    this.reason = reason;
  }
}

const undefinedBehavior = (reason: string) => new Stop('undefined', reason);

function checked(n: number): number {
  if (n < MIN || n > MAX) throw undefinedBehavior('overflow');
  return n;
}

export function binary(op: string, a: Value, b: Value): Value {
  switch (op) {
    case 'eq': return a === b;
    case 'ne': return a !== b;
  }
  const x = a as number;
  const y = b as number;
  switch (op) {
    case 'add': return checked(x + y);
    case 'sub': return checked(x - y);
    // A product outside i32 stays outside after rounding to a double, so this is exact.
    case 'mul': return checked(x * y);
    case 'div':
    case 'rem':
      if (y === 0) throw undefinedBehavior('division by zero');
      if (x === MIN && y === -1) throw undefinedBehavior('overflow');
      return op === 'div' ? Math.trunc(x / y) : x % y;
    case 'lt': return x < y;
    case 'le': return x <= y;
  }
  throw new Error(`no operator ${op}`);
}

// It takes only checked MIR, so it doesn't look for missing functions, blocks or locals.
export function run(mir: WellFormed, fuel = 1_000_000): Outcome {
  const output: string[] = [];

  const call = (name: string, args: Value[], depth: number): Value => {
    const body = mir.fns[name];
    if (depth > MAX_DEPTH) throw new Stop('out_of_fuel');
    const locals: (Value | undefined)[] = body.locals.map(() => undefined);
    args.forEach((v, i) => { locals[i] = v; });

    const read = (op: Operand): Value => {
      if (op.kind === 'const') return op.value;
      const v = locals[op.local];
      if (v === undefined) throw undefinedBehavior('a local is read before it is written');
      return v;
    };
    const evaluate = (r: Rvalue): Value => {
      switch (r.kind) {
        case 'use': return read(r.op);
        case 'neg': return checked(-(read(r.op) as number));
        case 'not': return !read(r.op);
        case 'binary': return binary(r.op, read(r.left), read(r.right));
        case 'call': return call(r.fn, r.args.map(read), depth + 1);
      }
    };

    let block = 0;
    for (;;) {
      const b = body.blocks[block];
      for (const s of b.statements) {
        if (--fuel < 0) throw new Stop('out_of_fuel');
        if (s.kind === 'assign') locals[s.dst] = evaluate(s.value);
        else output.push(String(read(s.op)));
      }
      if (--fuel < 0) throw new Stop('out_of_fuel');
      const t = b.terminator;
      switch (t.kind) {
        case 'goto': block = t.target; break;
        case 'branch': block = read(t.cond) ? t.then : t.else; break;
        case 'return': return read(t.op);
        case 'unreachable': throw undefinedBehavior('an unreachable block is reached');
      }
    }
  };

  try {
    return { kind: 'returned', value: call('main', [], 0), output };
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    return e.outcome === 'undefined'
      ? { kind: 'undefined', reason: e.reason, output }
      : { kind: 'out_of_fuel', output };
  }
}

// One line, as the tests' `//=` lines write it.
export function render(o: Outcome): string {
  const printed = o.output.join(' ');
  const end = o.kind === 'returned' ? `returns ${o.value}` : o.kind === 'undefined' ? `undefined: ${o.reason}` : 'out_of_fuel';
  return printed ? `${printed} ${end}` : end;
}

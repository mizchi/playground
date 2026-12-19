// Differential testing: random programs through both front ends, compared by
// what their MIR does. Usage: node tests/differential.ts [COUNT] [SEED]
//
// The generator calls only a function that prints nothing, so the order of a
// comparison's operands can't show. The known fault about `>` is in
// tests/programs/faults/ instead.

import { CompileError, compile } from '../compiler/compile.ts';
import { reference, show } from '../reference/index.ts';
import { render, run } from '../spec/semantics.ts';

const count = Number(process.argv[2] ?? 500);
let seed = Number(process.argv[3] ?? 1);

// mulberry32, so that a seed always gives the same programs.
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <A>(xs: A[]): A => xs[Math.floor(random() * xs.length)];

const ALL = ['a', 'b', 'c'];

// `vars` are the variables in scope.
function int(depth: number, vars = ALL): string {
  if (depth === 0 || random() < 0.3) {
    return vars.length && random() < 0.5 ? pick(vars) : String(pick([0, 1, 2, 3, 7, 10, 100, 65536, 2147483647]));
  }
  switch (pick(['bin', 'bin', 'neg', 'call'])) {
    case 'neg': return `-(${int(depth - 1, vars)})`;
    case 'call': return `pure(${int(depth - 1, vars)}, ${int(depth - 1, vars)})`;
    default: return `(${int(depth - 1, vars)} ${pick(['+', '-', '*', '/', '%'])} ${int(depth - 1, vars)})`;
  }
}

function bool(depth: number): string {
  if (depth === 0 || random() < 0.2) return pick(['true', 'false']);
  switch (pick(['cmp', 'cmp', 'logic', 'not', 'eq'])) {
    case 'logic': return `(${bool(depth - 1)} ${pick(['&&', '||'])} ${bool(depth - 1)})`;
    case 'not': return `!(${bool(depth - 1)})`;
    case 'eq': return `(${bool(depth - 1)} ${pick(['==', '!='])} ${bool(depth - 1)})`;
    default: return `(${int(depth - 1)} ${pick(['<', '<=', '>', '>=', '==', '!='])} ${int(depth - 1)})`;
  }
}

function program(): string {
  const d = () => 1 + Math.floor(random() * 3);
  return `
fn pure(x: int, y: int) -> int {
  if x < y { return y - x; }
  return x % 7 + y;
}
fn main() -> int {
  let a = ${int(d(), [])};
  let b = ${int(d(), ['a'])};
  let c = ${int(d(), ['a', 'b'])};
  print ${bool(d())};
  if ${bool(d())} { a = ${int(d())}; print a; } else { print ${bool(d())}; }
  let i = 0;
  while i < ${Math.floor(random() * 4)} {
    b = ${int(d())};
    print b;
    i = i + 1;
  }
  return ${int(d())};
}
`;
}

const tally = { compared: 0, refused: 0, undefined: 0 };
const differences: string[] = [];
for (let n = 0; n < count; n++) {
  const source = program();
  let mir;
  try {
    mir = compile(source);
  } catch (e) {
    if (!(e instanceof CompileError)) throw e;
    tally.refused++; // a constant overflowed, or divided by zero
    const r = reference(source);
    if (r.kind === 'refused' && r.failure.kind === 'internal_error') differences.push(`${source}\nthe reference has an internal error`);
    continue;
  }
  const expected = run(mir);
  // An undefined run may do anything, so it has nothing to compare.
  if (expected.kind !== 'returned') { tally.undefined++; continue; }
  const r = reference(source);
  if (r.kind === 'refused') { differences.push(`${source}\nthe reference says ${show(r.failure)}`); continue; }
  const found = run(r.value);
  tally.compared++;
  if (render(found) !== render(expected)) {
    differences.push(`${source}\ncompiler:  ${render(expected)}\nreference: ${render(found)}`);
  }
}

for (const d of differences) console.log(d, '\n---');
console.log(`${count} programs: ${tally.compared} compared, ${tally.refused} refused by the compiler, ${tally.undefined} undefined, ${differences.length} differences`);
process.exit(differences.length ? 1 : 0);

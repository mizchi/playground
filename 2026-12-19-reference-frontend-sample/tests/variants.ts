// Broken variants of the program cases, each with a harmless twin.
//
// A variant edits one place of a case, and both front ends have to refuse it
// with the finding that it names. Its twin edits the same place in a way that
// keeps the meaning, and both have to accept it and print what the case expects.
// So the refusal comes from what the edit means, and not from its being an edit.
// An edit whose text the case doesn't hold exactly once stops the run, so that a
// case that drifts can't leave a variant testing nothing.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Code } from '../spec/findings.ts';
import { byCompiler, byReference, normal, outcome } from './fronts.ts';

type Variant = { base: string; find: string; broken: string; fails: Code; harmless: string };

export const VARIANTS: Variant[] = [
  { base: 'control/loops.tiny', find: 'let prime = true;', broken: 'let prime = 1;', fails: 'operand-type', harmless: 'let prime = 1 == 1;' },
  { base: 'functions/recursion.tiny', find: 'return odd(n - 1);', broken: 'return odd(n - 1) + 1;', fails: 'operand-type', harmless: 'return odd(n - 1 + 0);' },
  { base: 'functions/recursion.tiny', find: '} else { return n * factorial(n - 1); }', broken: '}', fails: 'end-reachable', harmless: '} return n * factorial(n - 1);' },
  { base: 'functions/argument_order.tiny', find: 'sum(say(1), say(2), say(3))', broken: 'sum(say(1), say(2))', fails: 'argument-count', harmless: 'sum(say(1), say(2), say(3) + 0)' },
  { base: 'control/short_circuit.tiny', find: 'print n;', broken: 'print m;', fails: 'unknown-variable', harmless: 'print n + 0;' },
  { base: 'semantics/exit_status.tiny', find: 'return 6 * 7;', broken: 'return 6 * 7 == 42;', fails: 'return-type', harmless: 'return 6 * (7 + 0);' },
  { base: 'basics/shadowing.tiny', find: 'let x: bool = true;', broken: 'let x: bool = 1;', fails: 'let-type-differs', harmless: 'let x: bool = 1 == 1;' },
];

const here = import.meta.dirname;
const failures: string[] = [];

function edit(source: string, find: string, put: string, where: string): string {
  const at = source.split(find).length - 1;
  if (at !== 1) {
    console.log(`COULD NOT RUN: ${where} has \`${find}\` ${at} times, not once`);
    process.exit(3);
  }
  return source.replace(find, put);
}

for (const v of VARIANTS) {
  const source = readFileSync(join(here, 'programs', v.base), 'utf8');
  const expected = normal(source.split('\n').filter((l) => l.startsWith('//= ')).map((l) => l.slice(4)).join(' '));
  const name = `${v.base} (${v.fails})`;

  const broken = edit(source, v.find, v.broken, v.base);
  for (const [front, by] of [['compiler', byCompiler], ['reference', byReference]] as const) {
    const text = by(broken).text;
    if (text !== `invalid: ${v.fails}`) failures.push(`${name}: the broken variant gets \`${text}\` from the ${front}`);
  }

  const harmless = edit(source, v.find, v.harmless, v.base);
  for (const [front, by] of [['compiler', byCompiler], ['reference', byReference]] as const) {
    const r = by(harmless);
    if (!r.mir) failures.push(`${name}: the harmless twin gets \`${r.text}\` from the ${front}`);
    else if (!source.includes('//! fault') && outcome(r.mir) !== expected) {
      failures.push(`${name}: the harmless twin prints \`${outcome(r.mir)}\` by the ${front}, not \`${expected}\``);
    }
  }
}

for (const f of failures) console.log(f);
console.log(`${VARIANTS.length} variants and their twins, ${failures.length} failures`);
process.exit(failures.length ? 1 : 0);

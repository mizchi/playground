// Usage: node bin/tiny.ts [--front compiler|reference] [--mir] FILE
// Translates FILE with one front end, then prints its MIR or runs it.

import { readFileSync } from 'node:fs';
import { CompileError, compile } from '../compiler/compile.ts';
import { reference, show as showFailure } from '../reference/index.ts';
import type { Mir } from '../spec/mir.ts';
import { show } from '../spec/mir.ts';
import { render, run } from '../spec/semantics.ts';

const args = process.argv.slice(2);
let front = 'compiler';
let printMir = false;
let file: string | undefined;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--front') front = args[++i];
  else if (args[i] === '--mir') printMir = true;
  else file = args[i];
}
if (!file || (front !== 'compiler' && front !== 'reference')) {
  console.error('usage: node bin/tiny.ts [--front compiler|reference] [--mir] FILE');
  process.exit(2);
}
const source = readFileSync(file, 'utf8');

let mir: Mir;
if (front === 'compiler') {
  try {
    mir = compile(source);
  } catch (e) {
    if (!(e instanceof CompileError)) throw e;
    console.error(`${file}:${e.message}`);
    process.exit(1);
  }
} else {
  const verdict = reference(source);
  if (verdict.kind === 'refused') {
    const f = verdict.failure;
    const pos = 'pos' in f && f.pos ? `${f.pos.line}:${f.pos.col}: ` : '';
    console.error(`${file}:${pos}${showFailure(f)}${f.kind === 'internal_error' ? `: ${f.reason}` : ''}`);
    process.exit(1);
  }
  mir = verdict.value;
}

if (printMir) {
  console.log(show(mir));
} else {
  const outcome = run(mir);
  for (const line of outcome.output) console.log(line);
  if (outcome.kind !== 'returned') {
    console.error(render({ ...outcome, output: [] }));
    process.exit(101);
  }
  process.exit(Number(outcome.value) & 255);
}

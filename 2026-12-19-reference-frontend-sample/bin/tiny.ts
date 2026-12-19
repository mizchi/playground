// Usage: node bin/tiny.ts check|mir|run [OPTIONS] FILE
//
//   check   says whether FILE is a valid program
//   mir     prints its MIR
//   run     runs it, and exits with its status
//
// Options:
//   --front compiler|reference   which front end (default: compiler)
//   --opt                        optimize the compiler's MIR
//   --depth N, --nesting N       the limits (spec/limits.ts)
//   --json                       with check: print the verdict as JSON, which holds all that the text does
//
// The exit status of check and mir, and of run before the program starts:
//   0  accepted
//   1  refused: the program is at fault
//   2  the command is wrong
//   3  no verdict: a limit was met, the reference left it undecided, or a front end has a bug

import { readFileSync } from 'node:fs';
import { compile } from '../compiler/compile.ts';
import { optimize } from '../compiler/optimize.ts';
import type { Failure } from '../reference/Failures.ts';
import { reference } from '../reference/index.ts';
import type { Finding } from '../spec/findings.ts';
import { advice, render, says } from '../spec/findings.ts';
import type { Limits } from '../spec/limits.ts';
import { DEFAULT_LIMITS, FLAGS } from '../spec/limits.ts';
import { show } from '../spec/mir.ts';
import { render as renderOutcome, run } from '../spec/semantics.ts';
import type { WellFormed } from '../spec/wellformed.ts';
import { check } from '../spec/wellformed.ts';

const USAGE = 'usage: node bin/tiny.ts check|mir|run [--front compiler|reference] [--opt] [--depth N] [--nesting N] [--json] FILE';
const usage = (why: string): never => {
  console.error(`${why}\n${USAGE}`);
  process.exit(2);
};

const [command, ...args] = process.argv.slice(2);
if (command !== 'check' && command !== 'mir' && command !== 'run') usage(`no command ${command ?? ''}`);
let front = 'compiler';
let optimized = false;
let json = false;
let file: string | undefined;
const limits: Limits = { ...DEFAULT_LIMITS };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--front') front = args[++i];
  else if (a === '--opt') optimized = true;
  else if (a === '--json') json = true;
  else if (a === '--depth' || a === '--nesting') {
    const n = Number(args[++i]);
    if (!Number.isInteger(n) || n < 1) usage(`${a} takes a whole number above 0`);
    limits[a === '--depth' ? 'depth' : 'nesting'] = n;
  } else if (a.startsWith('--')) usage(`no option ${a}`);
  else file = a;
}
if (front !== 'compiler' && front !== 'reference') usage(`no front end ${front}`);
if (!file) usage('no file');
if (optimized && front !== 'compiler') usage('--opt goes with --front compiler');
let source = '';
try {
  source = readFileSync(file!, 'utf8');
} catch {
  usage(`can't read ${file}`);
}

type Verdict =
  | { verdict: 'accepted'; mir: WellFormed }
  | { verdict: 'refused'; finding: Finding }
  | { verdict: 'no verdict'; why: string; raise?: string };

function translate(): Verdict {
  if (front === 'reference') {
    const r = reference(source, limits);
    if (r.kind === 'accepted') return { verdict: 'accepted', mir: r.value };
    const f: Failure = r.failure;
    if (f.kind === 'invalid') return { verdict: 'refused', finding: f.finding };
    if (f.kind === 'no_fuel') return { verdict: 'no verdict', why: `the ${f.limit} limit was met`, raise: FLAGS[f.limit] };
    if (f.kind === 'undecided') return { verdict: 'no verdict', why: `the reference doesn't decide: ${f.reason}` };
    return { verdict: 'no verdict', why: `a bug in the reference: ${f.reason}` };
  }
  const c = compile(source, limits);
  if (c.kind === 'refused') return { verdict: 'refused', finding: c.finding };
  if (c.kind === 'limit') return { verdict: 'no verdict', why: `the ${c.limit} limit was met`, raise: FLAGS[c.limit] };
  const first = check(c.mir);
  if (!first.ok) return { verdict: 'no verdict', why: `a bug in the compiler: ${first.problems[0]}` };
  if (!optimized) return { verdict: 'accepted', mir: first.mir };
  const notes: string[] = [];
  const second = check(optimize(first.mir, undefined, notes));
  for (const n of notes) console.error(`note: ${n}`);
  if (!second.ok) return { verdict: 'no verdict', why: `a bug in the optimizer: ${second.problems[0]}` };
  return { verdict: 'accepted', mir: second.mir };
}

const v = translate();
if (v.verdict !== 'accepted') {
  if (json && command === 'check') {
    console.log(JSON.stringify(v.verdict === 'refused'
      ? { verdict: v.verdict, code: v.finding.code, fields: v.finding.fields, pos: v.finding.pos, says: says(v.finding), advice: advice(v.finding) }
      : v));
  } else if (v.verdict === 'refused') {
    console.error(render(v.finding, file));
  } else {
    console.error(`${file}: no verdict: ${v.why}${v.raise ? `; to raise it, pass ${v.raise}` : ''}`);
  }
  process.exit(v.verdict === 'refused' ? 1 : 3);
}

if (command === 'check') {
  if (json) console.log(JSON.stringify({ verdict: 'accepted' }));
  process.exit(0);
}
if (command === 'mir') {
  console.log(show(v.mir));
  process.exit(0);
}
const outcome = run(v.mir);
for (const line of outcome.output) console.log(line);
if (outcome.kind !== 'returned') {
  console.error(renderOutcome({ ...outcome, output: [] }));
  process.exit(101);
}
process.exit(Number(outcome.value) & 255);

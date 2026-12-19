// Checks each case against its comment lines. README.md says what they mean.
//
//   tests/programs/**/*.tiny   //= what the MIR of each front end, and the optimized MIR, prints and returns
//                              //! fault: a line of reference/README.md's "既知の誤り"
//   tests/verdicts/**/*.tiny   //= the reference's verdict
//                              //~ the compiler's verdict, if the case says it
//
// It also fails where a test could pass by testing nothing: a folder with no
// case, a comment line that it doesn't know, or a finding's code that no case reaches.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { FINDINGS } from '../spec/findings.ts';
import { byCompiler, byReference, normal, optimized, outcome } from './fronts.ts';

const here = import.meta.dirname;
const root = join(here, '..');
const readme = readFileSync(join(root, 'reference/README.md'), 'utf8');
const failures: string[] = [];
const reached = new Set<string>();
let count = 0;

function files(dir: string): string[] {
  const entries = readdirSync(dir).sort();
  const found = entries.flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return name.endsWith('.tiny') ? [path] : [];
  });
  if (found.length === 0) failures.push(`${relative(root, dir)}: has no case`);
  return found;
}

const DIRECTIVE = /^\/\/[^\s/]/;
const KNOWN = ['//=', '//~', '//!'];
const lines = (source: string, mark: string) =>
  source.split('\n').filter((l) => l.startsWith(`${mark} `)).map((l) => l.slice(mark.length + 1).trim());

// A section of reference/README.md, by its heading.
function section(heading: string): string {
  const start = readme.indexOf(`## ${heading}`);
  if (start < 0) return '';
  const end = readme.indexOf('\n## ', start + 1);
  return readme.slice(start, end < 0 ? undefined : end);
}

function fail(file: string, message: string) {
  failures.push(`${relative(root, file)}: ${message}`);
}

function read(file: string): string {
  count++;
  const source = readFileSync(file, 'utf8');
  for (const l of source.split('\n')) {
    const mark = l.split(' ')[0];
    if (DIRECTIVE.test(l) && !KNOWN.includes(mark)) fail(file, `has a comment line that nothing reads: ${l}`);
  }
  return source;
}

const codeOf = (verdict: string) => verdict.match(/^invalid: (\S+)$/)?.[1];

// The rule that ties the two together: the reference never calls a program
// invalid that the compiler accepts, and never has an internal error.
function agree(file: string, compiler: string, ref: string) {
  if (compiler === 'valid' && ref.startsWith('invalid')) fail(file, `the compiler accepts it, but the reference says ${ref}`);
  if (ref.startsWith('internal_error')) fail(file, 'the reference has an internal error');
  if (compiler.startsWith('internal_error')) fail(file, `the compiler's MIR is ill formed: ${compiler}`);
}

for (const file of files(join(here, 'programs'))) {
  const source = read(file);
  const expected = normal(lines(source, '//=').join(' '));
  const fault = lines(source, '//!').find((l) => l.startsWith('fault: '))?.slice('fault: '.length);
  if (!expected) { fail(file, 'has no //= line'); continue; }

  const c = byCompiler(source);
  const r = byReference(source);
  agree(file, c.text, r.text);
  if (!c.mir) { fail(file, `the compiler says ${c.text}`); continue; }
  const found = outcome(c.mir);
  if (found !== expected) fail(file, `the compiler's MIR gives \`${found}\`, not \`${expected}\``);
  const o = optimized(c.mir);
  if (!o.mir) fail(file, `the optimizer's MIR is ill formed: ${o.text}`);
  else if (outcome(o.mir) !== expected) fail(file, `the optimized MIR gives \`${outcome(o.mir)}\`, not \`${expected}\``);

  if (!r.mir) { fail(file, `the reference says ${r.text}`); continue; }
  const byReference_ = outcome(r.mir);
  if (fault) {
    if (!section('既知の誤り').includes(fault)) fail(file, `its fault isn't listed in reference/README.md: ${fault}`);
    if (byReference_ === expected) fail(file, 'the fault no longer shows: take it out of the case and of reference/README.md');
  } else if (byReference_ !== expected) {
    fail(file, `the reference's MIR gives \`${byReference_}\`, not \`${expected}\``);
  }
}

for (const file of files(join(here, 'verdicts'))) {
  const source = read(file);
  const [expected] = lines(source, '//=');
  const [expectedOfCompiler] = lines(source, '//~');
  if (!expected) { fail(file, 'has no //= line'); continue; }
  for (const v of [expected, expectedOfCompiler]) {
    const code = v && codeOf(v);
    if (code && !(code in FINDINGS)) fail(file, `no finding has the code ${code}`);
    if (code) reached.add(code);
  }

  const c = byCompiler(source);
  const r = byReference(source);
  agree(file, c.text, r.text);
  if (r.text !== expected) fail(file, `the reference says \`${r.text}\`, not \`${expected}\``);
  if (expectedOfCompiler && c.text !== expectedOfCompiler) fail(file, `the compiler says \`${c.text}\`, not \`${expectedOfCompiler}\``);
  // Each reason for `undecided` is listed, so that the list stays whole.
  if (expected.startsWith('undecided: ') && !section('判定しないプログラム').includes(expected.slice('undecided: '.length))) {
    fail(file, `its reason isn't listed in reference/README.md: ${expected}`);
  }
}

for (const code of Object.keys(FINDINGS)) {
  if (!reached.has(code)) failures.push(`spec/findings.ts: no case in tests/verdicts/ expects ${code}`);
}

for (const f of failures) console.log(f);
console.log(`${count} cases, ${failures.length} failures`);
process.exit(failures.length ? 1 : 0);

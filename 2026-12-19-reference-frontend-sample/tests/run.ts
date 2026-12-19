// Checks each case against its comment lines. README.md says what they mean.
//
//   tests/programs/**/*.tiny   //= what both front ends' MIR prints and returns
//                              //! fault: a line of reference/README.md's "既知の誤り"
//   tests/verdicts/**/*.tiny   //= the reference's verdict
//                              //~ the compiler's verdict, if the case says it

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { CompileError, compile } from '../compiler/compile.ts';
import { reference, show } from '../reference/index.ts';
import type { Mir } from '../spec/mir.ts';
import { render, run } from '../spec/semantics.ts';
import { problems } from '../spec/wellformed.ts';

const here = import.meta.dirname;
const root = join(here, '..');
const readme = readFileSync(join(root, 'reference/README.md'), 'utf8');
const failures: string[] = [];
let count = 0;

function files(dir: string): string[] {
  return readdirSync(dir).sort().flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return name.endsWith('.tiny') ? [path] : [];
  });
}

const lines = (source: string, mark: string) =>
  source.split('\n').filter((l) => l.startsWith(`${mark} `)).map((l) => l.slice(mark.length + 1).trim());
const normal = (s: string) => s.replace(/\s+/g, ' ').trim();

// A section of reference/README.md, by its heading.
function section(heading: string): string {
  const start = readme.indexOf(`## ${heading}`);
  if (start < 0) return '';
  const end = readme.indexOf('\n## ', start + 1);
  return readme.slice(start, end < 0 ? undefined : end);
}

function compilerVerdict(source: string): { text: string; mir?: Mir } {
  try {
    return { text: 'valid', mir: compile(source) };
  } catch (e) {
    if (e instanceof CompileError) return { text: `invalid: ${e.reason}` };
    return { text: `crash: ${e instanceof Error ? e.message : e}` };
  }
}

function referenceVerdict(source: string): { text: string; mir?: Mir } {
  const v = reference(source);
  return v.kind === 'accepted' ? { text: 'valid', mir: v.value } : { text: show(v.failure) };
}

function fail(file: string, message: string) {
  failures.push(`${relative(root, file)}: ${message}`);
}

// The rule that ties the two together: the reference never calls a program
// invalid that the compiler accepts, and never accepts one with no verdict.
function agree(file: string, compiler: string, ref: string) {
  if (compiler === 'valid' && ref.startsWith('invalid')) fail(file, `the compiler accepts it, but the reference says ${ref}`);
  if (ref === 'internal_error') fail(file, 'the reference has an internal error');
}

for (const file of files(join(here, 'programs'))) {
  count++;
  const source = readFileSync(file, 'utf8');
  const expected = lines(source, '//=').join(' ');
  const fault = lines(source, '//!').find((l) => l.startsWith('fault: '))?.slice('fault: '.length);
  if (!expected) { fail(file, 'has no //= line'); continue; }

  const c = compilerVerdict(source);
  const r = referenceVerdict(source);
  agree(file, c.text, r.text);
  if (!c.mir) { fail(file, `the compiler says ${c.text}`); continue; }
  const ill = problems(c.mir);
  if (ill.length) fail(file, `the compiler's MIR is ill formed: ${ill.join('; ')}`);
  const found = normal(render(run(c.mir)));
  if (found !== normal(expected)) fail(file, `the compiler's MIR gives \`${found}\`, not \`${expected}\``);

  if (!r.mir) { fail(file, `the reference says ${r.text}`); continue; }
  const byReference = normal(render(run(r.mir)));
  if (fault) {
    if (!section('既知の誤り').includes(fault)) fail(file, `its fault isn't listed in reference/README.md: ${fault}`);
    if (byReference === normal(expected)) fail(file, 'the fault no longer shows: take it out of the case and of reference/README.md');
  } else if (byReference !== normal(expected)) {
    fail(file, `the reference's MIR gives \`${byReference}\`, not \`${expected}\``);
  }
}

for (const file of files(join(here, 'verdicts'))) {
  count++;
  const source = readFileSync(file, 'utf8');
  const [expected] = lines(source, '//=');
  const [expectedOfCompiler] = lines(source, '//~');
  if (!expected) { fail(file, 'has no //= line'); continue; }

  const c = compilerVerdict(source);
  const r = referenceVerdict(source);
  agree(file, c.text, r.text);
  if (r.text !== expected) fail(file, `the reference says \`${r.text}\`, not \`${expected}\``);
  if (expectedOfCompiler && c.text !== expectedOfCompiler) fail(file, `the compiler says \`${c.text}\`, not \`${expectedOfCompiler}\``);
  // Each reason for `undecided` is listed, so that the list stays whole.
  if (expected.startsWith('undecided: ') && !section('判定しないプログラム').includes(expected.slice('undecided: '.length))) {
    fail(file, `its reason isn't listed in reference/README.md: ${expected}`);
  }
}

for (const f of failures) console.log(f);
console.log(`${count} cases, ${failures.length} failures`);
process.exit(failures.length ? 1 : 0);

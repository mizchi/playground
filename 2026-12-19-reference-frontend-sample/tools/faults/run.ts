// Plants each fault of faults.ts in a copy of the repository, runs the checks
// there, and holds who saw it against expected.tsv. The repository itself is
// only read, and has no switch for any fault.
//
// Usage: node tools/faults/run.ts [--write]
//   --write  writes what was seen to expected.tsv; read its diff before committing
//
// The last line starts with GREEN (exit 0: every row as the table has it), RED
// (exit 1: some row differs, or the table is not whole) or COULD NOT RUN (exit 3:
// a fault could not be planted, or the checks fail with no fault planted).

import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { FAULTS } from './faults.ts';

const root = join(import.meta.dirname, '..', '..');
const table = join(import.meta.dirname, 'expected.tsv');
const CHECKS: [string, string[]][] = [
  ['cases', ['tests/run.ts']],
  ['variants', ['tests/variants.ts']],
  ['ladder', ['tests/ladder.ts']],
  ['differential', ['tests/differential.ts', '300', '1']],
];

function copy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-faults-'));
  cpSync(root, dir, { recursive: true, filter: (p) => !/(^|\/)(node_modules|\.git)(\/|$)/.test(relative(root, p)) });
  return dir;
}

// Who saw it: the checks that failed. With none, `check` if the optimizer's
// check refused something (the fault cost only speed), and `nobody` otherwise.
function seenIn(dir: string): string {
  const seen: string[] = [];
  let refusals = 0;
  for (const [name, args] of CHECKS) {
    const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', timeout: 120_000 });
    if (r.status !== 0) seen.push(name);
    const m = r.stdout.match(/(\d+) notes from the optimizer/);
    if (m) refusals += Number(m[1]);
  }
  return seen.length ? seen.join(',') : refusals ? 'check' : 'nobody';
}

const couldNotRun = (why: string): never => {
  console.log(`FAULTS COULD NOT RUN: ${why}`);
  process.exit(3);
};

const control = copy();
const controlSeen = seenIn(control);
rmSync(control, { recursive: true });
if (controlSeen !== 'nobody') couldNotRun(`with no fault planted, these fail: ${controlSeen}`);

const found = new Map<string, string>();
for (const fault of FAULTS) {
  const dir = copy();
  for (const e of fault.edits) {
    const path = join(dir, e.file);
    const text = readFileSync(path, 'utf8');
    const times = text.split(e.find).length - 1;
    if (times !== 1) couldNotRun(`${fault.name}: ${e.file} has its text ${times} times, not once`);
    writeFileSync(path, text.replace(e.find, e.put));
  }
  found.set(fault.name, seenIn(dir));
  rmSync(dir, { recursive: true });
  console.log(`${fault.name}\t${found.get(fault.name)}\t(${fault.why})`);
}

if (process.argv.includes('--write')) {
  writeFileSync(table, [...found].map(([n, s]) => `${n}\t${s}`).join('\n') + '\n');
}
const expected = new Map(readFileSync(table, 'utf8').trim().split('\n').map((l) => l.split('\t') as [string, string]));
const differ = [...found].filter(([n, s]) => expected.get(n) !== s).map(([n, s]) => `${n} (${expected.get(n) ?? 'no row'} -> ${s})`);
const extra = [...expected.keys()].filter((n) => !found.has(n));
const count = (what: string) => [...found.values()].filter((s) => s === what).length;
const line = `planted ${found.size} of ${FAULTS.length}; seen by a test ${found.size - count('nobody') - count('check')}, refused by the check ${count('check')}, by nobody ${count('nobody')}`;
if (differ.length || extra.length) {
  console.log(`FAULTS RED: ${line}; differ from the table: ${[...differ, ...extra.map((n) => `${n} (row without a fault)`)].join(', ')}`);
  process.exit(1);
}
console.log(`FAULTS GREEN: ${line}`);

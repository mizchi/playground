// The limit ladder: every case that a front end accepts at the default limits
// goes through it again under ladders of smaller limits. It must then be
// accepted, or meet a limit, and never be refused: "refused" has to hold at
// every larger limit (spec/limits.ts).
//
// It finds the roads by which a limit turns into blame, such as one function
// that meets a limit and so makes a call of it look like a call of nothing.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Limits } from '../spec/limits.ts';
import { DEFAULT_LIMITS } from '../spec/limits.ts';
import type { Result } from './fronts.ts';
import { byCompiler, byReference } from './fronts.ts';

const here = import.meta.dirname;
const RUNGS = [1, 2, 3, 4, 6, 8, 12, 16, 32];

function files(dir: string): string[] {
  return readdirSync(dir).sort().flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : name.endsWith('.tiny') ? [path] : [];
  });
}

const fronts: [string, (s: string, l?: Limits) => Result][] = [['compiler', byCompiler], ['reference', byReference]];
const met: Record<string, number> = {};
const unclean: string[] = [];
let runs = 0;

for (const file of [...files(join(here, 'programs')), ...files(join(here, 'verdicts'))]) {
  const source = readFileSync(file, 'utf8');
  for (const [name, front] of fronts) {
    if (front(source).text !== 'valid') continue;
    for (const limit of Object.keys(DEFAULT_LIMITS) as (keyof Limits)[]) {
      for (const rung of RUNGS) {
        runs++;
        const text = front(source, { ...DEFAULT_LIMITS, [limit]: rung }).text;
        if (text === 'valid') continue;
        if (/^(limit|no_fuel): /.test(text)) { met[text] = (met[text] ?? 0) + 1; continue; }
        unclean.push(`${relative(join(here, '..'), file)}: the ${name} says \`${text}\` with ${limit} ${rung}, and accepts it at the defaults`);
      }
    }
  }
}

for (const u of unclean) console.log(u);
const tally = Object.entries(met).map(([k, v]) => `${k} ${v}`).join(', ');
console.log(`${runs} runs; limits met: ${tally || 'none'}; ${unclean.length} not clean`);
if (runs === 0) console.log('no run: the ladder tested nothing');
process.exit(unclean.length || runs === 0 ? 1 : 0);

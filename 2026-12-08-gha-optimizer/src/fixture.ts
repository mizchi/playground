// The repository the emulated runners check out: a vitest suite whose test files burn a fixed
// amount of CPU (so that a smaller runner takes longer, like real work), grouped in areas whose
// files are slow together (so that splitting by count or by name is uneven, as in CI).
//
//   node src/fixture.ts [--files 64] [--total-s 120] [--seed 1] [--out work/repo]
//
// The repository is a fresh git repo outside the experiment's history (work/ is ignored).
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { lognormal, rng } from './random.ts';

export interface FixtureUnit {
  path: string;
  /** CPU the file burns, at one core of the generating machine */
  ms: number;
}

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

/** Iterations of the burn loop per millisecond on this machine. */
function calibrate(): number {
  let n = 0;
  let x = 0;
  const t = performance.now();
  while (performance.now() - t < 500) {
    for (let i = 0; i < 10000; i++) x += Math.sqrt(x + i);
    n += 10000;
  }
  return Math.round(n / (performance.now() - t)) + (x > 0 ? 0 : 1);
}

export function plan(files: number, totalMs: number, seed: number): FixtureUnit[] {
  const areas = 8;
  const r = rng(seed);
  const areaWeight = lognormal(areas, 1, 0.8, r);
  const raw = Array.from({ length: files }, (_, i) => areaWeight[i % areas] * lognormal(1, 1, 0.6, r)[0]);
  const scale = totalMs / raw.reduce((a, b) => a + b, 0);
  // name files by area so that slow files sit next to each other in name order
  return raw
    .map((w, i) => ({ path: `tests/area${(i % areas) + 1}/t${String(Math.floor(i / areas) + 1).padStart(2, '0')}.test.ts`, ms: Math.max(50, Math.round(w * scale)) }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export function generate(out: string, units: FixtureUnit[]) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const write = (p: string, s: string) => {
    mkdirSync(dirname(join(out, p)), { recursive: true });
    writeFileSync(join(out, p), s);
  };
  for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(root, 'fixture', f), join(out, f));
  const iters = calibrate();
  write(
    'burn.js',
    `// Fixed amount of CPU work: ${iters} iterations ~ 1ms on the machine that generated it.\nexport function burn(ms) {\n  let x = 1;\n  const n = ms * ${iters};\n  for (let i = 0; i < n; i++) x += Math.sqrt(x + i);\n  return x;\n}\n`,
  );
  write('vitest.config.ts', `import { defineConfig } from 'vitest/config';\n\nexport default defineConfig({ test: { include: ['tests/**/*.test.ts'], pool: 'forks', testTimeout: 600_000 } });\n`);
  write('.gitignore', 'node_modules\n_build\n');
  for (const u of units) {
    const depth = u.path.split('/').length - 1;
    write(u.path, `import { test, expect } from 'vitest';\nimport { burn } from '${'../'.repeat(depth)}burn.js';\n\ntest('${u.path}', () => {\n  expect(burn(${u.ms})).toBeGreaterThan(0);\n});\n`);
  }
  write('units.json', JSON.stringify(units, null, 2) + '\n');
  const git = (...a: string[]) => execFileSync('git', a, { cwd: out, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.email=fixture@localhost', '-c', 'user.name=fixture', 'commit', '-qm', 'fixture');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({
    options: {
      files: { type: 'string', default: '64' },
      'total-s': { type: 'string', default: '120' },
      seed: { type: 'string', default: '1' },
      out: { type: 'string', default: join(root, 'work/repo') },
    },
  });
  const units = plan(Number(values.files), Number(values['total-s']) * 1000, Number(values.seed));
  generate(values.out!, units);
  console.log(`${units.length} files, ${(units.reduce((a, u) => a + u.ms, 0) / 1000).toFixed(1)}s of CPU at one core, longest ${(Math.max(...units.map((u) => u.ms)) / 1000).toFixed(1)}s -> ${values.out}`);
}

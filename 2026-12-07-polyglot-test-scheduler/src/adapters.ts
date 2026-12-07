// Adapters: the only runner-specific code. Each one knows how to
//   discover units, build an invocation for (units, k workers), and
//   read per-unit durations back from the runner's machine-readable report.
// The orchestrator never looks inside the runner beyond this.

import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { AdapterName, SuiteSpec } from './model.ts';

const run = promisify(execFile);

export interface Invocation {
  argv: string[];
  env?: Record<string, string>;
}

export interface UnitResult {
  path: string;
  ms: number;
  ok: boolean;
  /** epoch ms, when the runner reports it */
  startedAt?: number;
}

export interface Adapter {
  discover(cwd: string): Promise<string[]>;
  invocation(cwd: string, units: string[], workers: number, outDir: string): Invocation;
  parse(cwd: string, outDir: string, stdout: string): UnitResult[];
  /** Prior for the per-unit isolation cost (fork, import, test binary link), before history has data. */
  perUnitOverheadPriorMs: number;
  /** The runner refuses to write its report outside the project directory. */
  outDirInCwd?: boolean;
}

const bin = (root: string, name: string) => join(root, 'node_modules', '.bin', name);

export function adapterFor(name: AdapterName, root: string): Adapter {
  switch (name) {
    case 'vitest':
      return {
        perUnitOverheadPriorMs: 80,
        async discover(cwd) {
          const { stdout } = await run(bin(root, 'vitest'), ['list', '--filesOnly', '--json'], { cwd });
          return (JSON.parse(stdout) as { file: string }[]).map((f) => relative(cwd, f.file)).sort();
        },
        invocation(cwd, units, k, out) {
          return {
            argv: [bin(root, 'vitest'), 'run', '--reporter=json', `--outputFile=${join(out, 'vitest.json')}`, `--maxWorkers=${k}`, ...units],
          };
        },
        parse(cwd, out) {
          const r = JSON.parse(readFileSync(join(out, 'vitest.json'), 'utf8'));
          return r.testResults.map((t: any) => ({
            path: relative(cwd, t.name),
            ms: t.endTime - t.startTime,
            ok: t.status === 'passed',
            startedAt: t.startTime,
          }));
        },
      };

    case 'playwright':
      return {
        perUnitOverheadPriorMs: 20,
        async discover(cwd) {
          const { stdout } = await run(bin(root, 'playwright'), ['test', '--list', '--reporter=json'], { cwd, maxBuffer: 64 << 20 });
          const r = JSON.parse(stdout);
          return r.suites.map((s: any) => relative(cwd, join(r.config.rootDir, s.file))).sort();
        },
        invocation(cwd, units, k, out) {
          return {
            argv: [bin(root, 'playwright'), 'test', '--reporter=json', `--workers=${k}`, ...units],
            env: { PLAYWRIGHT_JSON_OUTPUT_FILE: join(out, 'playwright.json') },
          };
        },
        parse(cwd, out) {
          const r = JSON.parse(readFileSync(join(out, 'playwright.json'), 'utf8'));
          const acc = new Map<string, UnitResult>();
          const walk = (s: any) => {
            for (const sp of s.specs ?? [])
              for (const t of sp.tests)
                for (const res of t.results) {
                  const path = relative(cwd, join(r.config.rootDir, sp.file));
                  const prev = acc.get(path);
                  const started = Date.parse(res.startTime);
                  acc.set(path, {
                    path,
                    ms: (prev?.ms ?? 0) + res.duration,
                    ok: (prev?.ok ?? true) && (res.status === 'passed' || res.status === 'skipped'),
                    startedAt: Math.min(prev?.startedAt ?? Infinity, started),
                  });
                }
            for (const c of s.suites ?? []) walk(c);
          };
          for (const s of r.suites) walk(s);
          return [...acc.values()];
        },
      };

    case 'e2e':
      return {
        perUnitOverheadPriorMs: 50,
        outDirInCwd: true, // e2e run --output must be inside the project root
        async discover(cwd) {
          const { stdout } = await run(bin(root, 'e2e'), ['list', '--reporter', 'json'], { cwd, env: { ...process.env, E2E_TELEMETRY_DISABLED: '1' } });
          return [...new Set((JSON.parse(stdout).pairs as { file: string }[]).map((p) => p.file))].sort();
        },
        invocation(cwd, units, k, out) {
          return {
            argv: [bin(root, 'e2e'), 'run', '--reporter', 'json', '--workers', String(k), '--output', relative(cwd, out), ...units],
            env: { E2E_TELEMETRY_DISABLED: '1' },
          };
        },
        parse(cwd, out) {
          const r = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')).run;
          const acc = new Map<string, UnitResult>();
          for (const x of r.results) {
            if (!x.selected) continue;
            for (const a of x.attempts) {
              const prev = acc.get(x.file);
              acc.set(x.file, {
                path: x.file,
                ms: (prev?.ms ?? 0) + a.durationMs,
                ok: (prev?.ok ?? true) && x.status === 'passed',
                startedAt: Math.min(prev?.startedAt ?? Infinity, Date.parse(a.startedAt)),
              });
            }
          }
          return [...acc.values()];
        },
      };

    case 'pytest':
      return {
        perUnitOverheadPriorMs: 5,
        async discover(cwd) {
          const { stdout } = await run('python3', ['-m', 'pytest', '--collect-only', '-q', '-p', 'no:cacheprovider'], { cwd });
          return [...new Set(stdout.split('\n').filter((l) => l.includes('::')).map((l) => l.split('::')[0]))].sort();
        },
        // pytest has no workers without pytest-xdist: k is ignored, the
        // orchestrator gets parallelism by splitting into several invocations.
        invocation(cwd, units, _k, out) {
          return {
            argv: ['python3', '-m', 'pytest', '-q', '-p', 'no:cacheprovider', '-o', 'junit_family=xunit1', `--junitxml=${join(out, 'junit.xml')}`, ...units],
          };
        },
        parse(cwd, out) {
          const xml = readFileSync(join(out, 'junit.xml'), 'utf8');
          const acc = new Map<string, UnitResult>();
          for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
            const attr = (n: string) => new RegExp(`\\b${n}="([^"]*)"`).exec(m[1])?.[1];
            const path = attr('file')!;
            const failed = /<(failure|error)\b/.test(m[3] ?? '');
            const prev = acc.get(path);
            acc.set(path, { path, ms: (prev?.ms ?? 0) + Number(attr('time')) * 1000, ok: (prev?.ok ?? true) && !failed });
          }
          return [...acc.values()];
        },
      };

    case 'go':
      return {
        perUnitOverheadPriorMs: 300, // each package is its own test binary: compile + link
        async discover(cwd) {
          const { stdout } = await run('go', ['list', '-f', '{{.Dir}}', './...'], { cwd });
          return stdout.trim().split('\n').map((d) => './' + relative(cwd, d)).sort();
        },
        invocation(cwd, units, k) {
          // -count=1: Go caches passing results, which would hide the work we want to schedule
          return { argv: ['go', 'test', '-json', '-count=1', `-p=${k}`, ...units] };
        },
        parse(cwd, _out, stdout) {
          const mod = /^module\s+(\S+)/m.exec(readFileSync(join(cwd, 'go.mod'), 'utf8'))![1];
          const out: UnitResult[] = [];
          for (const line of stdout.split('\n')) {
            if (!line.startsWith('{')) continue;
            const e = JSON.parse(line);
            if (e.Test || (e.Action !== 'pass' && e.Action !== 'fail')) continue;
            const path = './' + e.Package.slice(mod.length + 1);
            out.push({ path, ms: e.Elapsed * 1000, ok: e.Action === 'pass', startedAt: Date.parse(e.Time) - e.Elapsed * 1000 });
          }
          return out;
        },
      };
  }
}

export const suiteCwd = (root: string, s: SuiteSpec) => resolve(root, s.cwd);
export const exists = existsSync;

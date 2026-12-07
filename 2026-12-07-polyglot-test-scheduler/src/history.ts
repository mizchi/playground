// Duration history. Like CTest's COST: a weighted average of past runs, with
// priors for things never seen.
//
// Runner overhead is split into two parts, fitted by least squares on the
// residual R = batch wall time - LPT_k(reported unit times):
//   R ~ a + b * (n / k)
//   a: per invocation (process start, config load, worker spawn, browser launch)
//   b: per unit (fork + module graph import per file, test binary link per Go package)
// b is what vitest-pool-fastforks attacks; a is what a shared driver attacks.
// Overhead is keyed by suite "variant" (e.g. shared vs own browser) because it depends on it.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AdapterName, Config, Estimates, Unit } from './model.ts';
import { unitId } from './model.ts';

interface Stat {
  ms: number;
  n: number;
  fails: number;
}

interface OverheadStat {
  obs: { x: number; r: number }[];
  a: number;
  b: number;
}

export interface HistoryData {
  units: Record<string, Stat>;
  overhead: Record<string, OverheadStat>;
  services: Record<string, Stat>;
}

const ALPHA = 0.5; // weight of the newest observation
const MAX_OBS = 30;

// Priors, used until a run has been observed.
const OVERHEAD_PRIOR: Record<AdapterName, number> = { vitest: 1500, playwright: 2000, e2e: 2500, pytest: 400, go: 1500 };
const UNIT_PRIOR = 500;
const SERVICE_PRIOR: Record<string, number> = { browser: 800, static: 50, command: 1000 };

/** Least squares for r = a + b x with a, b >= 0. Falls back to the prior slope when x has no spread. */
export function fitOverhead(obs: { x: number; r: number }[], bPrior: number): { a: number; b: number } {
  const n = obs.length;
  const mx = obs.reduce((s, o) => s + o.x, 0) / n;
  const mr = obs.reduce((s, o) => s + o.r, 0) / n;
  const sxx = obs.reduce((s, o) => s + (o.x - mx) ** 2, 0);
  let b = sxx > 1e-9 ? obs.reduce((s, o) => s + (o.x - mx) * (o.r - mr), 0) / sxx : bPrior;
  b = Math.max(0, b);
  let a = mr - b * mx;
  if (a < 0) {
    a = 0;
    b = Math.max(0, obs.reduce((s, o) => s + o.x * o.r, 0) / Math.max(1e-9, obs.reduce((s, o) => s + o.x * o.x, 0)));
  }
  return { a, b };
}

export class History {
  data: HistoryData;
  path: string;
  constructor(path: string) {
    this.path = path;
    this.data = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { units: {}, overhead: {}, services: {} };
  }
  save() {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.data, null, 2) + '\n');
  }
  private ewma(table: Record<string, Stat>, key: string, ms: number, failed = false) {
    const s = table[key];
    if (!s) table[key] = { ms, n: 1, fails: failed ? 1 : 0 };
    else {
      s.ms = ALPHA * ms + (1 - ALPHA) * s.ms;
      s.n++;
      if (failed) s.fails++;
    }
  }
  observeUnit(u: Unit, ms: number, failed: boolean) {
    this.ewma(this.data.units, unitId(u), ms, failed);
  }
  observeService(name: string, ms: number) {
    this.ewma(this.data.services, name, ms);
  }
  observeOverhead(variant: string, residualMs: number, units: number, workers: number, bPrior: number) {
    const s = (this.data.overhead[variant] ??= { obs: [], a: 0, b: 0 });
    s.obs.push({ x: units / Math.max(1, workers), r: Math.max(0, residualMs) });
    if (s.obs.length > MAX_OBS) s.obs.shift();
    Object.assign(s, fitOverhead(s.obs, bPrior));
  }

  estimates(config: Config, variant: (suite: string) => string, bPrior: (suite: string) => number): Estimates {
    const suiteAdapter = new Map(config.suites.map((s) => [s.name, s.adapter]));
    const serviceKind = new Map(config.services.map((s) => [s.name, s.kind]));
    // A unit never seen gets the median of its suite's known units (new files look like old ones).
    const median = new Map<string, number>();
    for (const s of config.suites) {
      const xs = Object.entries(this.data.units)
        .filter(([k]) => k.startsWith(`${s.name}:`))
        .map(([, v]) => v.ms)
        .sort((a, b) => a - b);
      median.set(s.name, xs.length ? xs[Math.floor(xs.length / 2)] : UNIT_PRIOR);
    }
    const ov = (suite: string) => this.data.overhead[variant(suite)];
    return {
      unitMs: (u) => (this.data.units[unitId(u)]?.ms ?? median.get(u.suite) ?? UNIT_PRIOR) + (ov(u.suite)?.b ?? bPrior(u.suite)),
      overheadMs: (suite) => ov(suite)?.a ?? OVERHEAD_PRIOR[suiteAdapter.get(suite)!] ?? 1000,
      serviceStartMs: (name) => this.data.services[name]?.ms ?? SERVICE_PRIOR[serviceKind.get(name) ?? 'command'] ?? 1000,
    };
  }
}

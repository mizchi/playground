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
//
// Observations made while the machine was stalled on the disk ("cold": the
// first run after a boot reads every runner and toolchain from disk) are
// outranked by warm ones: a cold observation fills a gap but never overwrites
// a warm value, and the first warm observation replaces cold ones. Without
// this, one cold run after a reboot taught go 0.49s of overhead per package
// instead of about 0.15s, kept in the fit for the next 30 runs. A machine that
// is always cold (a fresh CI runner every time) still learns, from cold runs.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AdapterName, Config, Estimates, Unit } from './model.ts';
import { unitId } from './model.ts';

interface Stat {
  ms: number;
  n: number;
  fails: number;
  /** learned from cold observations only */
  cold?: boolean;
}

interface OverheadStat {
  obs: { x: number; r: number; cold?: boolean }[];
  a: number;
  b: number;
}

export interface HistoryData {
  units: Record<string, Stat>;
  overhead: Record<string, OverheadStat>;
  services: Record<string, Stat>;
  /** cores per busy worker, by suite variant (see src/cpu.ts) */
  weights?: Record<string, { w: number; n: number }>;
  /**
   * share of a CPU a suite's threads got (src/cpu.ts, Share) with nobody else
   * around, by variant (below 1 when its own threads outnumber the cores in
   * bursts, as go's test binaries do). The contention correction divides by it.
   * solo: learned from batches that ran alone, start to end (a sequential
   * run); otherwise from the ticks of a crowded run in which the machine was
   * not oversubscribed, which are few and fall where other batches start or
   * end (vitest 0.84 from those, 0.96 alone).
   */
  aloneShares?: Record<string, { s: number; n: number; solo?: boolean }>;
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
  private ewma(table: Record<string, Stat>, key: string, ms: number, failed = false, cold = false) {
    const s = table[key];
    if (!s) table[key] = { ms, n: 1, fails: failed ? 1 : 0, ...(cold ? { cold } : {}) };
    else {
      s.n++;
      if (failed) s.fails++;
      if (cold && !s.cold) return; // does not overwrite a warm value
      if (!cold && s.cold) {
        s.ms = ms; // the first warm observation replaces cold ones
        delete s.cold;
      } else s.ms = ALPHA * ms + (1 - ALPHA) * s.ms;
    }
  }
  observeUnit(u: Unit, ms: number, failed: boolean, cold = false) {
    this.ewma(this.data.units, unitId(u), ms, failed, cold);
  }
  observeService(name: string, ms: number, cold = false) {
    this.ewma(this.data.services, name, ms, false, cold);
  }
  /**
   * confidence in (0, 1]: scales the weight of the new observation in the EWMA.
   * The caller does not pass cold observations: disk stalls look like waiting
   * workers (w < 1), and unlike a unit's duration w has a sound prior (1).
   */
  observeWeight(variant: string, w: number, confidence = 1) {
    const s = (this.data.weights ??= {})[variant];
    if (!s) this.data.weights[variant] = { w, n: 1 };
    else {
      const a = ALPHA * Math.min(1, Math.max(0, confidence));
      s.w = a * w + (1 - a) * s.w;
      s.n++;
    }
  }
  /**
   * Solo observations outrank crowded ones, as warm ones outrank cold: a
   * crowded observation fills a gap but never overwrites a solo value, and the
   * first solo observation replaces crowded ones.
   */
  observeAloneShare(variant: string, share: number, solo = false) {
    const s = (this.data.aloneShares ??= {})[variant];
    if (!s) this.data.aloneShares[variant] = { s: share, n: 1, ...(solo ? { solo } : {}) };
    else if (!solo && s.solo) return;
    else {
      s.s = solo && !s.solo ? share : ALPHA * share + (1 - ALPHA) * s.s;
      if (solo) s.solo = true;
      s.n++;
    }
  }
  /** soloOnly: undefined unless learned from batches that ran alone */
  aloneShare(variant: string, soloOnly = false): number | undefined {
    const s = this.data.aloneShares?.[variant];
    return s && (!soloOnly || s.solo) ? s.s : undefined;
  }
  observeOverhead(variant: string, residualMs: number, units: number, workers: number, bPrior: number, cold = false) {
    const s = (this.data.overhead[variant] ??= { obs: [], a: 0, b: 0 });
    s.obs.push({ x: units / Math.max(1, workers), r: Math.max(0, residualMs), ...(cold ? { cold } : {}) });
    if (s.obs.length > MAX_OBS) s.obs.shift();
    const warm = s.obs.filter((o) => !o.cold);
    Object.assign(s, fitOverhead(warm.length ? warm : s.obs, bPrior));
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
      // unknown: one core per worker, the assumption the planner made before weights were learned
      cpuWeight: (suite) => this.data.weights?.[variant(suite)]?.w ?? 1,
    };
  }
}

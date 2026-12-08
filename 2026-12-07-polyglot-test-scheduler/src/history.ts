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
// A unit's duration depends on how many of its suite's workers run at once (n):
// on the sweep of 2026-12-08 (probes/sweep-k.ts) e2e's units took 1.10x,
// 1.34x and 1.51x as long at k = 2, 3, 4 as at k = 1, alone, after the
// contention correction (1.12x, 1.46x, 1.80x before it). The correction takes
// out the time spent waiting for a CPU; what is left is more work per unit
// (e2e used 8.3s of CPU at k = 1, 11.2s at k = 4) and waiting for something
// else. It is the same with the workers in separate invocations: of e2e split
// in 3 batches of k = 1 run side by side, the two that started later took
// 1.06-1.48x (5 of 6 over 1.24; 1.5-1.9 other e2e workers on average) at rates
// near 0.9, and e2e took 0.87-0.94x next to 2 Playwright workers. So the history keeps, per suite, the stretch f(n): a unit's
// duration with n of the suite's workers running over its duration at the
// anchor n, the first n the suite was seen at (f = 1 there). One batch alone
// has n = k. Unit durations are stored at the anchor (observed / f(n)), and a
// run at a new n teaches f(n) as the median over its units of observed /
// stored. The planner asks for unitMs(u, k) = stored * f(k), and its
// simulation slows a batch by f(n) / f(k) while n > k; f is interpolated
// linearly between the n seen, flat beyond them (the old assumption: no
// change).
//
// Learned from crowded runs, f is off by up to 0.24 (e2e f(1) 0.73, 0.91
// alone), and the error goes into the stored durations too: the units seen
// at that n are divided by it. So, as for the share alone, an f(n) learned
// from batches that ran alone outranks one from crowded runs: a crowded
// observation fills a gap but never overwrites a solo value, and the first
// solo one replaces crowded ones. The calibration (`calibrate`) runs every
// suite alone at each k to get them.
//
// Crowded runs leave a delay that the contention correction does not see. It
// divides a unit's time by the rate r = s / s_alone, the share of a CPU the
// batch got relative to alone, as if the unit were slowed by waiting for a CPU
// only. Against the same units run alone at the same k (the calibration), the
// corrected times of the bench of 2026-12-08 were still 1.15-1.28x as long for
// playwright at k=4 (rates 0.56-0.68) and 1.11-1.18x for vitest at k=4 (0.50-
// 0.60), about 1.0-1.05x at k=2 and k=3, and 0.57-0.61x for pytest (0.56),
// which hardly slows down at all when crowded: it waits for something other
// than a CPU. Learned into the stored durations, this made them 15% (vitest)
// and 26% (playwright) longer than alone, which put the estimate of a run
// alone (sequential) 8% over. So the history keeps the delay apart, as an
// exponent g(n) per suite: a unit run crowded at rate r takes
//   stored * f(n) / r^g
// (g = 1 is the plain correction). The units keep a second duration, solo,
// learned from batches that ran alone only (the calibration), and each crowded
// batch gives rho = (its units' corrected time over solo * f(n), the median)
// at its rate r; g is fitted through the origin in log space over the last
// MAX_OBS of those, ln rho = (1 - g) ln r, which weights the more crowded
// batches more (go: rho 1.0-1.05 at rates 0.34-0.56, but 1.03-1.15 at 0.76-
// 0.89). The stored durations go on learning from every run, at r^g instead of
// r, so they follow the code; the solo durations only set g. The planner's
// simulation slows the units of a batch that shares the oversubscribed machine
// with other batches by rate^g, its start-up by rate. g is kept per n like f
// and interpolated the same way; 1 until a crowded batch has been seen at a
// rate low enough to tell (MIN_CROWD_SXX).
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
  /** at the anchor, like ms, but learned from warm batches that ran alone only: the reference the crowding g is measured against */
  solo?: number;
}

interface Crowd {
  /** crowded batches: their rate r and rho, their units' corrected time over solo * f(n) */
  obs: { r: number; rho: number }[];
  /** the exponent, fitted on obs; absent until they tell (MIN_CROWD_SXX) */
  g?: number;
}

interface Factor {
  f: number;
  n: number;
  /** learned from cold observations only */
  cold?: boolean;
  /** learned from batches that ran alone, start to end */
  solo?: boolean;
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
  /** unit duration with n of the suite's workers running over that at the anchor n, by suite (see the top of the file) */
  stretch?: Record<string, { anchor: number; f: Record<string, Factor> }>;
  /** the crowding exponent g(n) by suite and n (see the top of the file) */
  crowd?: Record<string, Record<string, Crowd>>;
}

const ALPHA = 0.5; // weight of the newest observation
const MAX_OBS = 30;
// sum of (ln r)^2 over a crowd fit's observations below which it says nothing: one batch at rate 0.85
const MIN_CROWD_SXX = Math.log(0.85) ** 2;
const MAX_CROWD = 3;

const median = (xs: number[]) => {
  const ys = [...xs].sort((a, b) => a - b);
  const m = ys.length >> 1;
  return ys.length % 2 ? ys[m] : (ys[m - 1] + ys[m]) / 2;
};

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

/** g in ln rho = (1 - g) ln r, least squares through the origin; undefined if the rates are too close to 1 to tell */
export function fitCrowd(obs: { r: number; rho: number }[]): number | undefined {
  const sxx = obs.reduce((a, o) => a + Math.log(o.r) ** 2, 0);
  if (sxx < MIN_CROWD_SXX) return undefined;
  const sxy = obs.reduce((a, o) => a + Math.log(o.r) * Math.log(o.rho), 0);
  return Math.min(MAX_CROWD, Math.max(0, 1 - sxy / sxx));
}

/** Linear between the points, flat beyond them. */
function interpolate(pts: (readonly [number, number])[], n: number): number {
  pts = [...pts].sort((a, b) => a[0] - b[0]);
  if (n <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [n1, f1] = pts[i];
    if (n <= n1) {
      const [n0, f0] = pts[i - 1];
      return f0 + ((f1 - f0) * (n - n0)) / (n1 - n0);
    }
  }
  return pts[pts.length - 1][1];
}

/**
 * EWMA where a better kind of observation replaces the worse and the worse never overwrites
 * the better: warm over cold (as for unit durations), then, among those, solo over crowded (as
 * for the share alone).
 */
function observeFactor(table: Record<string, Factor>, key: string, f: number, cold: boolean, solo: boolean) {
  const rank = (x: { cold?: boolean; solo?: boolean }) => (x.cold ? 0 : 2) + (x.solo ? 1 : 0);
  const obs = { f, n: 1, ...(cold ? { cold } : {}), ...(solo ? { solo } : {}) };
  const e = table[key];
  if (!e) table[key] = obs;
  else if (rank(obs) > rank(e)) table[key] = { ...obs, n: e.n + 1 };
  else {
    e.n++;
    if (rank(obs) === rank(e)) e.f = ALPHA * f + (1 - ALPHA) * e.f;
  }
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
  /**
   * Units of one suite run with n of its workers at once (one run: pool its batches at the same n).
   * Teaches f(n) from the units already known, then stores each unit at the anchor.
   * stretch: false for a unit that should not teach f(n) (its batch was too crowded to correct well).
   * solo: the units' batches ran alone, start to end; their f(n) outranks one from crowded runs, and
   * (when warm) they teach the solo durations.
   */
  observeUnits(suite: string, n: number, units: { path: string; ms: number; failed: boolean; stretch?: boolean }[], cold = false, solo = false) {
    const st = ((this.data.stretch ??= {})[suite] ??= { anchor: n, f: {} });
    if (n !== st.anchor) {
      // a unit learned from cold runs says little to a warm one
      const ratios = units.flatMap((x) => {
        const base = this.data.units[unitId({ suite, path: x.path })];
        return base && !x.failed && x.stretch !== false && base.ms > 0 && (cold || !base.cold) ? [x.ms / base.ms] : [];
      });
      if (ratios.length) observeFactor(st.f, String(n), median(ratios), cold, solo);
    }
    const f = this.stretchAt(suite, n);
    for (const x of units) {
      this.observeUnit({ suite, path: x.path }, x.ms / f, x.failed, cold);
      const s = this.data.units[unitId({ suite, path: x.path })];
      if (solo && !cold && !x.failed) s.solo = s.solo === undefined ? x.ms / f : ALPHA * (x.ms / f) + (1 - ALPHA) * s.solo;
    }
  }
  /** f(n) for the suite: 1 at the anchor, linear between the n seen, flat beyond them, 1 if none */
  stretchAt(suite: string, n: number): number {
    const st = this.data.stretch?.[suite];
    if (!st) return 1;
    return interpolate([[st.anchor, 1], ...Object.entries(st.f).map(([x, v]) => [Number(x), v.f] as const)], n);
  }
  /**
   * Units of a crowded batch, with n of the suite's workers at once, after the plain contention
   * correction: the median of their time over solo * f(n), where they have a solo duration.
   */
  soloRatio(suite: string, n: number, units: { path: string; ms: number; failed: boolean }[]): number | undefined {
    const f = this.stretchAt(suite, n);
    const xs = units.flatMap((x) => {
      const solo = this.data.units[unitId({ suite, path: x.path })]?.solo;
      return solo && !x.failed ? [x.ms / (solo * f)] : [];
    });
    return xs.length ? median(xs) : undefined;
  }
  /** A crowded batch at rate r whose units took rho times as long as alone after the plain correction (soloRatio). */
  observeCrowd(suite: string, n: number, r: number, rho: number) {
    if (!(r > 0 && r < 1 && rho > 0)) return;
    const c = (((this.data.crowd ??= {})[suite] ??= {})[String(n)] ??= { obs: [] });
    c.obs.push({ r, rho });
    if (c.obs.length > MAX_OBS) c.obs.shift();
    const g = fitCrowd(c.obs);
    if (g === undefined) delete c.g;
    else c.g = g;
  }
  /** g(n) for the suite: linear between the n fitted, flat beyond them, 1 if none */
  crowdAt(suite: string, n: number): number {
    const pts = Object.entries(this.data.crowd?.[suite] ?? {}).flatMap(([x, c]) => (c.g === undefined ? [] : [[Number(x), c.g] as const]));
    return pts.length ? interpolate(pts, n) : 1;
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

  /** flat: ignore the stretch f(k), as the planner did before it was learned (for comparison) */
  estimates(config: Config, variant: (suite: string) => string, bPrior: (suite: string) => number, flat = false): Estimates {
    const suiteAdapter = new Map(config.suites.map((s) => [s.name, s.adapter]));
    const serviceKind = new Map(config.services.map((s) => [s.name, s.kind]));
    // A unit never seen gets the median of its suite's known units (new files look like old ones).
    const medianMs = new Map<string, number>();
    for (const s of config.suites) {
      const xs = Object.entries(this.data.units)
        .filter(([k]) => k.startsWith(`${s.name}:`))
        .map(([, v]) => v.ms)
        .sort((a, b) => a - b);
      medianMs.set(s.name, xs.length ? xs[Math.floor(xs.length / 2)] : UNIT_PRIOR);
    }
    const ov = (suite: string) => this.data.overhead[variant(suite)];
    return {
      // the per-unit overhead b is fitted on the residual against n / k already, so it is not stretched
      unitMs: (u, k) => (this.data.units[unitId(u)]?.ms ?? medianMs.get(u.suite) ?? UNIT_PRIOR) * (flat ? 1 : this.stretchAt(u.suite, k)) + (ov(u.suite)?.b ?? bPrior(u.suite)),
      stretch: (suite, n) => (flat ? 1 : this.stretchAt(suite, n)),
      crowd: (suite, n) => this.crowdAt(suite, n),
      overheadMs: (suite) => ov(suite)?.a ?? OVERHEAD_PRIOR[suiteAdapter.get(suite)!] ?? 1000,
      serviceStartMs: (name) => this.data.services[name]?.ms ?? SERVICE_PRIOR[serviceKind.get(name) ?? 'command'] ?? 1000,
      // unknown: one core per worker, the assumption the planner made before weights were learned
      cpuWeight: (suite) => this.data.weights?.[variant(suite)]?.w ?? 1,
    };
  }
}

// What a job takes on its runner, from the history of emulated runs:
//   job = local setup (checkout, setup-node, cache, npm ci) + a + list_w(d_u + b)
// d_u: the test file's time (EWMA over runs); w: vitest's workers; files go to the first free
// worker in vitest's order (no cached results on a fresh runner: larger files first);
// a, b: vitest's start-up and per-file cost, fitted per (cores, workers) from what is left.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { QueueParams } from './dynamic.ts';
import type { EmulatedRun, RaceRun } from './emulator.ts';
import type { QueueEvent } from './queue.ts';
import type { CloudModel, JobSpec } from './model.ts';
import { defaultWorkers, runnerOf } from './model.ts';
import { STEP } from './workflow.ts';

const ALPHA = 0.5;

export interface Fixture {
  files: string[];
  size: Map<string, number>;
}

export function loadFixture(repo: string): Fixture {
  const units = JSON.parse(readFileSync(join(repo, 'units.json'), 'utf8')) as { path: string }[];
  const files = units.map((u) => u.path).sort();
  return { files, size: new Map(files.map((f) => [f, statSync(join(repo, f)).size])) };
}

/** vitest's --shard: files sorted by the sha1 of their path from the root, then sliced by count */
export function vitestShard(files: string[], index: number, count: number): string[] {
  const base = Math.floor(files.length / count);
  const rem = files.length % count;
  const [start, end] = rem >= index ? [(base + 1) * (index - 1), (base + 1) * index] : [rem * (base + 1) + (index - rem - 1) * base, rem * (base + 1) + (index - rem) * base];
  return files
    .map((f) => ({ f, h: createHash('sha1').update(`/${f}`).digest('hex') }))
    .sort((a, b) => (a.h < b.h ? -1 : a.h > b.h ? 1 : 0))
    .slice(start, end)
    .map((x) => x.f);
}

/** vitest's order on a fresh runner (no cached results): larger files first, then as found */
export const vitestOrder = (fx: Fixture, files: string[]) => [...files].sort((a, b) => fx.size.get(b)! - fx.size.get(a)! || (a < b ? -1 : 1));

/** files in order, each to the worker that frees first */
export function listMakespan(ds: number[], workers: number): number {
  const w = Array(Math.max(1, workers)).fill(0);
  for (const d of ds) {
    let i = 0;
    for (let j = 1; j < w.length; j++) if (w[j] < w[i]) i = j;
    w[i] += d;
  }
  return Math.max(...w);
}

export const filesOf = (fx: Fixture, j: JobSpec) => (j.shard ? vitestShard(fx.files, j.shard.index, j.shard.count) : j.files);

interface Fit {
  obs: { n: number; w: number; r: number }[];
}

/** what the queue jobs of the races showed (see dynamic.ts for what each is) */
interface QueueObs {
  check: number[];
  pre: Map<number, number[]>;
  /** file and its claim-to-next-claim time on a lane */
  file: { path: string; ms: number }[];
  skip: number[];
  tail: number[];
  /** the last result to the commit status (posted by its lane) */
  status: number[];
  /** the watchdog job's start to the status it posted */
  watchdog: number[];
}

/** the test step of a job (named in newer runs, the 5th in the first ones) */
const testStep = (j: EmulatedRun['jobs'][number]) => j.steps.find((s) => s.id === `${j.id}/${STEP.test}` || s.id === `${j.id}/step_5`);

/** the order a queue plan hands out files in: longest first by the history */
export const queueOrder = (fx: Fixture, h: History) => [...fx.files].sort((a, b) => h.unitMs(b) - h.unitMs(a) || (a < b ? -1 : 1));

export class History {
  units = new Map<string, number>();
  setup = new Map<number, number[]>();
  fits = new Map<string, Fit>();
  /** actrun's own time per job (process wall minus its steps) */
  actrun: number[] = [];
  queue: QueueObs = { check: [], pre: new Map(), file: [], skip: [], tail: [], status: [], watchdog: [] };

  observe(run: EmulatedRun | RaceRun, fx: Fixture) {
    for (const j of run.jobs) if (j.ok && !('cancelled' in j && j.cancelled)) this.actrun.push(j.wallMs - j.steps.reduce((a, s) => a + s.ms, 0));
    if ('events' in run && run.events) this.observeQueue(run);
    for (const j of run.jobs) {
      if (!j.ok || j.queue) continue;
      for (const u of j.units) {
        const old = this.units.get(u.path);
        this.units.set(u.path, old === undefined ? u.ms : ALPHA * u.ms + (1 - ALPHA) * old);
      }
    }
    // after the units, so that the residual uses this run's durations too
    for (const j of run.jobs) {
      if (!j.ok || j.queue) continue;
      const test = testStep(j)!;
      const setup = j.steps.filter((s) => s !== test && s.id !== `${j.id}/${STEP.setup}`).reduce((a, s) => a + s.ms, 0);
      this.setup.set(j.cores, [...(this.setup.get(j.cores) ?? []), setup]);
      const w = (j as { workers?: number }).workers ?? run.plan.jobs.find((p) => p.id === j.id)!.workers ?? defaultWorkers(j.cores);
      const files = vitestOrder(fx, j.units.map((u) => u.path));
      const r = test.ms - listMakespan(files.map((f) => this.unitMs(f)), w);
      const key = `${j.cores}:${w}`;
      const fit = this.fits.get(key) ?? { obs: [] };
      fit.obs.push({ n: files.length, w, r });
      this.fits.set(key, fit);
    }
  }

  private observeQueue(run: RaceRun) {
    const ev = run.events!;
    const last = ev.find((e) => e.kind === 'last');
    if (last && run.statusMs !== undefined && (run.statusBy ?? 'lane') === 'lane') this.queue.status.push(run.statusMs - last.t);
    const wd = run.watchdog;
    if (wd?.spawnMs !== undefined && run.statusBy === 'watchdog') this.queue.watchdog.push(run.statusMs! - wd.spawnMs);
    for (const j of run.jobs) {
      // a job the cancellation stopped did not end on its own
      if (!j.queue || !j.ok || j.cancelled || j.crashed || j.spawnMs === null) continue;
      const spawnMs = j.spawnMs;
      const mine = ev.filter((e) => e.job === j.id);
      const check = mine.find((e) => e.kind === 'left');
      if (check) this.queue.check.push(check.t - spawnMs);
      if (j.skipped) {
        this.queue.skip.push(j.endMs - spawnMs);
        continue;
      }
      // a claim's t is when it was answered, asked when it was asked (if it waited); "ask again" answers aside
      const claims = mine.filter((e) => e.kind === 'claim' && !e.wait);
      const asked = (c: QueueEvent) => c.asked ?? c.t;
      const lanes = [...new Set(claims.map((c) => c.lane))];
      const pre = this.queue.pre.get(j.cores) ?? [];
      let last = 0;
      for (const l of lanes) {
        const cs = claims.filter((c) => c.lane === l).sort((a, b) => a.t - b.t);
        pre.push(asked(cs[0]) - spawnMs - j.delay.setupMs);
        for (let k = 0; k + 1 < cs.length; k++) if (cs[k].file) this.queue.file.push({ path: cs[k].file!, ms: asked(cs[k + 1]) - cs[k].t });
        last = Math.max(last, cs[cs.length - 1].t);
      }
      this.queue.pre.set(j.cores, pre);
      this.queue.tail.push(j.endMs - last);
    }
  }

  /** the queue jobs' parameters (defaults before any race) */
  queueParams(offset: 'emulation' | 'cloud'): QueueParams {
    const mean = (xs: number[], d: number) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : d);
    const q = this.queue;
    const pre = (cores: number) => {
      const xs = q.pre.get(cores) ?? [...q.pre.entries()].sort((a, b) => Math.abs(a[0] - cores) - Math.abs(b[0] - cores))[0]?.[1] ?? [];
      return mean(xs, this.setupMs(cores) + 1500);
    };
    return {
      checkMs: mean(q.check, 300),
      preMs: pre,
      fileMs: mean(q.file.map((f) => f.ms - this.unitMs(f.path)), 100),
      skipMs: mean(q.skip, 600),
      tailMs: mean(q.tail, 500),
      statusMs: mean(q.status, 100),
      watchdogMs: mean(q.watchdog, 3000),
      offsetMs: offset === 'cloud' ? this.actrunMs() : 0,
    };
  }

  actrunMs(): number {
    return this.actrun.length ? this.actrun.reduce((a, b) => a + b, 0) / this.actrun.length : 500;
  }

  unitMs(path: string): number {
    const v = this.units.get(path);
    if (v !== undefined) return v;
    const all = [...this.units.values()].sort((a, b) => a - b);
    return all.length ? all[all.length >> 1] : 1000;
  }

  setupMs(cores: number): number {
    const xs = this.setup.get(cores) ?? [...this.setup.values()].flat();
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 2000;
  }

  /** a + b * n / w by least squares on this (cores, workers); falls back to the nearest cores */
  overhead(cores: number, w: number): { a: number; b: number } {
    let fit = this.fits.get(`${cores}:${w}`);
    if (!fit) {
      const keys = [...this.fits.keys()].sort((x, y) => Math.abs(Number(x.split(':')[0]) - cores) - Math.abs(Number(y.split(':')[0]) - cores));
      fit = keys.length ? this.fits.get(keys[0]) : undefined;
    }
    if (!fit || !fit.obs.length) return { a: 1500, b: 0 };
    const xs = fit.obs.map((o) => o.n / o.w);
    const ys = fit.obs.map((o) => o.r);
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
    if (sxx < 1e-9) return { a: Math.max(0, my), b: 0 };
    const b = Math.max(0, xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / sxx);
    return { a: Math.max(0, my - b * mx), b };
  }

  /** a job's time on its runner (static jobs) */
  jobMs(j: JobSpec, cloud: CloudModel, fx: Fixture): number {
    if (j.queue) throw new Error(`${j.id}: a queue job's time depends on the other jobs (dynamic.ts)`);
    const cores = runnerOf(cloud, j.runner).cores;
    const w = j.workers ?? defaultWorkers(cores);
    const files = vitestOrder(fx, filesOf(fx, j));
    const { a, b } = this.overhead(cores, w);
    return this.setupMs(cores) + a + listMakespan(files.map((f) => this.unitMs(f) + b), w);
  }
}

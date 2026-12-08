// What a job takes on its runner, from the history of emulated runs:
//   job = local setup (checkout, setup-node, cache, npm ci) + a + list_w(d_u + b)
// d_u: the test file's time (EWMA over runs); w: vitest's workers; files go to the first free
// worker in vitest's order (no cached results on a fresh runner: larger files first);
// a, b: vitest's start-up and per-file cost, fitted per (cores, workers) from what is left.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { EmulatedRun } from './emulator.ts';
import type { CloudModel, JobSpec } from './model.ts';
import { defaultWorkers, runnerOf } from './model.ts';
import { TEST_STEP } from './workflow.ts';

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

export class History {
  units = new Map<string, number>();
  setup = new Map<number, number[]>();
  fits = new Map<string, Fit>();

  observe(run: EmulatedRun, fx: Fixture) {
    for (const j of run.jobs) {
      if (!j.ok) continue;
      for (const u of j.units) {
        const old = this.units.get(u.path);
        this.units.set(u.path, old === undefined ? u.ms : ALPHA * u.ms + (1 - ALPHA) * old);
      }
    }
    // after the units, so that the residual uses this run's durations too
    for (const j of run.jobs) {
      if (!j.ok) continue;
      const test = j.steps.find((s) => s.id === `${j.id}/step_${TEST_STEP}`)!;
      const setup = j.steps.filter((s) => s !== test).reduce((a, s) => a + s.ms, 0);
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

  /** a job's time on its runner */
  jobMs(j: JobSpec, cloud: CloudModel, fx: Fixture): number {
    const cores = runnerOf(cloud, j.runner).cores;
    const w = j.workers ?? defaultWorkers(cores);
    const files = vitestOrder(fx, filesOf(fx, j));
    const { a, b } = this.overhead(cores, w);
    return this.setupMs(cores) + a + listMakespan(files.map((f) => this.unitMs(f) + b), w);
  }
}

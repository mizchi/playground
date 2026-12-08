import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloudRun } from '../src/cloud.ts';
import { simulateQueue } from '../src/dynamic.ts';
import type { QueueParams } from '../src/dynamic.ts';
import { defaultCloud } from '../src/model.ts';
import type { CloudModel, Plan } from '../src/model.ts';
import { buildPlan } from '../src/planner.ts';
import { History, listMakespan, vitestShard } from '../src/predict.ts';
import type { Fixture } from '../src/predict.ts';
import { rng } from '../src/random.ts';

const fixed = (): CloudModel => {
  const c = defaultCloud();
  for (const r of c.runners) {
    c.queue[r.label] = { medianMs: 10_000, sigma: 0 };
    c.setup[r.label] = { medianMs: 20_000, sigma: 0 };
  }
  return c;
};
const plan = (n: number, runner = 'linux-2c'): Plan => ({ name: 'p', jobs: Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}`, runner, files: [] })) });

test('a job is billed from its start, setup included, rounded up to the minute', () => {
  const r = cloudRun(plan(1), fixed(), () => 41_000, rng(1));
  assert.equal(r.makespanMs, 10_000 + 20_000 + 41_000);
  assert.equal(r.billedMin, 2); // 61s
  assert.equal(r.cost, 4); // 2-core rate 2
});

test('jobs past the concurrency limit wait for a slot, then for a runner', () => {
  const c = fixed();
  c.concurrency = 2;
  const r = cloudRun(plan(3), c, (id) => (id === 't1' ? 30_000 : 60_000), rng(1));
  assert.deepEqual(r.jobs.map((j) => j.endMs), [60_000, 90_000, 150_000]); // t3 takes t1's slot at 60s, then waits 10s and sets up 20s
});

test("vitest's shard covers every file once", () => {
  const files = Array.from({ length: 13 }, (_, i) => `tests/a/t${i}.test.ts`);
  const parts = [1, 2, 3, 4].map((i) => vitestShard(files, i, 4));
  assert.deepEqual(parts.map((p) => p.length), [4, 3, 3, 3]);
  assert.deepEqual(parts.flat().sort(), [...files].sort());
});

test('list scheduling puts each file on the first free worker', () => {
  assert.equal(listMakespan([5, 1, 1, 1, 1, 1], 2), 5);
  assert.equal(listMakespan([1, 1, 1, 1, 1, 5], 2), 7);
  assert.equal(listMakespan([3, 3], 0), 6); // at least one worker
});

test('lpt splits by the history, longest first', () => {
  const files = ['a', 'b', 'c', 'd', 'e'];
  const fx: Fixture = { files, size: new Map(files.map((f) => [f, 1])) };
  const h = new History();
  for (const [f, ms] of [['a', 50], ['b', 40], ['c', 30], ['d', 20], ['e', 10]] as const) h.units.set(f, ms);
  const p = buildPlan({ split: 'lpt', runner: 'linux-2c', jobs: 2 }, fx, h);
  assert.deepEqual(p.jobs.map((j) => j.files), [['a', 'd', 'e'], ['b', 'c']]);
  const name = buildPlan({ split: 'name', runner: 'linux-2c', jobs: 2 }, fx, h);
  assert.deepEqual(name.jobs.map((j) => j.files), [['a', 'b', 'c'], ['d', 'e']]);
});

test('queue jobs take the next file when a lane is free; a job that finds the queue empty skips', () => {
  const c = fixed();
  const plan: Plan = { name: 'q', jobs: ['t1', 't2', 't3'].map((id) => ({ id, runner: 'linux-1c', files: [], queue: true })) };
  const p: QueueParams = { checkMs: 0, preMs: () => 0, fileMs: 0, skipMs: 500, tailMs: 0, offsetMs: 0 };
  const ms: Record<string, number> = { a: 4000, b: 3000, c: 2000, d: 1000 };
  // t1 starts at 0, t2 at 2s, t3 at 20s (after everything is handed out)
  const sim = simulateQueue(plan, c, [0, 2000, 20_000].map((q) => ({ queueMs: q, setupMs: 0 })), ['a', 'b', 'c', 'd'], (f) => ms[f], p);
  assert.deepEqual(sim.jobs.map((j) => j.files), [['a', 'c'], ['b', 'd'], []]); // t1: a 0-4, c 4-6; t2: b 2-5, d 5-6
  assert.deepEqual(sim.jobs.map((j) => j.endMs), [6000, 6000, 20_500]);
  assert.equal(sim.jobs[2].skipped, true);
  assert.equal(sim.testsDoneMs, 6000);
  assert.equal(sim.makespanMs, 20_500); // the run still waits for the late job
  assert.equal(sim.cost, 3); // every job bills at least a minute
});

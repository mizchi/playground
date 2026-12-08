import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloudRun } from '../src/cloud.ts';
import { simulateQueue } from '../src/dynamic.ts';
import type { QueueParams } from '../src/dynamic.ts';
import { defaultCloud } from '../src/model.ts';
import type { CloudModel, Plan } from '../src/model.ts';
import { buildPlan, parseShape } from '../src/planner.ts';
import { startCoordinator } from '../src/queue.ts';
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
  const p: QueueParams = { checkMs: 0, preMs: () => 0, fileMs: 0, skipMs: 500, tailMs: 0, statusMs: 0, offsetMs: 0 };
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

test('a status reports when the last file is done; a cancel drops the jobs still queued and stops the running ones', () => {
  const c = { ...fixed(), cancelMs: 1000 };
  const p: QueueParams = { checkMs: 0, preMs: () => 0, fileMs: 0, skipMs: 500, tailMs: 0, statusMs: 0, offsetMs: 0 };
  const ms: Record<string, number> = { a: 4000, b: 3000, c: 2000, d: 1000 };
  const jobs = ['t1', 't2', 't3'].map((id) => ({ id, runner: 'linux-1c', files: [], queue: true }));
  const sim = (report: Plan['report'], late: number) => simulateQueue({ name: 'q', jobs, report }, c, [0, 2000, late].map((q) => ({ queueMs: q, setupMs: 0 })), ['a', 'b', 'c', 'd'], (f) => ms[f], p);
  // the files are done at 6s either way
  const status = sim('status', 20_000);
  assert.equal(status.statusMs, 6000);
  assert.equal(status.resultMs, 6000);
  assert.equal(status.makespanMs, 20_500); // the run itself still waits for t3
  assert.equal(status.cost, 3);
  // cancelled at 7s: t3 (picked up at 20s) is dropped and not billed
  const queued = sim('cancel', 20_000);
  assert.deepEqual(queued.jobs.map((j) => j.cancelled), [undefined, undefined, 'queued']);
  assert.equal(queued.makespanMs, 7000);
  assert.equal(queued.cost, 2);
  // t3 picked up at 6.8s would skip at 7.3s; the cancel stops it at 7s, billed
  const running = sim('cancel', 6800);
  assert.deepEqual(running.jobs.map((j) => j.cancelled), [undefined, undefined, 'running']);
  assert.equal(running.jobs[2].endMs, 7000);
  assert.equal(running.cost, 3);
  // without a report the result is the run's end
  assert.equal(sim(undefined, 20_000).resultMs, 20_500);
});

test('plan names carry the report; only queue plans have one', () => {
  assert.deepEqual(parseShape('queue-linux-1c-x4-cancel'), { split: 'queue', runner: 'linux-1c', jobs: 4, workers: undefined, report: 'cancel' });
  assert.equal(parseShape('lpt-linux-2c-x2-w2').report, undefined);
  assert.throws(() => parseShape('lpt-linux-2c-x2-status'));
});

test('the coordinator tells the lane that brings the last first result, with the failures', async () => {
  const q = await startCoordinator(['a', 'b']);
  const post = (path: string, body: object) => fetch(q.url + path, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
  try {
    assert.equal(await post('/left?job=t1', {}), 2);
    assert.deepEqual(await post('/claim', { job: 't1', lane: 0 }), { file: 'a' });
    assert.deepEqual(await post('/claim', { job: 't1', lane: 1 }), { file: 'b' });
    assert.deepEqual(await post('/claim', { job: 't1', lane: 0 }), { file: null });
    assert.deepEqual(await post('/done', { job: 't1', lane: 1, file: 'b', ok: false }), {});
    assert.deepEqual(await post('/done', { job: 't1', lane: 0, file: 'a', ok: true }), { last: true, total: 2, failed: 1 });
    // a repeated result (a retried job) does not report again
    assert.deepEqual(await post('/done', { job: 't2', lane: 0, file: 'a', ok: true }), {});
    assert.equal(q.events.filter((e) => e.kind === 'last').length, 1);
  } finally {
    await q.close();
  }
});

test('under a lease, a lost runner\'s file comes back and a waiting lane takes it; without one, no status comes', () => {
  const c = fixed();
  const p: QueueParams = { checkMs: 0, preMs: () => 0, fileMs: 0, skipMs: 500, tailMs: 0, statusMs: 0, offsetMs: 0 };
  const ms: Record<string, number> = { a: 4000, b: 3000, c: 2000, d: 1000 };
  const jobs = ['t1', 't2'].map((id) => ({ id, runner: 'linux-1c', files: [], queue: true }));
  const sim = (leaseMs?: number) => simulateQueue({ name: 'q', jobs, report: 'status', leaseMs }, c, [0, 0].map((q) => ({ queueMs: q, setupMs: 0 })), ['a', 'b', 'c', 'd'], (f) => ms[f], p, { job: 0, atMs: 1000 });
  // t1 takes a and is lost at 1s; t2 runs b, c, d by 6s, then waits; a comes back at
  // 1s - beat/2 (1s) + 10s + tick/2 = 10.125s, and t2 runs it to 14.125s
  const leased = sim(10_000);
  assert.equal(leased.jobs[0].crashed, true);
  assert.equal(leased.jobs[0].endMs, 1000);
  assert.deepEqual(leased.jobs[1].files, ['b', 'c', 'd', 'a']);
  assert.equal(leased.statusMs, 14_125);
  assert.equal(leased.complete, true);
  const bare = sim(undefined);
  assert.equal(bare.complete, false);
  assert.equal(bare.resultMs, Infinity);
  assert.equal(bare.jobs[1].endMs, 6000); // t2 ends when the queue is empty
});

test('under a lease, a lane that finds the queue empty waits for the files still out', () => {
  const c = fixed();
  const p: QueueParams = { checkMs: 0, preMs: () => 0, fileMs: 0, skipMs: 500, tailMs: 0, statusMs: 0, offsetMs: 0 };
  const jobs = ['t1', 't2'].map((id) => ({ id, runner: 'linux-1c', files: [], queue: true }));
  const sim = (leaseMs?: number) => simulateQueue({ name: 'q', jobs, leaseMs }, c, [0, 0].map((q) => ({ queueMs: q, setupMs: 0 })), ['a', 'b'], (f) => (f === 'a' ? 4000 : 3000), p);
  assert.deepEqual(sim(undefined).jobs.map((j) => j.endMs), [4000, 3000]);
  assert.deepEqual(sim(10_000).jobs.map((j) => j.endMs), [4000, 4000]);
});

test('the coordinator takes back the files of a job it has not heard from, and counts the first result', async () => {
  const q = await startCoordinator(['a', 'b'], { leaseMs: 300 });
  const post = (path: string, body: object) => fetch(q.url + path, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
  try {
    assert.deepEqual(await post('/claim', { job: 't1', lane: 0 }), { file: 'a' });
    assert.deepEqual(await post('/claim', { job: 't2', lane: 0 }), { file: 'b' });
    // both files are out and no lane waits: a new job should come and stand by
    assert.equal(await post('/left?job=t3', {}), 2);
    assert.deepEqual(await post('/done', { job: 't2', lane: 0, file: 'b', ok: true }), {});
    // t2 waits; t1 is silent, so a comes back to t2 after the lease
    const t = performance.now();
    assert.deepEqual(await post('/claim', { job: 't2', lane: 0 }), { file: 'a' });
    assert.ok(performance.now() - t >= 250);
    assert.deepEqual(await post('/done', { job: 't2', lane: 0, file: 'a', ok: true }), { last: true, total: 2, failed: 0 });
    // t1 was alive after all: its result is a duplicate
    assert.deepEqual(await post('/done', { job: 't1', lane: 0, file: 'a', ok: false }), {});
    assert.equal(q.events.filter((e) => e.kind === 'done' && e.dup).length, 1);
    assert.deepEqual(await post('/claim', { job: 't1', lane: 0 }), { file: null });
  } finally {
    await q.close();
  }
});

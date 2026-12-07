import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Config, Estimates, Unit } from '../src/model.ts';
import { unitId } from '../src/model.ts';
import { listSchedule, lowerBound, lptMakespan, makeBatches, makespan, planOptimized, planParallel, planSequential, simulate } from '../src/planner.ts';
import type { PlanContext } from '../src/planner.ts';

function ctxOf(config: Config, durations: Record<string, number[]>, overhead: Record<string, number>, services: Record<string, number> = {}): PlanContext {
  const units = new Map<string, Unit[]>();
  const ms = new Map<string, number>();
  for (const [suite, ds] of Object.entries(durations)) {
    units.set(suite, ds.map((d, i) => {
      const u = { suite, path: `f${i}` };
      ms.set(unitId(u), d);
      return u;
    }));
  }
  const est: Estimates = {
    unitMs: (u) => ms.get(unitId(u))!,
    overheadMs: (s) => overhead[s] ?? 0,
    serviceStartMs: (s) => services[s] ?? 0,
  };
  return { config, units, est };
}

test('LPT is within 4/3 of optimal on the classic bad instance', () => {
  // optimum is 9 ({5,4} / {3,3,3}); LPT gives 10
  assert.equal(lptMakespan([5, 4, 3, 3, 3], 2), 10);
  assert.ok(10 <= (4 / 3 - 1 / 6) * 9);
});

test('a sequential runner is split into batches when cores are idle', () => {
  const config: Config = { cores: 4, services: [], suites: [{ name: 'py', adapter: 'pytest', cwd: '.', maxWorkers: 1 }] };
  const ctx = ctxOf(config, { py: Array(8).fill(1000) }, { py: 100 });
  assert.equal(planSequential(ctx).estMakespanMs, 8100);
  const opt = planOptimized(ctx);
  assert.equal(opt.search.shapes.py.m, 4);
  assert.equal(opt.estMakespanMs, 2100);
  assert.equal(opt.lowerBound.ms, 2100); // O + 8000/4: provably optimal here
});

test('on a makespan tie the shape with less core-time wins', () => {
  const config: Config = { cores: 4, services: [], suites: [{ name: 'u', adapter: 'vitest', cwd: '.' }] };
  // the 1000ms file bounds the makespan at 1200 whatever we do; k=4 would waste cores
  const ctx = ctxOf(config, { u: [1000, 100, 100, 100] }, { u: 200 });
  const opt = planOptimized(ctx);
  assert.equal(opt.estMakespanMs, 1200);
  assert.deepEqual(opt.search.shapes.u, { m: 2, k: 1 }); // {1000} and {100,100,100}: 1200 + 500 core-ms
});

test('a suite waits for its service (release time)', () => {
  const config: Config = {
    cores: 2,
    services: [{ name: 'browser', kind: 'browser' }],
    suites: [{ name: 'pw', adapter: 'playwright', cwd: '.', services: ['browser'] }],
  };
  const ctx = ctxOf(config, { pw: [100, 100] }, { pw: 0 }, { browser: 700 });
  const s = listSchedule(ctx, makeBatches(ctx, config.suites[0], { m: 1, k: 2 }));
  assert.equal(s[0].startMs, 700);
  assert.equal(makespan(s), 800);
  assert.equal(lowerBound(ctx).ms, 800);
});

test('a per-worker resource caps concurrency across suites', () => {
  const config: Config = {
    cores: 8,
    services: [],
    resources: [{ name: 'model-api', capacity: 2 }],
    suites: [
      { name: 'a', adapter: 'e2e', cwd: '.', resources: { 'model-api': 'per-worker' } },
      { name: 'b', adapter: 'e2e', cwd: '.', resources: { 'model-api': 'per-worker' } },
    ],
  };
  const ctx = ctxOf(config, { a: Array(4).fill(1000), b: Array(4).fill(1000) }, {});
  const opt = planOptimized(ctx);
  // at any time at most 2 workers may hold the API
  for (const x of opt.schedule) {
    const overlapping = opt.schedule.filter((y) => y.startMs < x.endMs && x.startMs < y.endMs);
    const held = overlapping.reduce((n, y) => n + y.batch.workers, 0);
    assert.ok(held <= 2, `held ${held}`);
  }
  assert.equal(opt.estMakespanMs, 4000);
  // 8 unit-seconds through a capacity of 2: the bound sees the resource, not just the 8 cores
  assert.equal(opt.lowerBound.ms, 4000);
  assert.equal(opt.lowerBound.binding, 'resource');
});

test('a per-batch resource of capacity 1 serialises the suite, and the bound knows it', () => {
  const config: Config = {
    cores: 4,
    services: [],
    resources: [{ name: 'postgres', capacity: 1 }],
    suites: [{ name: 'int', adapter: 'pytest', cwd: '.', maxWorkers: 1, resources: { postgres: 'per-batch' } }],
  };
  const ctx = ctxOf(config, { int: Array(4).fill(1000) }, { int: 100 });
  const opt = planOptimized(ctx);
  assert.equal(opt.estMakespanMs, 4100); // splitting only pays O again: one database, one batch at a time
  assert.equal(opt.lowerBound.ms, 4100);
});

test('optimized never loses to the naive strategies and respects the lower bound', () => {
  const config: Config = {
    cores: 4,
    services: [{ name: 'browser', kind: 'browser' }],
    suites: [
      { name: 'unit', adapter: 'vitest', cwd: '.', defaultWorkers: 3 },
      { name: 'pw', adapter: 'playwright', cwd: '.', services: ['browser'], defaultWorkers: 2 },
      { name: 'py', adapter: 'pytest', cwd: '.', maxWorkers: 1 },
    ],
  };
  const zipf = (n: number, top: number) => Array.from({ length: n }, (_, i) => Math.round(top / (i + 1)));
  const ctx = ctxOf(config, { unit: zipf(30, 2000), pw: zipf(10, 2500), py: zipf(12, 3000) }, { unit: 800, pw: 1500, py: 300 }, { browser: 400 });
  const opt = planOptimized(ctx);
  assert.ok(opt.estMakespanMs <= planSequential(ctx).estMakespanMs);
  assert.ok(opt.estMakespanMs <= planParallel(ctx).estMakespanMs + 1);
  assert.ok(opt.estMakespanMs >= opt.lowerBound.ms - 1e-6);
});

test('oversubscription slows a rigid job on the critical path; admission control avoids it', () => {
  const config: Config = {
    cores: 2,
    services: [],
    suites: [
      { name: 'long', adapter: 'pytest', cwd: '.', maxWorkers: 1, splittable: false },
      { name: 'short', adapter: 'pytest', cwd: '.', maxWorkers: 1 },
    ],
  };
  const ctx = ctxOf(config, { long: [10_000], short: [1000, 1000, 1000] }, {});
  const batches = [
    ...makeBatches(ctx, config.suites[0], { m: 1, k: 1 }),
    ...makeBatches(ctx, config.suites[1], { m: 3, k: 1 }),
  ];
  // rigid: long gets a core of its own from t=0
  assert.equal(makespan(simulate(ctx, batches, 'lpt', 2)), 10_000);
  // everything at once: 4 jobs share 2 cores, long only gets half a core for 2s
  assert.equal(makespan(simulate(ctx, batches, 'lpt', Infinity)), 11_000);
  const opt = planOptimized(ctx, { admitFactors: [1, Infinity] });
  assert.equal(opt.estMakespanMs, 10_000);
});

test('admission above the core count helps when rigid shapes leave cores idle', () => {
  const config: Config = { cores: 4, services: [], suites: [{ name: 'a', adapter: 'vitest', cwd: '.', maxWorkers: 3, splittable: false }, { name: 'b', adapter: 'vitest', cwd: '.', maxWorkers: 3, splittable: false }] };
  const ctx = ctxOf(config, { a: [3000, 3000, 3000], b: [3000, 3000, 3000] }, {});
  const batches = [...makeBatches(ctx, config.suites[0], { m: 1, k: 3 }), ...makeBatches(ctx, config.suites[1], { m: 1, k: 3 })];
  // two k=3 batches do not fit in 4 cores side by side: 6s rigid, 4.5s shared
  assert.equal(makespan(simulate(ctx, batches, 'lpt', 4)), 6000);
  assert.equal(makespan(simulate(ctx, batches, 'lpt', Infinity)), 4500);
});

test('contention correction: a batch that shared the cores learns its standalone time', async () => {
  const { contentionRates } = await import('../src/executor.ts');
  const mk = (workers: number, startMs: number, endMs: number) => ({ batch: { id: 'x', suite: 's', units: [], workers, estMs: 0 }, startMs, endMs, code: 0, units: [], residualMs: 0 });
  const a = mk(2, 0, 4000); // alone for 2s, then shares 2 cores with b (demand 4) for 2s
  const b = mk(2, 2000, 4000);
  const r = contentionRates([a, b], 2);
  assert.equal(r.get(a), 0.75);
  assert.equal(r.get(b), 0.5);
});

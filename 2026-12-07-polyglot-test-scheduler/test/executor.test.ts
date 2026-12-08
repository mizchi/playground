import { test } from 'node:test';
import assert from 'node:assert/strict';
import { concurrentWorkers, ranAlone } from '../src/executor.ts';

test('a batch ran alone if no other batch ran at any time during its life', () => {
  // back to back (a sequential run), then two that overlap, then one after them
  const b = [
    { startMs: 0, endMs: 10 },
    { startMs: 10, endMs: 20 },
    { startMs: 20, endMs: 30 },
    { startMs: 25, endMs: 40 },
    { startMs: 40, endMs: 45 },
  ];
  assert.deepEqual(ranAlone(b), [true, true, false, false, true]);
});

test("a batch's concurrent workers are its k plus the suite's other workers, by overlap", () => {
  const b = (suite: string, workers: number, startMs: number, endMs: number) => ({ batch: { suite, workers }, startMs, endMs });
  const runs = [b('e2e', 1, 0, 10), b('e2e', 1, 0, 10), b('e2e', 1, 5, 10), b('playwright', 4, 0, 10), b('e2e', 2, 20, 30)];
  assert.equal(concurrentWorkers(runs, 0), 3); // 1 + 1 + 1 * 0.5 = 2.5, rounded
  assert.equal(concurrentWorkers(runs, 2), 3); // 1 + 1 + 1, Playwright does not count
  assert.equal(concurrentWorkers(runs, 4), 2); // alone: its k
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ranAlone } from '../src/executor.ts';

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

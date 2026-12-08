import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { History } from '../src/history.ts';

test('a weight observed under contention moves the estimate less', () => {
  const h = new History(join(tmpdir(), `pts-history-test-${process.pid}.json`));
  h.observeWeight('s', 1.0);
  h.observeWeight('s', 2.0); // full confidence: EWMA with weight 0.5
  assert.equal(h.data.weights!.s.w, 1.5);
  h.observeWeight('s', 2.5, 0.5); // half confidence: weight 0.25
  assert.equal(h.data.weights!.s.w, 1.75);
  assert.equal(h.data.weights!.s.n, 3);
});

test('a cold observation fills a gap but does not overwrite warm values; the first warm one replaces cold ones', () => {
  const h = new History(join(mkdtempSync(join(tmpdir(), 'pts-h-')), 'h.json'));
  const u = { suite: 's', path: 'a.test.ts' };
  h.observeUnit(u, 3000, false, true); // cold, nothing known: learned
  assert.equal(h.data.units['s:a.test.ts'].ms, 3000);
  h.observeUnit(u, 1000, false); // first warm: replaces
  assert.equal(h.data.units['s:a.test.ts'].ms, 1000);
  assert.equal(h.data.units['s:a.test.ts'].cold, undefined);
  h.observeUnit(u, 5000, true, true); // cold again: ignored, the failure still counts
  assert.equal(h.data.units['s:a.test.ts'].ms, 1000);
  assert.equal(h.data.units['s:a.test.ts'].fails, 1);
  h.observeUnit(u, 2000, false); // warm: EWMA
  assert.equal(h.data.units['s:a.test.ts'].ms, 1500);

  // overhead: the fit uses warm observations once there are any
  h.observeOverhead('s', 2700, 3, 2, 50, true); // x = 1.5, cold
  h.observeOverhead('s', 150, 1, 1, 50); // x = 1
  h.observeOverhead('s', 300, 2, 1, 50); // x = 2
  const o = h.data.overhead.s;
  assert.ok(Math.abs(o.a - 0) < 1e-9 && Math.abs(o.b - 150) < 1e-9, JSON.stringify(o));
});

test('the share a suite gets alone is an EWMA per variant, unknown until observed', () => {
  const h = new History(join(mkdtempSync(join(tmpdir(), 'pts-h-')), 'h.json'));
  assert.equal(h.aloneShare('go'), undefined);
  h.observeAloneShare('go', 0.8);
  h.observeAloneShare('go', 0.9);
  assert.ok(Math.abs(h.aloneShare('go')! - 0.85) < 1e-9);
});

test('a share alone learned from a batch that ran alone outranks one from a crowded run', () => {
  const h = new History(join(mkdtempSync(join(tmpdir(), 'pts-h-')), 'h.json'));
  h.observeAloneShare('vitest', 0.8); // crowded: fills the gap
  assert.equal(h.aloneShare('vitest', true), undefined);
  h.observeAloneShare('vitest', 0.96, true); // the first solo observation replaces it
  assert.equal(h.aloneShare('vitest'), 0.96);
  assert.equal(h.aloneShare('vitest', true), 0.96);
  h.observeAloneShare('vitest', 0.7); // crowded: does not overwrite a solo value
  assert.equal(h.aloneShare('vitest'), 0.96);
  h.observeAloneShare('vitest', 0.94, true); // solo ones average
  assert.ok(Math.abs(h.aloneShare('vitest')! - 0.95) < 1e-9);
});

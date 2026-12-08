import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { addSched, CLK_TCK, CpuSampler, cpuMsOfStat, cpuShare, ioStallMs, procAvailable, readWrappedCpuMs, statFields, windowSched, wrapForCpu } from '../src/cpu.ts';

test('stat fields survive a command name with spaces and parentheses', () => {
  const line = '4242 (node (worker) 1) S 4200 4242 4200 0 -1 4194560 100 0 0 0 150 50 30 20 20 0 1 0 1 1 1';
  const f = statFields(line);
  assert.equal(f[0], 'S');
  assert.equal(f[1], '4200'); // ppid
  // utime 150 + stime 50 + cutime 30 + cstime 20 ticks
  assert.equal(cpuMsOfStat(line), (250 * 1000) / CLK_TCK);
});

test('the wrapper passes the exit code through and measures the CPU of the whole tree', { skip: !procAvailable }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pts-cpu-test-'));
  const stat = join(dir, 'x.stat');
  // a grandchild burns CPU for ~300ms of wall time, then the runner exits with 3
  const burn = `const end = Date.now() + 300; while (Date.now() < end);`;
  const script = `"${process.execPath}" -e "${burn}"; exit 3`;
  const [cmd, ...args] = wrapForCpu(['sh', '-c', script], stat);
  const t0 = performance.now();
  const sampler = new CpuSampler(() => performance.now() - t0, 50);
  sampler.start();
  const child = spawn(cmd, args, { stdio: 'ignore' });
  sampler.addBatch('x', child.pid!, [], 1);
  const [code] = await once(child, 'exit');
  const wall = performance.now() - t0;
  const cpu = sampler.finishBatch('x', wall, readWrappedCpuMs(stat));
  sampler.stop();
  assert.equal(code, 3);
  assert.ok(cpu.cpuMs! > 50 && cpu.cpuMs! < 600, `cpu ${cpu.cpuMs}`);
  assert.ok(cpu.share! > 0 && cpu.share! <= 1);
  assert.ok(cpu.demandCores! > 0.2 && cpu.demandCores! < 1.6, `cores ${cpu.demandCores}`);
});

test('I/O pressure reads as a cumulative time in ms', { skip: !existsSync('/proc/pressure/io') }, () => {
  const a = ioStallMs()!;
  const b = ioStallMs()!;
  assert.ok(Number.isFinite(a) && a >= 0 && b >= a, `${a} ${b}`);
});

test('a unit window takes the overlapping part of each tick, and the share weights threads by their CPU', () => {
  // ticks end at 200, 400, 600; the batch ran 100 ms on a CPU and waited 100 ms in each of the first two, then 200 ms alone
  const samples = [
    { t: 200, busyCores: 4, demand: {}, sched: { a: [100, 100, 50, 0, 0, 0] as [number, number, number, number, number, number] } },
    { t: 400, busyCores: 4, demand: {}, sched: { a: [100, 100, 50, 20, 20, 10] as [number, number, number, number, number, number] } },
    { t: 600, busyCores: 2, demand: {}, sched: { a: [200, 0, 200, 0, 0, 0] as [number, number, number, number, number, number] } },
  ];
  const w = windowSched(samples, 'a', 100, 500); // half of tick 1, all of tick 2, half of tick 3
  assert.deepEqual(w.own, { c: 250, q: 150, cw: 175 });
  assert.deepEqual(w.svc, { c: 20, q: 20, cw: 10 });
  assert.equal(cpuShare(w.own, w.svc), (175 + 10) / (250 + 20));
  assert.equal(cpuShare({ c: 10, q: 10, cw: 5 }), undefined); // too little sampled
  // one busy thread that got half the CPU and a burst thread that ran 1 ms and waited 9: the plain share
  // says 0.46, the CPU-weighted one 0.5 (the share of the thread doing the work)
  const busy = { c: 100, q: 100, cw: 100 ** 2 / 200 };
  const burst = { c: 1, q: 9, cw: 1 / 10 };
  const both = addSched(busy, burst);
  assert.ok(Math.abs(both.c / (both.c + both.q) - 0.481) < 0.01);
  assert.ok(Math.abs(cpuShare(both)! - 0.496) < 0.01);
});

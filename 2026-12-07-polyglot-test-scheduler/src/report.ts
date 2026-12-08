// Output: an ASCII Gantt for the terminal / README, and a Chrome trace
// (open in https://ui.perfetto.dev) with batches, services, units and a
// "cores requested" counter.

import type { RunResult } from './executor.ts';
import type { Plan, ScheduledBatch } from './model.ts';
import { coresOf } from './model.ts';

const s1 = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

interface Row {
  label: string;
  start: number;
  end: number;
  ch: string;
  pre?: { start: number; end: number };
}

function gantt(rows: Row[], total: number, width = 64): string {
  const col = (t: number) => Math.min(width, Math.round((t / Math.max(total, 1)) * width));
  const w = Math.max(...rows.map((r) => r.label.length), 8);
  const lines = rows.map((r) => {
    const cells = Array<string>(width).fill(' ');
    if (r.pre) for (let i = col(r.pre.start); i < Math.max(col(r.pre.end), col(r.pre.start) + 1); i++) cells[i] = '·';
    for (let i = col(r.start); i < Math.max(col(r.end), col(r.start) + 1); i++) cells[i] = r.ch;
    return `${r.label.padEnd(w)} |${cells.join('')}| ${s1(r.end - r.start)}`;
  });
  lines.push(`${''.padEnd(w)}  0${' '.repeat(width - 1 - s1(total).length)}${s1(total)}`);
  return lines.join('\n');
}

export function planGantt(plan: Plan): string {
  const rows = [...plan.schedule]
    .sort((a, b) => a.startMs - b.startMs)
    .map((s: ScheduledBatch) => ({ label: `${s.batch.id} k=${s.batch.workers}`, start: s.startMs, end: s.endMs, ch: '█' }));
  return gantt(rows, plan.estMakespanMs);
}

export function runGantt(r: RunResult): string {
  const rows: Row[] = [
    ...r.services.map((s) => ({ label: `[svc] ${s.name}`, start: s.readyMs, end: s.stopMs, ch: '─', pre: { start: s.startMs, end: s.readyMs } })),
    ...[...r.batches]
      .sort((a, b) => a.startMs - b.startMs)
      .map((b) => ({ label: `${b.batch.id} k=${b.batch.workers}`, start: b.startMs, end: b.endMs, ch: b.code === 0 ? '█' : '▒' })),
  ];
  return gantt(rows, r.wallMs);
}

/** Chrome trace event format. ts/dur in microseconds. */
export function chromeTrace(r: RunResult, epochMs: number): object {
  const ev: object[] = [];
  const us = (ms: number) => Math.round(ms * 1000);
  ev.push({ ph: 'M', pid: 1, name: 'process_name', args: { name: `batches (${r.strategy}, ${r.cores} cores)` } });
  ev.push({ ph: 'M', pid: 2, name: 'process_name', args: { name: 'services (drivers)' } });
  r.services.forEach((s, i) => {
    ev.push({ ph: 'X', pid: 2, tid: i, name: `${s.name} startup`, ts: us(s.startMs), dur: us(s.readyMs - s.startMs) });
    ev.push({ ph: 'X', pid: 2, tid: i, name: `${s.name} alive`, ts: us(s.readyMs), dur: us(s.stopMs - s.readyMs) });
  });
  const sorted = [...r.batches].sort((a, b) => a.startMs - b.startMs);
  sorted.forEach((b, i) => {
    ev.push({
      ph: 'X', pid: 1, tid: i, name: `${b.batch.id} k=${b.batch.workers}`, ts: us(b.startMs), dur: us(b.endMs - b.startMs),
      args: {
        units: b.units.length, estMs: Math.round(b.batch.estMs), overheadMs: Math.round(b.residualMs), exit: b.code,
        planCores: +coresOf(b.batch).toFixed(2), planWeight: b.batch.weight ?? 1, cpuMs: b.cpu?.cpuMs, serviceCpuMs: b.cpu && Math.round(b.cpu.serviceCpuMs),
        cores: b.cpu?.demandCores && +b.cpu.demandCores.toFixed(2), perBusyWorker: b.cpu?.weight && +b.cpu.weight.toFixed(2),
        share: b.cpu?.share && +b.cpu.share.toFixed(2), modelRate: b.modelRate && +b.modelRate.toFixed(2),
        rate: b.rate && +b.rate.toFixed(2), aloneShare: b.aloneShare && +b.aloneShare.toFixed(2),
        ioStallMs: b.cpu?.ioStallMs && Math.round(b.cpu.ioStallMs), cold: b.cold,
      },
    });
    // units, packed into rows so that overlapping ones don't collide
    const pid = 10 + i;
    ev.push({ ph: 'M', pid, name: 'process_name', args: { name: `units of ${b.batch.id}` } });
    const rows: number[] = [];
    for (const u of [...b.units].filter((u) => u.startedAt !== undefined).sort((x, y) => x.startedAt! - y.startedAt!)) {
      const start = u.startedAt! - epochMs;
      let row = rows.findIndex((end) => end <= start);
      if (row < 0) row = rows.push(0) - 1;
      rows[row] = start + u.ms;
      ev.push({ ph: 'X', pid, tid: row, name: u.path, ts: us(start), dur: us(u.ms), args: { ok: u.ok } });
    }
  });
  // cores requested over time, as the plan saw them
  const points = sorted.flatMap((b) => [[b.startMs, coresOf(b.batch)], [b.endMs, -coresOf(b.batch)]] as const).sort((a, b) => a[0] - b[0]);
  let level = 0;
  for (const [t, d] of points) {
    level += d;
    ev.push({ ph: 'C', pid: 1, name: 'cores requested (plan)', ts: us(t), args: { cores: level, machine: r.cores } });
  }
  // measured: busy cores on the machine, and cores wanted (running or waiting for a CPU)
  for (const s of r.cpuSamples ?? []) {
    const wanted = Object.values(s.demand).reduce((a, b) => a + b, 0);
    ev.push({ ph: 'C', pid: 1, name: 'cores measured', ts: us(s.t), args: { busy: +s.busyCores.toFixed(2), wanted: +wanted.toFixed(2) } });
    if (s.ioStall !== undefined) ev.push({ ph: 'C', pid: 1, name: 'machine stalled on I/O (share)', ts: us(s.t), args: { stall: +s.ioStall.toFixed(2) } });
  }
  return { traceEvents: ev, displayTimeUnit: 'ms' };
}

export function summarizePlan(plan: Plan & { search?: { shapes: Record<string, { m: number; k: number }>; priority: string; admitFactor: number } }): string {
  const lb = plan.lowerBound;
  const lines = [
    `strategy ${plan.strategy}: estimated ${s1(plan.estMakespanMs)} on ${plan.cores} cores`,
    `lower bound ${s1(lb.ms)} (${lb.binding}: area ${s1(lb.areaMs)}, longest suite ${lb.longestSuite} ${s1(lb.longestSuiteMs)}${lb.resource ? `, resource ${lb.resource} ${s1(lb.resourceMs)}` : ''})`,
    `gap to lower bound ${(((plan.estMakespanMs - lb.ms) / lb.ms) * 100).toFixed(1)}%`,
  ];
  if (plan.batches.some((b) => b.cores !== undefined && Math.abs(b.cores - b.workers) > 1e-9))
    lines.push(`cores asked (per busy worker): ${plan.batches.map((b) => `${b.id}=${coresOf(b).toFixed(1)}/${b.workers} (${(b.weight ?? 1).toFixed(2)})`).join(' ')}`);
  if (plan.search) {
    const f = plan.search.admitFactor;
    lines.push(`shapes: ${Object.entries(plan.search.shapes).map(([s, sh]) => `${s}=${sh.m}x${sh.k}`).join(' ')} (batches x workers), priority=${plan.search.priority}, admit=${Number.isFinite(f) ? `${f}xC` : 'unbounded'}`);
  }
  return lines.join('\n');
}

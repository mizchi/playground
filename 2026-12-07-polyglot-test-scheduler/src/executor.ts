// Executes a plan for real.
//
// - Services start at t=0 in parallel; a batch waits only for the services
//   its suite declared, and a service stops as soon as no remaining batch
//   needs it.
// - sequential: one batch after the other (the `a && b && c` baseline).
// - parallel:   every batch as soon as its services are up, no core budget.
// - optimized:  online list scheduling with a core budget and resource
//               capacities, in plan order, greedy backfilling. Estimates
//               only decide the order and the shapes; actual durations
//               decide when cores free up. A batch costs the cores the plan
//               says it asks for (k, or w x its average busy workers).
// - On Linux every batch runs under the CPU wrapper and the /proc sampler
//   (src/cpu.ts), which measure the cores per worker it really used, and the
//   machine's I/O pressure, which says whether the batch ran cold.

import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Adapter, UnitResult } from './adapters.ts';
import type { BatchCpu, CpuSample } from './cpu.ts';
import { CpuSampler, ioStallMs, killTree, procAvailable, readWrappedCpuMs, wrapForCpu } from './cpu.ts';
import type { History } from './history.ts';
import type { Batch, Config, Plan, SuiteSpec } from './model.ts';
import { coresOf } from './model.ts';
import { lptMakespan } from './planner.ts';
import type { RunningService } from './services.ts';
import { startService } from './services.ts';

export interface BatchRun {
  batch: Batch;
  startMs: number;
  endMs: number;
  code: number;
  units: UnitResult[];
  residualMs: number;
  error?: string;
  /** measured CPU use (Linux only) */
  cpu?: BatchCpu;
  /** progress rate the processor-sharing model gives this batch, with the measured demands: mean of min(1, C / demand(t)) */
  modelRate?: number;
  /** the machine was stalled on I/O for more than COLD_IO_STALL of the batch's life (a cold page cache, typically) */
  cold?: boolean;
}

export interface ServiceRun {
  name: string;
  startMs: number;
  readyMs: number;
  stopMs: number;
  cold?: boolean;
}

export interface RunResult {
  strategy: Plan['strategy'];
  cores: number;
  wallMs: number;
  ok: boolean;
  batches: BatchRun[];
  services: ServiceRun[];
  /** machine CPU and per-batch demand over time (Linux only) */
  cpuSamples?: CpuSample[];
  /** Date.now() at t = 0 of the run (unit start times are epoch ms) */
  epochMs?: number;
  /** ms per sampler tick spent reading /proc */
  samplerTickMs?: number;
}

export interface ExecOptions {
  root: string;
  runId: string;
  runDir: string;
  config: Config;
  plan: Plan;
  history: History;
  adapters: Map<string, Adapter>;
  variant: (suite: string) => string;
  learn: boolean;
  /** Extra env for every child, e.g. PTS_CHROMIUM for suites that launch their own browser. */
  env: Record<string, string>;
  log: (line: string) => void;
  /** measure CPU per batch through /proc (default: when available) */
  measureCpu?: boolean;
}

const BATCH_TIMEOUT_MS = 10 * 60_000;
const MIN_RATE_FOR_WEIGHT = 0.5;
// Share of a batch's life during which the machine was stalled on I/O (PSI some)
// above which the batch counts as cold. Measured here (sequential plan): warm,
// at most 0.3% per batch; page cache dropped (the host still caches the disk),
// at most 1.8% and no slower; page cache dropped and reads throttled to 40 MB/s,
// vitest 41% (w 0.84 instead of 1.02), go 38% (0.68 instead of 0.83), playwright
// 12% (0.92 instead of 1.11), while pytest at 4.6% and e2e at 1.1% were hardly
// affected (0.94, 0.98). Low enough to catch a cold start, high enough that
// ordinary background I/O on a workstation does not stop the learning.
const COLD_IO_STALL = 0.1;
const isCold = (stallMs: number | undefined, wallMs: number) => stallMs !== undefined && wallMs > 0 && stallMs / wallMs > COLD_IO_STALL;

export async function execute(o: ExecOptions): Promise<RunResult> {
  const t0 = performance.now();
  const epochMs = Date.now();
  const now = () => performance.now() - t0;
  const suites = new Map(o.config.suites.map((s) => [s.name, s]));
  const suiteOf = (b: Batch) => suites.get(b.suite)!;
  const sampler = o.measureCpu !== false && procAvailable ? new CpuSampler(now) : undefined;
  sampler?.start();

  // ---- services
  const needed = new Set(o.plan.batches.flatMap((b) => suiteOf(b).services ?? []));
  const serviceRuns = new Map<string, ServiceRun>();
  const running = new Map<string, Promise<RunningService>>();
  for (const name of needed) {
    const spec = o.config.services.find((s) => s.name === name);
    if (!spec) throw new Error(`unknown service ${name}`);
    const sr: ServiceRun = { name, startMs: now(), readyMs: NaN, stopMs: NaN };
    serviceRuns.set(name, sr);
    const io0 = procAvailable ? ioStallMs() : undefined;
    running.set(
      name,
      startService(spec, o.root).then((s) => {
        sr.readyMs = now();
        const io1 = io0 !== undefined ? ioStallMs() : undefined;
        sr.cold = isCold(io0 !== undefined && io1 !== undefined ? io1 - io0 : undefined, s.startupMs);
        if (s.pid) sampler?.addService(name, s.pid);
        o.log(`service ${name} ready in ${s.startupMs.toFixed(0)}ms${sr.cold ? ' (cold)' : ''}`);
        if (o.learn) o.history.observeService(name, s.startupMs, sr.cold);
        return s;
      }),
    );
  }
  const remainingUsers = new Map([...needed].map((n) => [n, o.plan.batches.filter((b) => suiteOf(b).services?.includes(n)).length]));
  const release = async (b: Batch) => {
    for (const n of suiteOf(b).services ?? []) {
      const left = remainingUsers.get(n)! - 1;
      remainingUsers.set(n, left);
      if (left === 0) {
        await (await running.get(n)!).stop();
        serviceRuns.get(n)!.stopMs = now();
      }
    }
  };

  // ---- one batch
  const runBatch = async (b: Batch): Promise<BatchRun> => {
    const s = suiteOf(b);
    const svc = await Promise.all((s.services ?? []).map((n) => running.get(n)!));
    const adapter = o.adapters.get(s.name)!;
    const cwd = join(o.root, s.cwd);
    const outDir = adapter.outDirInCwd ? join(cwd, '.pts-out', o.runId, b.id) : join(o.runDir, 'batches', b.id);
    mkdirSync(outDir, { recursive: true });
    const inv = adapter.invocation(cwd, b.units.map((u) => u.path), b.workers, outDir);
    const env = { ...process.env, ...o.env, ...(s.env ?? {}), ...Object.assign({}, ...svc.map((x) => x.env)), ...(inv.env ?? {}) };
    mkdirSync(join(o.runDir, 'batches'), { recursive: true });
    const statFile = join(o.runDir, 'batches', `${b.id}.cpu-stat`);
    const argv = sampler ? wrapForCpu(inv.argv, statFile) : inv.argv;
    const startMs = now();
    o.log(`start ${b.id} k=${b.workers} units=${b.units.length} est=${(b.estMs / 1000).toFixed(1)}s`);
    const { code, stdout, stderr } = await new Promise<{ code: number; stdout: string; stderr: string }>((res) => {
      const child = spawn(argv[0], argv.slice(1), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      if (child.pid) sampler?.addBatch(b.id, child.pid, s.services ?? [], b.workers);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += d));
      child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-8000)));
      const timer = setTimeout(() => (child.pid ? killTree(child.pid) : child.kill('SIGKILL')), BATCH_TIMEOUT_MS);
      child.on('close', (c) => {
        clearTimeout(timer);
        res({ code: c ?? 1, stdout, stderr });
      });
    });
    const endMs = now();
    const cpu = sampler?.finishBatch(b.id, endMs - startMs, readWrappedCpuMs(statFile));
    let units: UnitResult[] = [];
    let error: string | undefined;
    try {
      units = adapter.parse(cwd, outDir, stdout);
    } catch (e) {
      error = `could not read the report: ${(e as Error).message}\n${stderr.slice(-2000)}`;
    }
    if (code !== 0 && !error) error = stderr.slice(-2000);
    const residualMs = endMs - startMs - lptMakespan(units.map((u) => u.ms), b.workers);
    if (adapter.outDirInCwd) {
      // the runner insisted on writing inside the project: keep a copy, leave the project clean
      cpSync(outDir, join(o.runDir, 'batches', b.id), { recursive: true });
      rmSync(outDir, { recursive: true, force: true });
    }
    const cpuNote =
      (cpu?.demandCores !== undefined ? `, wanted ${cpu.demandCores.toFixed(2)} cores, CPU share ${(cpu.share ?? 1).toFixed(2)}` : '') +
      (isCold(cpu?.ioStallMs, endMs - startMs) ? `, cold: machine stalled on I/O ${((cpu!.ioStallMs! / (endMs - startMs)) * 100).toFixed(0)}% of the time` : '');
    o.log(`done  ${b.id} in ${((endMs - startMs) / 1000).toFixed(1)}s exit=${code} (overhead ${(residualMs / 1000).toFixed(1)}s${cpuNote})`);
    await release(b);
    return { batch: b, startMs, endMs, code, units, residualMs, error, cpu };
  };

  // ---- strategies
  const results: BatchRun[] = [];
  if (o.plan.strategy === 'sequential') {
    for (const b of o.plan.batches) results.push(await runBatch(b));
  } else if (o.plan.strategy === 'parallel') {
    results.push(...(await Promise.all(o.plan.batches.map(runBatch))));
  } else {
    results.push(...(await listExecute(o, runBatch, suiteOf, running)));
  }

  sampler?.stop();

  // Learn after the run, with durations normalised by contention: a batch that
  // shared the cores with others ran at rate r < 1 and looks 1/r times longer
  // than it would alone. Without this, oversubscribed runs teach the history
  // inflated numbers and every later estimate drifts up.
  //   r = the model's mean of min(1, C / demand(t)), demand = sum over live
  //       batches of the cores they wanted (measured: cpu + run-queue wait),
  //       or of what the plan said they would ask for if not measured.
  // Not the measured CPU share itself: that also counts a batch waiting on
  // its own bursts (go asks 3.3 cores on average out of 4 and still waits
  // 16% of the time), which the model calls rate 1 when the batch is alone.
  // The same r turns the busy time into the busy time alone, for the weight:
  //   w = CPU / (r * busy)
  //   busy = residual + b * n * (1 - 1/k) + sum of the reported unit times
  // so that w * busy is the CPU the batch really used. The residual counts
  // the per-file overhead b once per file divided over the k workers (it is
  // wall time); the planner counts it as busy time on every worker, b * n,
  // so the difference is added back (b from the history). Without it vitest
  // learned 1.24 cores per busy worker instead of 1.03.
  const rates = contentionRates(results, o.config.cores, (r) => r.cpu?.demandCores ?? coresOf(r.batch));
  for (const r of results) {
    const rate = rates.get(r)!;
    r.modelRate = rate;
    r.cold = isCold(r.cpu?.ioStallMs, r.endMs - r.startMs);
    const s = suiteOf(r.batch);
    const b = o.history.data.overhead[o.variant(s.name)]?.b ?? o.adapters.get(s.name)!.perUnitOverheadPriorMs;
    const k = r.batch.workers;
    const busyMs = Math.max(0, r.residualMs) + b * r.units.length * (1 - 1 / k) + r.units.reduce((a, u) => a + u.ms, 0);
    if (r.cpu?.cpuMs !== undefined && busyMs > 0) r.cpu.weight = (r.cpu.cpuMs + r.cpu.serviceCpuMs) / (rate * busyMs);
  }
  if (o.learn) {
    for (const r of results) {
      if (r.units.length === 0) continue;
      const s = suiteOf(r.batch);
      const f = rates.get(r)!;
      // A cold batch (stalled on the disk) fills gaps in the history but does not overwrite warm values (src/history.ts).
      for (const u of r.units) o.history.observeUnit({ suite: s.name, path: u.path }, u.ms * f, !u.ok, r.cold);
      o.history.observeOverhead(o.variant(s.name), r.residualMs * f, r.batch.units.length, r.batch.workers, o.adapters.get(s.name)!.perUnitOverheadPriorMs, r.cold);
      // A batch of under a second is mostly start-up; its weight says little about the suite.
      // Under heavy contention the uniform slowdown of the model is too pessimistic for batches
      // that partly wait (a thread blocked on I/O or on the browser is not slowed by the
      // contention), so the weight comes out high: 12-27% high at rates below 0.5 in the bench
      // of 2026-12-08. Trust an observation in proportion to its rate, and not at all below 0.5.
      // A cold batch waited for the disk, which looks like a worker that waits (w < 1): after a
      // reboot one cold run taught go 0.61 and vitest 0.76, the planner then put 6 go workers on
      // 4 cores, every later run was too contended (rate < 0.5) to correct it, and it stuck.
      // The weight has a sound prior (1), so cold batches do not teach it at all.
      if (r.cpu?.weight !== undefined && !r.cold && r.endMs - r.startMs >= 1000 && f >= MIN_RATE_FOR_WEIGHT)
        o.history.observeWeight(o.variant(s.name), r.cpu.weight, f);
    }
  }

  for (const [n, p] of running) {
    const sr = serviceRuns.get(n)!;
    if (Number.isNaN(sr.stopMs)) {
      await (await p).stop();
      sr.stopMs = now();
    }
  }
  return {
    strategy: o.plan.strategy,
    cores: o.config.cores,
    wallMs: now(),
    ok: results.every((r) => r.code === 0 && !r.error),
    batches: results,
    services: [...serviceRuns.values()],
    cpuSamples: sampler?.samples,
    epochMs,
    samplerTickMs: sampler && sampler.ticks ? sampler.overheadMs / sampler.ticks : undefined,
  };
}

async function listExecute(
  o: ExecOptions,
  runBatch: (b: Batch) => Promise<BatchRun>,
  suiteOf: (b: Batch) => SuiteSpec,
  running: Map<string, Promise<RunningService>>,
): Promise<BatchRun[]> {
  const caps = new Map((o.config.resources ?? []).map((r) => [r.name, r.capacity]));
  const used = new Map<string, number>();
  const ready = new Set<string>();
  for (const [n, p] of running) p.then(() => ready.add(n));
  const usage = (b: Batch) =>
    Object.entries(suiteOf(b).resources ?? {}).map(([r, m]) => [r, m === 'per-worker' ? b.workers : 1] as const);
  const queue = [...o.plan.batches];
  const out: BatchRun[] = [];
  // admission cap: = cores for rigid list scheduling, more to let the OS share the cores
  let free = o.plan.admitCores;
  let inflight = 0;

  return new Promise((resolve, reject) => {
    const pump = () => {
      for (let i = 0; i < queue.length; ) {
        const b = queue[i];
        const servicesUp = (suiteOf(b).services ?? []).every((n) => ready.has(n));
        const fits = coresOf(b) <= free + 1e-9 || inflight === 0;
        const resOk = usage(b).every(([r, n]) => (used.get(r) ?? 0) + n <= (caps.get(r) ?? Infinity) || (used.get(r) ?? 0) === 0);
        if (servicesUp && fits && resOk) {
          queue.splice(i, 1);
          free -= coresOf(b);
          inflight++;
          for (const [r, n] of usage(b)) used.set(r, (used.get(r) ?? 0) + n);
          runBatch(b)
            .then((r) => {
              out.push(r);
              free += coresOf(b);
              inflight--;
              for (const [res, n] of usage(b)) used.set(res, (used.get(res) ?? 0) - n);
              if (queue.length === 0 && inflight === 0) resolve(out);
              else pump();
            })
            .catch(reject);
        } else i++;
      }
    };
    for (const p of running.values()) p.then(pump, reject);
    pump();
  });
}

/**
 * Average progress rate of each batch over its lifetime under processor sharing:
 * mean of min(1, C / demand(t)), demand = sum of the cores the live batches ask for.
 */
export function contentionRates(runs: BatchRun[], cores: number, coresFor: (r: BatchRun) => number = (r) => coresOf(r.batch)): Map<BatchRun, number> {
  const ts = [...new Set(runs.flatMap((r) => [r.startMs, r.endMs]))].sort((a, b) => a - b);
  const acc = new Map<BatchRun, number>(runs.map((r) => [r, 0]));
  for (let i = 0; i + 1 < ts.length; i++) {
    const [a, b] = [ts[i], ts[i + 1]];
    const live = runs.filter((r) => r.startMs <= a && r.endMs >= b);
    const demand = live.reduce((n, r) => n + coresFor(r), 0);
    const rate = demand <= cores ? 1 : cores / demand;
    for (const r of live) acc.set(r, acc.get(r)! + rate * (b - a));
  }
  return new Map(runs.map((r) => [r, r.endMs > r.startMs ? acc.get(r)! / (r.endMs - r.startMs) : 1]));
}

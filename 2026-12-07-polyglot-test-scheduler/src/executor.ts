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
//               decide when cores free up.

import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Adapter, UnitResult } from './adapters.ts';
import type { History } from './history.ts';
import type { Batch, Config, Plan, SuiteSpec } from './model.ts';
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
}

export interface ServiceRun {
  name: string;
  startMs: number;
  readyMs: number;
  stopMs: number;
}

export interface RunResult {
  strategy: Plan['strategy'];
  cores: number;
  wallMs: number;
  ok: boolean;
  batches: BatchRun[];
  services: ServiceRun[];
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
}

const BATCH_TIMEOUT_MS = 10 * 60_000;

export async function execute(o: ExecOptions): Promise<RunResult> {
  const t0 = performance.now();
  const now = () => performance.now() - t0;
  const suites = new Map(o.config.suites.map((s) => [s.name, s]));
  const suiteOf = (b: Batch) => suites.get(b.suite)!;

  // ---- services
  const needed = new Set(o.plan.batches.flatMap((b) => suiteOf(b).services ?? []));
  const serviceRuns = new Map<string, ServiceRun>();
  const running = new Map<string, Promise<RunningService>>();
  for (const name of needed) {
    const spec = o.config.services.find((s) => s.name === name);
    if (!spec) throw new Error(`unknown service ${name}`);
    const sr: ServiceRun = { name, startMs: now(), readyMs: NaN, stopMs: NaN };
    serviceRuns.set(name, sr);
    running.set(
      name,
      startService(spec, o.root).then((s) => {
        sr.readyMs = now();
        o.log(`service ${name} ready in ${s.startupMs.toFixed(0)}ms`);
        if (o.learn) o.history.observeService(name, s.startupMs);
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
    const startMs = now();
    o.log(`start ${b.id} k=${b.workers} units=${b.units.length} est=${(b.estMs / 1000).toFixed(1)}s`);
    const { code, stdout, stderr } = await new Promise<{ code: number; stdout: string; stderr: string }>((res) => {
      const child = spawn(inv.argv[0], inv.argv.slice(1), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += d));
      child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-8000)));
      const timer = setTimeout(() => child.kill('SIGKILL'), BATCH_TIMEOUT_MS);
      child.on('close', (c) => {
        clearTimeout(timer);
        res({ code: c ?? 1, stdout, stderr });
      });
    });
    const endMs = now();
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
    o.log(`done  ${b.id} in ${((endMs - startMs) / 1000).toFixed(1)}s exit=${code} (overhead ${(residualMs / 1000).toFixed(1)}s)`);
    await release(b);
    return { batch: b, startMs, endMs, code, units, residualMs, error };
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

  // Learn after the run, with durations normalised by contention: a batch that
  // shared the cores with others ran at rate r = C / demand < 1 and looks 1/r
  // times longer than it would alone. Without this, oversubscribed runs teach
  // the history inflated numbers and every later estimate drifts up.
  if (o.learn) {
    const rates = contentionRates(results, o.config.cores);
    for (const r of results) {
      if (r.units.length === 0) continue;
      const s = suiteOf(r.batch);
      const f = rates.get(r)!;
      for (const u of r.units) o.history.observeUnit({ suite: s.name, path: u.path }, u.ms * f, !u.ok);
      o.history.observeOverhead(o.variant(s.name), r.residualMs * f, r.batch.units.length, r.batch.workers, o.adapters.get(s.name)!.perUnitOverheadPriorMs);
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
        const fits = b.workers <= free || inflight === 0;
        const resOk = usage(b).every(([r, n]) => (used.get(r) ?? 0) + n <= (caps.get(r) ?? Infinity) || (used.get(r) ?? 0) === 0);
        if (servicesUp && fits && resOk) {
          queue.splice(i, 1);
          free -= b.workers;
          inflight++;
          for (const [r, n] of usage(b)) used.set(r, (used.get(r) ?? 0) + n);
          runBatch(b)
            .then((r) => {
              out.push(r);
              free += b.workers;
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

/** Average progress rate of each batch over its lifetime under processor sharing: mean of min(1, C / demand(t)). */
export function contentionRates(runs: BatchRun[], cores: number): Map<BatchRun, number> {
  const ts = [...new Set(runs.flatMap((r) => [r.startMs, r.endMs]))].sort((a, b) => a - b);
  const acc = new Map<BatchRun, number>(runs.map((r) => [r, 0]));
  for (let i = 0; i + 1 < ts.length; i++) {
    const [a, b] = [ts[i], ts[i + 1]];
    const live = runs.filter((r) => r.startMs <= a && r.endMs >= b);
    const demand = live.reduce((n, r) => n + r.batch.workers, 0);
    const rate = demand <= cores ? 1 : cores / demand;
    for (const r of live) acc.set(r, acc.get(r)! + rate * (b - a));
  }
  return new Map(runs.map((r) => [r, r.endMs > r.startMs ? acc.get(r)! / (r.endMs - r.startMs) : 1]));
}

// Candidate plans for one suite and their cloud outcome: runner type x number of jobs x vitest's
// workers x how the files are split. Each is evaluated by the cloud's Monte Carlo with the job
// times the history predicts; the result is a table and its Pareto front (p90 makespan vs cost).
// Queue plans (split = queue) have no fixed split: their jobs take files from a coordinator, so
// each draw of the waits is simulated (dynamic.ts).
import { cloudSummary } from './cloud.ts';
import { queueSummary, simulateQueue } from './dynamic.ts';
import type { CloudSummary } from './cloud.ts';
import type { CloudModel, JobSpec, Plan, Report } from './model.ts';
import { defaultWorkers } from './model.ts';
import type { Fixture, History } from './predict.ts';
import { queueOrder } from './predict.ts';

export type Split = 'shard' | 'name' | 'lpt' | 'queue';

export interface PlanShape {
  runner: string;
  jobs: number;
  /** vitest workers (queue: lanes); undefined = vitest's default (queue: the runner's cores) */
  workers?: number;
  split: Split;
  /** queue plans: how the result is reported (run = when every job has ended) */
  report?: Report;
  /** queue plans: the coordinator's lease, in ms (see Plan.leaseMs) */
  leaseMs?: number;
}

export const shapeName = (s: PlanShape) =>
  `${s.split}-${s.runner}-x${s.jobs}${s.workers ? `-w${s.workers}` : ''}${s.report && s.report !== 'run' ? `-${s.report}` : ''}${s.leaseMs ? `-lease${s.leaseMs / 1000}` : ''}`;

/** "lpt-linux-2c-x4-w2" -> shape; queue plans may end in -status or -cancel, then -leaseS (seconds) */
export function parseShape(name: string): PlanShape {
  const m = /^(shard|name|lpt|queue)-(.+?)-x(\d+)(?:-w(\d+))?(?:-(status|cancel))?(?:-lease(\d+))?$/.exec(name);
  if (!m) throw new Error(`bad plan name ${name} (want split-runner-xN[-wK], e.g. lpt-linux-2c-x4, queue-linux-2c-x4-cancel-lease10)`);
  if ((m[5] || m[6]) && m[1] !== 'queue') throw new Error(`${name}: only queue plans report a status or have a lease`);
  const shape: PlanShape = { split: m[1] as Split, runner: m[2], jobs: Number(m[3]), workers: m[4] ? Number(m[4]) : undefined, report: m[5] as Report | undefined };
  if (m[6]) shape.leaseMs = Number(m[6]) * 1000;
  return shape;
}

/** Split the suite's files into the jobs of a shape. */
export function buildPlan(shape: PlanShape, fx: Fixture, history: History): Plan {
  const n = shape.jobs;
  const job = (i: number, files: string[], extra: Partial<JobSpec> = {}): JobSpec => ({ id: `t${i + 1}`, runner: shape.runner, files, workers: shape.workers, ...extra });
  let jobs: JobSpec[];
  if (shape.split === 'queue') {
    jobs = Array.from({ length: n }, (_, i) => job(i, [], { queue: true }));
  } else if (shape.split === 'shard') {
    jobs = Array.from({ length: n }, (_, i) => job(i, [], { shard: { index: i + 1, count: n } }));
  } else if (shape.split === 'name') {
    // contiguous slices of equal count in name order (Playwright's --shard)
    const per = Math.ceil(fx.files.length / n);
    jobs = Array.from({ length: n }, (_, i) => job(i, fx.files.slice(i * per, (i + 1) * per)));
  } else {
    // longest first, to the job whose predicted test time is shortest
    const bins: string[][] = Array.from({ length: n }, () => []);
    const load = Array(n).fill(0);
    for (const f of [...fx.files].sort((a, b) => history.unitMs(b) - history.unitMs(a))) {
      let i = 0;
      for (let k = 1; k < n; k++) if (load[k] < load[i]) i = k;
      bins[i].push(f);
      load[i] += history.unitMs(f);
    }
    jobs = bins.map((files, i) => job(i, files.sort()));
  }
  const plan: Plan = { name: shapeName(shape), jobs: jobs.filter((j) => j.shard || j.queue || j.files.length) };
  if (shape.report && shape.report !== 'run') plan.report = shape.report;
  if (shape.leaseMs) plan.leaseMs = shape.leaseMs;
  return plan;
}

export interface Evaluated {
  shape: PlanShape;
  plan: Plan;
  /** the longest job's own time, predicted (queue plans: when all jobs start at once, without waits) */
  longestJobMs: number;
  /** p50/p90 of what the result waits for: the run's end, or a queue plan's commit status */
  cloud: CloudSummary & { testsDoneP90Ms?: number; runP90Ms?: number };
}

export function evaluate(shape: PlanShape, cloud: CloudModel, fx: Fixture, history: History, draws = 2000): Evaluated {
  const plan = buildPlan(shape, fx, history);
  if (shape.split === 'queue') {
    const order = queueOrder(fx, history);
    const p = history.queueParams('cloud');
    const unit = (f: string) => history.unitMs(f);
    const still = simulateQueue(plan, cloud, plan.jobs.map(() => ({ queueMs: 0, setupMs: 0 })), order, unit, p);
    return { shape, plan, longestJobMs: Math.max(...still.jobs.map((j) => j.endMs - j.startMs)), cloud: queueSummary(plan, cloud, order, unit, p, draws) };
  }
  const ms = new Map(plan.jobs.map((j) => [j.id, history.jobMs(j, cloud, fx)]));
  return { shape, plan, longestJobMs: Math.max(...ms.values()), cloud: cloudSummary(plan, cloud, (id) => ms.get(id)!, draws) };
}

export function candidates(cloud: CloudModel, maxJobs: number, splits: Split[] = ['shard', 'name', 'lpt', 'queue'], reports: Report[] = ['run']): PlanShape[] {
  const out: PlanShape[] = [];
  for (const r of cloud.runners)
    for (let n = 1; n <= maxJobs; n++)
      for (const split of splits)
        for (const workers of [undefined, r.cores]) {
          if (workers !== undefined && workers === defaultWorkers(r.cores)) continue;
          if (split === 'queue' && workers !== undefined) continue; // a lane per core already
          if (n === 1 && split !== 'shard' && split !== 'queue') continue; // one job: the split does not matter
          if (split === 'queue') for (const report of reports) out.push({ runner: r.label, jobs: n, split, report });
          else out.push({ runner: r.label, jobs: n, workers, split });
        }
  return out;
}

/** plans no other plan beats on both p90 and cost */
export function pareto(xs: Evaluated[]): Evaluated[] {
  return xs
    .filter((x) => !xs.some((y) => y !== x && y.cloud.p90Ms <= x.cloud.p90Ms && y.cloud.cost <= x.cloud.cost && (y.cloud.p90Ms < x.cloud.p90Ms || y.cloud.cost < x.cloud.cost)))
    .sort((a, b) => a.cloud.cost - b.cloud.cost);
}

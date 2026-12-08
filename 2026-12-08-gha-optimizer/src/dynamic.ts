// A queue plan in the cloud: each job is picked up after its queue wait and asks the coordinator
// whether any file is left. If none is, it ends; otherwise it does its setup, then each of its
// lanes takes the next file (in the coordinator's order) whenever it is free, until none is left.
// Jobs that start early take more files; the run ends when the last job ends, so a job that is
// picked up late still counts with its queue wait, but not with its setup or files.
//
// plan.report = status: the result is the commit status, posted when the last file's result is in.
// cancel: then the run is cancelled; after cloud.cancelMs the jobs still queued are dropped (not
// billed) and the running ones stopped (billed to then).
//
// The parameters are what the emulated queue jobs showed (History.queueParams), times counted
// from the actrun process's start.
import type { CloudRun } from './cloud.ts';
import { drawDelays } from './cloud.ts';
import type { CloudSummary } from './cloud.ts';
import type { CloudModel, Delay, Plan } from './model.ts';
import { runnerOf } from './model.ts';
import { quantile, rng } from './random.ts';

export interface QueueParams {
  /** start to the queue check */
  checkMs: number;
  /** start to a lane's first claim, without the cloud's setup, by the runner's cores */
  preMs: (cores: number) => number;
  /** a file's time on a lane beyond the file's own time (claim to next claim) */
  fileMs: number;
  /** start to the end of a job that found the queue empty */
  skipMs: number;
  /** a working job's last claim (the empty one) to its end */
  tailMs: number;
  /** the last file's result to the commit status */
  statusMs: number;
  /**
   * subtracted from every job's time: actrun's own overhead, which a job on GitHub does not have
   * (0 to compare with the emulation, the emulator's mean to compare with the static plans' composition)
   */
  offsetMs: number;
}

export interface QueueJobSim {
  id: string;
  startMs: number;
  endMs: number;
  skipped: boolean;
  /** dropped from the queue (never picked up) or stopped by the cancellation */
  cancelled?: 'queued' | 'running';
  files: string[];
  billedMin: number;
}

export interface QueueSim extends Omit<CloudRun, 'jobs'> {
  /** the last file's end */
  testsDoneMs: number;
  /** the commit status (report = status or cancel) */
  statusMs?: number;
  /** what the plan's result waits for: the status, or the run's end */
  resultMs: number;
  jobs: QueueJobSim[];
}

type Event = { t: number; kind: 'check'; job: number } | { t: number; kind: 'free'; job: number; lane: number };

export function simulateQueue(plan: Plan, cloud: CloudModel, delays: Delay[], order: string[], unitMs: (f: string) => number, p: QueueParams): QueueSim {
  if (plan.jobs.length > cloud.concurrency) throw new Error(`${plan.name}: more jobs than the concurrency limit (${cloud.concurrency}), not modelled for queue plans`);
  const events: Event[] = plan.jobs.map((_, i) => ({ t: delays[i].queueMs + p.checkMs, kind: 'check', job: i }));
  const push = (e: Event) => {
    let i = events.length;
    while (i > 0 && events[i - 1].t > e.t) i--;
    events.splice(i, 0, e);
  };
  events.sort((a, b) => a.t - b.t);
  const jobs: QueueJobSim[] = plan.jobs.map((j, i) => ({ id: j.id, startMs: delays[i].queueMs, endMs: 0, skipped: false, files: [], billedMin: 0 }));
  const lanesLeft = plan.jobs.map(() => 0);
  const lastClaim = plan.jobs.map(() => 0);
  let next = 0;
  let testsDoneMs = 0;
  while (events.length) {
    const e = events.shift()!;
    const j = plan.jobs[e.job];
    const cores = runnerOf(cloud, j.runner).cores;
    if (e.kind === 'check') {
      if (next >= order.length) {
        jobs[e.job].skipped = true;
        jobs[e.job].endMs = delays[e.job].queueMs + p.skipMs;
        continue;
      }
      const lanes = j.workers ?? cores;
      lanesLeft[e.job] = lanes;
      const ready = delays[e.job].queueMs + delays[e.job].setupMs + p.preMs(cores);
      for (let l = 0; l < lanes; l++) push({ t: ready, kind: 'free', job: e.job, lane: l });
    } else if (next < order.length) {
      const f = order[next++];
      jobs[e.job].files.push(f);
      const end = e.t + unitMs(f) + p.fileMs;
      testsDoneMs = Math.max(testsDoneMs, end);
      push({ t: end, kind: 'free', job: e.job, lane: e.lane });
    } else {
      lastClaim[e.job] = Math.max(lastClaim[e.job], e.t);
      if (--lanesLeft[e.job] === 0) jobs[e.job].endMs = lastClaim[e.job] + p.tailMs;
    }
  }
  for (const job of jobs) job.endMs -= p.offsetMs;
  testsDoneMs -= p.offsetMs;
  const report = plan.report ?? 'run';
  const statusMs = report === 'run' ? undefined : testsDoneMs + p.statusMs;
  if (report === 'cancel') {
    const at = statusMs! + cloud.cancelMs;
    for (const job of jobs) {
      if (job.startMs > at) Object.assign(job, { cancelled: 'queued', endMs: at, skipped: false });
      else if (job.endMs > at) Object.assign(job, { cancelled: 'running', endMs: at });
    }
  }
  let cost = 0;
  for (const [i, job] of jobs.entries()) {
    job.billedMin = job.cancelled === 'queued' ? 0 : Math.ceil(Math.max(1, job.endMs - job.startMs) / 60000);
    cost += job.billedMin * runnerOf(cloud, plan.jobs[i].runner).rate;
  }
  const makespanMs = Math.max(...jobs.map((j) => j.endMs));
  return { makespanMs, testsDoneMs, statusMs, resultMs: statusMs ?? makespanMs, billedMin: jobs.reduce((a, j) => a + j.billedMin, 0), cost, jobs };
}

/** Monte Carlo of a queue plan (the same seed draws the same waits as cloudSummary). */
export function queueSummary(plan: Plan, cloud: CloudModel, order: string[], unitMs: (f: string) => number, p: QueueParams, draws = 2000, seed = 1): CloudSummary & { testsDoneP90Ms: number; runP90Ms: number } {
  const r = rng(seed);
  const runs = Array.from({ length: draws }, () => simulateQueue(plan, cloud, drawDelays(plan, cloud, r), order, unitMs, p));
  // p50/p90 of what the result waits for (the run's end, or the commit status)
  const ms = runs.map((x) => x.resultMs);
  return {
    p50Ms: quantile(ms, 0.5),
    p90Ms: quantile(ms, 0.9),
    meanMs: ms.reduce((a, b) => a + b, 0) / ms.length,
    billedMin: runs.reduce((a, x) => a + x.billedMin, 0) / runs.length,
    cost: runs.reduce((a, x) => a + x.cost, 0) / runs.length,
    testsDoneP90Ms: quantile(runs.map((x) => x.testsDoneMs), 0.9),
    runP90Ms: quantile(runs.map((x) => x.makespanMs), 0.9),
  };
}

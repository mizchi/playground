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
// plan.leaseMs: lanes that find the queue empty wait while files are out; a lost runner's files
// come back to the front of the queue when its lease runs out, and a waiting lane (or a job that
// starts later) takes them. Without a lease, a lost runner's file never gets a result.
//
// The parameters are what the emulated queue jobs showed (History.queueParams), times counted
// from the actrun process's start.
import type { CloudRun } from './cloud.ts';
import { drawDelays } from './cloud.ts';
import type { CloudSummary } from './cloud.ts';
import type { CloudModel, Delay, Plan } from './model.ts';
import { beatMs, leaseTickMs, runnerOf } from './model.ts';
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
  /** its runner was lost */
  crashed?: boolean;
  files: string[];
  /** its first claim to its last file's end, in the simulation's own time (before offsetMs) */
  work?: [number, number];
  billedMin: number;
}

export interface QueueSim extends Omit<CloudRun, 'jobs'> {
  /** the last file's end */
  testsDoneMs: number;
  /** the commit status (report = status or cancel) */
  statusMs?: number;
  /** what the plan's result waits for: the status, or the run's end (Infinity: no status comes) */
  resultMs: number;
  /** every file has a result */
  complete: boolean;
  jobs: QueueJobSim[];
}

type Event =
  | { t: number; kind: 'check'; job: number }
  /** a lane asks for a file: when it is ready, or when it has finished `done` */
  | { t: number; kind: 'free'; job: number; lane: number; done?: string }
  | { t: number; kind: 'crash'; job: number }
  /** the lease of a lost job's files runs out */
  | { t: number; kind: 'expire'; job: number };

/** lose a job's runner at atMs (the simulation's own time, before offsetMs is taken off) */
export interface SimCrash {
  job: number;
  atMs: number;
}

export function simulateQueue(plan: Plan, cloud: CloudModel, delays: Delay[], order: string[], unitMs: (f: string) => number, p: QueueParams, crash?: SimCrash): QueueSim {
  if (plan.jobs.length > cloud.concurrency) throw new Error(`${plan.name}: more jobs than the concurrency limit (${cloud.concurrency}), not modelled for queue plans`);
  const lease = plan.leaseMs ?? 0;
  const events: Event[] = plan.jobs.map((_, i) => ({ t: delays[i].queueMs + p.checkMs, kind: 'check', job: i }));
  const push = (e: Event) => {
    let i = events.length;
    while (i > 0 && events[i - 1].t > e.t) i--;
    events.splice(i, 0, e);
  };
  events.sort((a, b) => a.t - b.t);
  if (crash) push({ t: crash.atMs, kind: 'crash', job: crash.job });
  const jobs: QueueJobSim[] = plan.jobs.map((j, i) => ({ id: j.id, startMs: delays[i].queueMs, endMs: 0, skipped: false, files: [], billedMin: 0 }));
  const lanesLeft = plan.jobs.map(() => 0);
  const lastClaim = plan.jobs.map(() => 0);
  const dead = plan.jobs.map(() => false);
  const queue = [...order];
  const done = new Set<string>();
  /** files out on a lane and not yet done, with the job that has them */
  const out = new Map<string, number>();
  const parked: { job: number; lane: number }[] = [];
  /** the last time the coordinator heard from each job (check, claim, done) */
  const heard = plan.jobs.map(() => -Infinity);
  let testsDoneMs = 0;
  const end = (job: number, lane: number, t: number) => {
    lastClaim[job] = Math.max(lastClaim[job], t);
    if (--lanesLeft[job] === 0) jobs[job].endMs = lastClaim[job] + p.tailMs;
  };
  const give = (job: number, lane: number, t: number) => {
    const f = queue.shift()!;
    out.set(f, job);
    jobs[job].files.push(f);
    jobs[job].work ??= [t, t];
    const fin = t + unitMs(f) + p.fileMs;
    jobs[job].work![1] = Math.max(jobs[job].work![1], fin);
    push({ t: fin, kind: 'free', job, lane, done: f });
  };
  while (events.length) {
    const e = events.shift()!;
    if (e.kind === 'crash') {
      const job = jobs[e.job];
      // a runner lost before it was picked up, or after its job ended, changes nothing
      if (e.t < job.startMs || (job.endMs > 0 && job.endMs <= e.t)) continue;
      dead[e.job] = true;
      Object.assign(job, { endMs: e.t, crashed: true });
      for (let i = parked.length - 1; i >= 0; i--) if (parked[i].job === e.job) parked.splice(i, 1);
      // last heard from: its last request, or its last beat (half a beat before, on average);
      // the coordinator looks every leaseTickMs
      if (lease) push({ t: Math.max(heard[e.job], e.t - beatMs(lease) / 2) + lease + leaseTickMs / 2, kind: 'expire', job: e.job });
      continue;
    }
    if (e.kind === 'expire') {
      const back = [...out].filter(([, j]) => j === e.job).map(([f]) => f);
      for (const f of back) out.delete(f);
      queue.unshift(...back);
      while (parked.length && queue.length) {
        const w = parked.shift()!;
        give(w.job, w.lane, e.t);
      }
      continue;
    }
    if (dead[e.job]) continue;
    heard[e.job] = e.t;
    const j = plan.jobs[e.job];
    const cores = runnerOf(cloud, j.runner).cores;
    if (e.kind === 'check') {
      // under a lease, files still out count while no lane waits to take them back
      const left = queue.length + (lease && parked.length === 0 ? out.size : 0);
      if (left === 0) {
        jobs[e.job].skipped = true;
        jobs[e.job].endMs = delays[e.job].queueMs + p.skipMs;
        continue;
      }
      const lanes = j.workers ?? cores;
      lanesLeft[e.job] = lanes;
      const ready = delays[e.job].queueMs + delays[e.job].setupMs + p.preMs(cores);
      for (let l = 0; l < lanes; l++) push({ t: ready, kind: 'free', job: e.job, lane: l });
      continue;
    }
    if (e.done !== undefined && !done.has(e.done)) {
      done.add(e.done);
      out.delete(e.done);
      testsDoneMs = Math.max(testsDoneMs, e.t);
      if (lease && done.size === order.length) for (const w of parked.splice(0)) end(w.job, w.lane, e.t);
    }
    if (queue.length) give(e.job, e.lane, e.t);
    else if (lease && out.size > 0) parked.push({ job: e.job, lane: e.lane });
    else end(e.job, e.lane, e.t);
  }
  const complete = done.size === order.length;
  for (const job of jobs) job.endMs -= p.offsetMs;
  testsDoneMs -= p.offsetMs;
  const report = plan.report ?? 'run';
  // without every file's result there is no status (a lost runner's file, without a lease)
  const statusMs = report === 'run' ? undefined : complete ? testsDoneMs + p.statusMs : Infinity;
  if (report === 'cancel' && complete) {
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
  return { makespanMs, testsDoneMs: complete ? testsDoneMs : Infinity, statusMs, resultMs: statusMs ?? makespanMs, complete, billedMin: jobs.reduce((a, j) => a + j.billedMin, 0), cost, jobs };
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

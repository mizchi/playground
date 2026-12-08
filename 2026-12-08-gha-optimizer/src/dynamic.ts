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
// A plan that reports and leases: the waiting lanes also wait for the status to be posted; if the
// lane that should post it is lost, after reportMs the first waiting lane (or the first lane to
// ask after then) posts it instead.
//
// watchdog: the plan's watchdog workflow, which runs when the run ends neither successful nor
// cancelled (a lost runner fails it), after its own queue wait, and posts the status from the
// coordinator's results if the run did not: failure when some file has none.
//
// The parameters are what the emulated queue jobs showed (History.queueParams), times counted
// from the actrun process's start.
import type { CloudRun } from './cloud.ts';
import { drawDelays } from './cloud.ts';
import type { CloudSummary } from './cloud.ts';
import type { CloudModel, Delay, Plan } from './model.ts';
import { beatMs, leaseTickMs, reportMs, runnerOf, watchdogRunner } from './model.ts';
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
  /** the watchdog job's start to the status it posts */
  watchdogMs: number;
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
  /** the commit status (report = status or cancel), who posted it, and whether every file had a result */
  statusMs?: number;
  statusBy?: 'lane' | 'handoff' | 'watchdog';
  /** the run as GitHub concludes it (report plans): a lost runner fails it, a cancel request cancels it */
  conclusion?: 'success' | 'failure' | 'cancelled';
  /** the watchdog job, when it ran (billed in cost) */
  watchdog?: { startMs: number; endMs: number; billedMin: number };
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
  | { t: number; kind: 'expire'; job: number }
  /** the status is overdue (its lane was lost): the coordinator hands the duty on */
  | { t: number; kind: 'overdue'; job: -1 };

/**
 * lose a job's runner at atMs (the simulation's own time, before offsetMs is taken off); job 'last':
 * the runner of the job that hands in the last result, right then (before it posts the status)
 */
export type SimCrash = { job: number; atMs: number } | { job: 'last' };

/** the watchdog workflow's queue wait and runner setup (the emulated one has none: setupMs 0) */
export interface SimWatchdog {
  queueMs: number;
  setupMs?: number;
}

export function simulateQueue(plan: Plan, cloud: CloudModel, delays: Delay[], order: string[], unitMs: (f: string) => number, p: QueueParams, crash?: SimCrash, watchdog?: SimWatchdog): QueueSim {
  if (plan.jobs.length > cloud.concurrency) throw new Error(`${plan.name}: more jobs than the concurrency limit (${cloud.concurrency}), not modelled for queue plans`);
  const lease = plan.leaseMs ?? 0;
  const events: Event[] = plan.jobs.map((_, i) => ({ t: delays[i].queueMs + p.checkMs, kind: 'check', job: i }));
  const push = (e: Event) => {
    let i = events.length;
    while (i > 0 && events[i - 1].t > e.t) i--;
    events.splice(i, 0, e);
  };
  events.sort((a, b) => a.t - b.t);
  if (crash && crash.job !== 'last') push({ t: crash.atMs, kind: 'crash', job: crash.job });
  const report = plan.report ?? 'run';
  // under a lease, the waiting lanes wait for the status too
  const waitReport = !!lease && report !== 'run';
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
  /** when a lane posted the status (simulation time), and whether it took the duty over */
  let postedAt: number | undefined;
  let handoff = false;
  let overdue = false;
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
  const lose = (i: number, t: number) => {
    dead[i] = true;
    Object.assign(jobs[i], { endMs: t, crashed: true });
    for (let k = parked.length - 1; k >= 0; k--) if (parked[k].job === i) parked.splice(k, 1);
  };
  /** a lane posts the status at t: the waiting lanes end once it says so */
  const post = (t: number) => {
    postedAt = t + p.statusMs;
    for (const w of parked.splice(0)) end(w.job, w.lane, postedAt);
  };
  while (events.length) {
    const e = events.shift()!;
    if (e.kind === 'overdue') {
      if (postedAt !== undefined) continue;
      overdue = true;
      const w = parked.shift();
      if (w) {
        handoff = true;
        post(e.t);
        end(w.job, w.lane, postedAt!);
      }
      continue;
    }
    if (e.kind === 'crash') {
      const job = jobs[e.job];
      // a runner lost before it was picked up, or after its job ended, changes nothing
      if (e.t < job.startMs || (job.endMs > 0 && job.endMs <= e.t)) continue;
      lose(e.job, e.t);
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
      // (and, once the status is overdue, the duty of posting it)
      const left = queue.length + (lease && parked.length === 0 ? out.size + (overdue && postedAt === undefined ? 1 : 0) : 0);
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
      if (done.size === order.length) {
        if (crash?.job === 'last') {
          // the reporter is lost before it posts; the coordinator notices at a tick after reportMs
          lose(e.job, e.t);
          if (waitReport) push({ t: e.t + reportMs + leaseTickMs / 2, kind: 'overdue', job: -1 });
          continue;
        }
        if (report !== 'run') post(e.t);
        else if (lease) for (const w of parked.splice(0)) end(w.job, w.lane, e.t);
      }
    }
    if (queue.length) give(e.job, e.lane, e.t);
    else if (lease && (out.size > 0 || (waitReport && done.size === order.length && postedAt === undefined && !overdue))) parked.push({ job: e.job, lane: e.lane });
    else if (overdue && postedAt === undefined) {
      // the first lane to ask once the status is overdue posts it
      handoff = true;
      post(e.t);
      end(e.job, e.lane, postedAt!);
    } else end(e.job, e.lane, e.t);
  }
  const complete = done.size === order.length;
  // (a job that skips is quicker than actrun's overhead: it ends no earlier than it starts)
  for (const job of jobs) job.endMs = Math.max(job.startMs, job.endMs - p.offsetMs);
  testsDoneMs -= p.offsetMs;
  // without every file's result no lane posts a status (a lost runner's file without a lease, or a lost reporter)
  let statusMs = report === 'run' ? undefined : postedAt !== undefined ? postedAt - p.offsetMs : Infinity;
  let statusBy: QueueSim['statusBy'] = report === 'run' || postedAt === undefined ? undefined : handoff ? 'handoff' : 'lane';
  if (report === 'cancel' && postedAt !== undefined) {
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
  const sim: QueueSim = { makespanMs, testsDoneMs: complete ? testsDoneMs : Infinity, statusMs, resultMs: 0, complete, billedMin: jobs.reduce((a, j) => a + j.billedMin, 0), cost, jobs };
  if (report !== 'run') {
    sim.conclusion = report === 'cancel' && postedAt !== undefined ? 'cancelled' : jobs.some((j) => j.crashed) ? 'failure' : 'success';
    if (watchdog && sim.conclusion === 'failure') {
      const startMs = makespanMs + watchdog.queueMs;
      const endMs = startMs + (watchdog.setupMs ?? 0) + Math.max(0, p.watchdogMs - p.offsetMs);
      const billedMin = Math.ceil(Math.max(1, endMs - startMs) / 60000);
      sim.watchdog = { startMs, endMs, billedMin };
      sim.billedMin += billedMin;
      sim.cost += billedMin * runnerOf(cloud, watchdogRunner).rate;
      if (statusMs === Infinity) {
        statusMs = endMs;
        statusBy = 'watchdog';
      }
    }
    Object.assign(sim, { statusMs, statusBy });
  }
  sim.resultMs = statusMs ?? makespanMs;
  return sim;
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

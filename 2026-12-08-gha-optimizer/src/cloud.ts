// The cloud around the jobs: every job is queued at t = 0, takes a slot under the concurrency
// limit in plan order, waits in the queue for a runner, does the setup the emulation does not show,
// then runs (the job's own time, measured by the emulator or predicted). GitHub bills each job's
// runner time (setup and run, not the queue) rounded up to the minute.
//
// Runners are separate machines, so a job's own time does not depend on the other jobs: the
// makespan of a plan is a composition of independent job times and the cloud's random waits.
import type { CloudModel, Delay, LogNormal, Plan } from './model.ts';
import { runnerOf, watchdogRunner } from './model.ts';
import { normal, quantile, rng } from './random.ts';
import type { Rng } from './random.ts';

export interface CloudJob {
  id: string;
  queuedMs: number;
  startMs: number;
  setupMs: number;
  endMs: number;
  billedMin: number;
}

export interface CloudRun {
  makespanMs: number;
  billedMin: number;
  cost: number;
  jobs: CloudJob[];
}

const draw = (d: LogNormal, r: Rng) => d.medianMs * Math.exp(d.sigma * normal(r));
/** a queue wait: the run's common part (z) and the job's own */
const drawQueue = (d: LogNormal, corr: number, z: number, r: Rng) => d.medianMs * Math.exp(d.sigma * (Math.sqrt(corr) * z + Math.sqrt(1 - corr) * normal(r)));

/** One draw of each job's queue wait and setup (the run's common part of the wait first). */
export function drawDelays(plan: Plan, cloud: CloudModel, r: Rng): Delay[] {
  const z = normal(r);
  return plan.jobs.map((j) => ({ queueMs: drawQueue(cloud.queue[j.runner], cloud.queueCorr, z, r), setupMs: draw(cloud.setup[j.runner], r) }));
}

/** The queue wait of a plan's watchdog workflow: a separate run after the plan's, so its own draw. */
export function drawWatchdogQueue(cloud: CloudModel, r: Rng): number {
  return draw(cloud.queue[watchdogRunner], r);
}

/** The watchdog's queue wait and its runner's setup (as any job's, though it installs nothing). */
export function drawWatchdog(cloud: CloudModel, r: Rng): { queueMs: number; setupMs: number } {
  return { queueMs: drawWatchdogQueue(cloud, r), setupMs: draw(cloud.setup[watchdogRunner], r) };
}

/** One draw of the cloud for a plan whose jobs take jobMs(id) on their runner. */
export function cloudRun(plan: Plan, cloud: CloudModel, jobMs: (id: string) => number, r: Rng, delays = drawDelays(plan, cloud, r)): CloudRun {
  const slots: number[] = []; // end times of the jobs holding a slot
  const jobs: CloudJob[] = [];
  let cost = 0;
  for (const [i, j] of plan.jobs.entries()) {
    const runner = runnerOf(cloud, j.runner);
    // a slot frees when the earliest running job ends
    let eligible = 0;
    if (slots.length >= cloud.concurrency) {
      slots.sort((a, b) => a - b);
      eligible = slots.shift()!;
    }
    const startMs = eligible + delays[i].queueMs;
    const setupMs = delays[i].setupMs;
    const endMs = startMs + setupMs + jobMs(j.id);
    const billedMin = Math.ceil((endMs - startMs) / 60000);
    cost += billedMin * runner.rate;
    slots.push(endMs);
    jobs.push({ id: j.id, queuedMs: eligible, startMs, setupMs, endMs, billedMin });
  }
  return { makespanMs: Math.max(0, ...jobs.map((x) => x.endMs)), billedMin: jobs.reduce((a, x) => a + x.billedMin, 0), cost, jobs };
}

export interface CloudSummary {
  p50Ms: number;
  p90Ms: number;
  meanMs: number;
  /** mean billed minutes and cost over the draws */
  billedMin: number;
  cost: number;
}

/** Monte Carlo over the cloud's waits (the same seed draws the same waits for plans with the same number of jobs). */
export function cloudSummary(plan: Plan, cloud: CloudModel, jobMs: (id: string) => number, draws = 2000, seed = 1): CloudSummary {
  const r = rng(seed);
  const runs = Array.from({ length: draws }, () => cloudRun(plan, cloud, jobMs, r));
  const ms = runs.map((x) => x.makespanMs);
  return {
    p50Ms: quantile(ms, 0.5),
    p90Ms: quantile(ms, 0.9),
    meanMs: ms.reduce((a, b) => a + b, 0) / ms.length,
    billedMin: runs.reduce((a, x) => a + x.billedMin, 0) / runs.length,
    cost: runs.reduce((a, x) => a + x.cost, 0) / runs.length,
  };
}

// The cloud the optimizer plans for: runner types (cores, price), the jobs of a plan, and what
// the cloud adds around a job that a local runner (actrun) does not show: the wait in the queue
// and the part of the setup that actrun emulates locally (boot, real checkout, tool downloads).

export interface RunnerType {
  label: string;
  cores: number;
  /** price per billed minute, relative (GitHub bills each job rounded up to the minute) */
  rate: number;
}

/** One job of a plan: a runner type and the test files it runs. */
export interface JobSpec {
  id: string;
  runner: string;
  files: string[];
  /** run the suite's own --shard instead of a file list (the baseline people use) */
  shard?: { index: number; count: number };
  /**
   * vitest workers (--maxWorkers); unset = vitest's default for `run`, cores - 1 (at least 1).
   * For a queue job: the lanes taking files from the queue; unset = the runner's cores.
   */
  workers?: number;
  /** take files from the shared queue (a coordinator) instead of a fixed list */
  queue?: boolean;
}

/** vitest's default worker count for `vitest run` (getDefaultMaxWorkers) */
export const defaultWorkers = (cores: number) => Math.max(cores - 1, 1);

/**
 * How a queue plan reports its result: when every job has ended (the workflow run, the default),
 * as a commit status from the lane that finishes the last file (`status`), or that and then
 * cancelling the run's remaining jobs (`cancel`).
 */
export type Report = 'run' | 'status' | 'cancel';

export interface Plan {
  name: string;
  jobs: JobSpec[];
  report?: Report;
  /**
   * queue plans: a job's files go back to the queue when the job has not been heard from for this
   * long (it beats every leaseMs / 5), and lanes that find the queue empty wait while files are
   * still out, to take them if they come back. Without it, a lost runner's file never gets a result
   */
  leaseMs?: number;
}

/** how often a queue job beats under a lease, and how often the coordinator looks for expired ones */
export const beatMs = (leaseMs: number) => leaseMs / 5;
export const leaseTickMs = 250;
/** a parked claim is answered "ask again" after this long, so that no request waits for minutes */
export const parkMs = 20_000;
/**
 * under a lease: the lane that brings the last result has this long to confirm that it posted the
 * commit status; after that, a waiting lane is asked to post it
 */
export const reportMs = 5000;
/** the runner of the watchdog workflow, which posts the status when a run ended without one */
export const watchdogRunner = 'linux-1c';

/** median * exp(sigma * N(0, 1)), in ms */
export interface LogNormal {
  medianMs: number;
  sigma: number;
}

export interface CloudModel {
  runners: RunnerType[];
  /** wait from the job being queued to a runner picking it up, per runner label */
  queue: Record<string, LogNormal>;
  /** setup on a real runner that the local emulation does not show (boot, checkout, downloads) */
  setup: Record<string, LogNormal>;
  /** most jobs running at once (the plan's concurrency limit) */
  concurrency: number;
  /**
   * share of the queue wait's log-variance common to all jobs of a run (0..1): waits are long for
   * everyone when the runners are busy. 0 = each job waits independently.
   */
  queueCorr: number;
  /** from a request to cancel the workflow run to its jobs having stopped (and queued ones dropped) */
  cancelMs: number;
}

/** One job's draw of the cloud's waits. */
export interface Delay {
  /** queued to picked up by a runner */
  queueMs: number;
  /** the cloud's setup that the local emulation does not show */
  setupMs: number;
}

/** What one job took, measured on the emulated runner or predicted. */
export interface JobTiming {
  id: string;
  ms: number;
}

export const runnerOf = (cloud: CloudModel, label: string) => {
  const r = cloud.runners.find((x) => x.label === label);
  if (!r) throw new Error(`unknown runner ${label}`);
  return r;
};

/** Defaults: a 1-, 2- and 4-core Linux runner priced by cores, waits and setups assumed (no history yet). */
export const defaultCloud = (): CloudModel => ({
  runners: [
    { label: 'linux-1c', cores: 1, rate: 1 },
    { label: 'linux-2c', cores: 2, rate: 2 },
    { label: 'linux-4c', cores: 4, rate: 4 },
  ],
  queue: {
    'linux-1c': { medianMs: 8000, sigma: 1 },
    'linux-2c': { medianMs: 8000, sigma: 1 },
    'linux-4c': { medianMs: 8000, sigma: 1 },
  },
  setup: {
    'linux-1c': { medianMs: 20000, sigma: 0.3 },
    'linux-2c': { medianMs: 20000, sigma: 0.3 },
    'linux-4c': { medianMs: 20000, sigma: 0.3 },
  },
  concurrency: 20,
  queueCorr: 0,
  cancelMs: 5000,
});

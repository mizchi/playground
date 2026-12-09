// The emulated runners: each job of a plan runs in its own actrun process (`--job`), in a fresh
// clone (`--workspace-mode tmp`), pinned to as many cores as its runner type has (taskset), so
// that it sees the runner's core count (nproc, vitest's workers).
//
// emulate(): jobs run side by side when the machine has free cores; the cloud's queue and setup
// are added later (cloud.ts), so the order and overlap here do not matter as long as jobs do not
// share cores.
// race(): all jobs of the plan run at once, each started after its own queue wait and with its
// own setup (a sleep), as drawn from the cloud model. Needed for queue plans, whose jobs share
// the work through the coordinator, so their times depend on when each one starts. A queue plan
// that reports its result as a commit status talks to a stand-in GitHub API (fakegithub.ts); when
// it asks to cancel the run, the jobs still queued are dropped and the running ones stopped after
// cloud.cancelMs, as GitHub would. A race can lose a runner on purpose (`crash`): the job's
// actrun process group is killed (SIGKILL) a moment after the job's k-th file, as when a runner
// goes away mid-file; under a lease the coordinator hands that file to another lane.
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import type { CloudModel, Delay, JobSpec, Plan } from './model.ts';
import { runnerOf, watchdogRunner } from './model.ts';
import { startFakeGitHub } from './fakegithub.ts';
import type { ApiEvent } from './fakegithub.ts';
import { startCoordinator } from './queue.ts';
import type { QueueEvent } from './queue.ts';
import { STEP, watchdogYaml, workflowYaml } from './workflow.ts';
import type { EmulationOptions } from './workflow.ts';

export interface UnitResult {
  path: string;
  /** the file's time as vitest reports it */
  ms: number;
  status: string;
  /** queue jobs: the lane's time for the file, from asking vitest to run it to the result */
  laneMs?: number;
}

export interface JobResult {
  id: string;
  runner: string;
  cores: number;
  files: string[];
  shard?: JobSpec['shard'];
  queue?: boolean;
  /** the actrun process, start to exit */
  wallMs: number;
  /** step durations from actrun's run record, in workflow order */
  steps: { id: string; status: string; ms: number }[];
  units: UnitResult[];
  ok: boolean;
}

export interface EmulatedRun {
  plan: Plan;
  startedAt: string;
  jobs: JobResult[];
}

export interface RaceJob extends JobResult {
  delay: Delay;
  /** when the actrun process started (null: cancelled while queued) and ended, from the run's start */
  spawnMs: number | null;
  endMs: number;
  /** a queue job that found the queue empty and skipped its setup and tests */
  skipped: boolean;
  /** stopped by the run's cancellation: before a runner picked it up, or while it ran */
  cancelled?: 'queued' | 'running';
  /** its runner was lost on purpose (RaceRun.crash) */
  crashed?: boolean;
}

/**
 * lose job's runner delayMs after the coordinator hands it its afterClaims-th file; job 'last': the
 * runner of the lane that hands in the suite's last result, right then (before it posts the status)
 */
export interface Crash {
  job: string;
  afterClaims: number;
  delayMs: number;
  /** when the runner was killed, from the run's start, and whose it was (set by the race) */
  atMs?: number;
  lost?: string;
}

/** the plan's watchdog workflow (on: workflow_run, completed), for plans that post a commit status */
export interface RaceWatchdog {
  /** the plan's run, as GitHub would conclude it: the watchdog runs unless success or cancelled */
  conclusion: 'success' | 'failure' | 'cancelled';
  ran: boolean;
  /** its queue wait after the run ended (drawn), and when it started and ended, from the run's start */
  queueMs: number;
  spawnMs?: number;
  endMs?: number;
  ok?: boolean;
  /** the status it posted (none: the run had posted one) */
  state?: string;
}

export interface RaceRun {
  plan: Plan;
  startedAt: string;
  /** which draw of the delays (cloud model, seed) */
  draw: { seed: number; index: number; queue: string; setup: string };
  jobs: RaceJob[];
  /** queue plans: the order the coordinator handed out files in, and its log */
  order?: string[];
  events?: QueueEvent[];
  /** the stand-in GitHub API's log: the commit status and the cancel request */
  api?: ApiEvent[];
  /** every job has ended (or been dropped) */
  makespanMs: number;
  /** when the commit status came (report = status or cancel), and who posted it */
  statusMs?: number;
  statusBy?: 'lane' | 'handoff' | 'watchdog';
  watchdog?: RaceWatchdog;
  /** report = cancel: the assumed time from the cancel request to the jobs being stopped */
  cancelMs?: number;
  crash?: Crash;
}

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
// The emulation needs mizchi/actrun#45 (main 0c70cec or later): before it, the setup-node shim
// loops on itself and actions/cache's key loses its ${{ }}. No release on npm has it yet, so
// ACTRUN_BIN names a build of main; the npm one (0.32.x) is refused rather than left to hang.
const actrun = process.env.ACTRUN_BIN ?? join(root, 'node_modules/.bin/actrun');

function checkActrun() {
  if (process.env.ACTRUN_BIN) return;
  const { version } = JSON.parse(readFileSync(join(root, 'node_modules/@mizchi/actrun/package.json'), 'utf8'));
  const [major, minor, patch] = version.split('.').map(Number);
  if (major === 0 && (minor < 32 || (minor === 32 && patch <= 1)))
    throw new Error(`actrun ${version} lacks mizchi/actrun#45: set ACTRUN_BIN to a build of its main (see README)`);
}

function commitWorkflow(repo: string, yaml: string, watchdog?: string) {
  const dir = join(repo, '.github/workflows');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plan.yml'), yaml);
  copyFileSync(join(root, 'src/runner/queue-run.mjs'), join(repo, '.github/queue-run.mjs'));
  if (watchdog) {
    writeFileSync(join(dir, 'watchdog.yml'), watchdog);
    copyFileSync(join(root, 'src/runner/queue-watchdog.mjs'), join(repo, '.github/queue-watchdog.mjs'));
  } else rmSync(join(dir, 'watchdog.yml'), { force: true });
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  git('add', '.github');
  try {
    git('-c', 'user.email=fixture@localhost', '-c', 'user.name=fixture', 'commit', '-qm', 'plan');
  } catch {
    // unchanged workflow: nothing to commit
  }
}

function runJob(repo: string, out: string, job: JobSpec, cores: number[], cacheRoot: string, onSpawn?: (p: ChildProcess) => void, workflow = 'plan.yml'): Promise<JobResult & { cpus: number[] }> {
  const dir = join(out, job.id);
  mkdirSync(dir, { recursive: true });
  const args = ['-c', cores.join(','), actrun, 'workflow', 'run', `.github/workflows/${workflow}`, '--job', job.id,
    '--run-root', join(dir, 'runs'), '--workspace', join(dir, 'ws'), '--cache-root', cacheRoot, '--trust', '--workspace-mode', 'tmp'];
  const t0 = performance.now();
  return new Promise((resolve) => {
    // its own process group, so that a cancellation can stop actrun and everything it started
    const p = spawn('taskset', args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    onSpawn?.(p);
    const log: Buffer[] = [];
    p.stdout.on('data', (b) => log.push(b));
    p.stderr.on('data', (b) => log.push(b));
    p.on('close', (code) => {
      const wallMs = performance.now() - t0;
      writeFileSync(join(dir, 'actrun.log'), Buffer.concat(log));
      const runs = existsSync(join(dir, 'runs')) ? readdirSync(join(dir, 'runs')) : [];
      let run = { steps: [] as { id: string; status: string; duration_ms: number }[] };
      try {
        run = JSON.parse(readFileSync(join(dir, 'runs', runs[0], 'run.json'), 'utf8'));
      } catch {
        // stopped before actrun wrote its record
      }
      const steps = (run.steps as { id: string; status: string; duration_ms: number }[]).map((s) => ({ id: s.id, status: s.status, ms: s.duration_ms }));
      const tasks = join(dir, 'runs', runs[0] ?? '', 'tasks');
      const logs = existsSync(tasks) ? readdirSync(tasks).filter((f) => f.endsWith('.stdout.log')).map((f) => readFileSync(join(tasks, f), 'utf8')) : [];
      const units = logs.flatMap((s) => s.split('\n')).filter((l) => l.startsWith('UNIT ')).map((l) => {
        const [, path, ms, status, laneMs] = l.split(' ');
        const u: UnitResult = { path: path.slice(path.indexOf('/tests/') + 1), ms: Number(ms), status };
        if (laneMs !== undefined) u.laneMs = Number(laneMs);
        return u;
      });
      resolve({ id: job.id, runner: job.runner, cores: cores.length, cpus: cores, files: job.files, shard: job.shard, queue: job.queue, wallMs, steps, units, ok: code === 0 && units.every((u) => u.status === 'passed') });
    });
  });
}

/** Run every job of the plan on emulated runners; returns when all have finished. */
export async function emulate(plan: Plan, cloud: CloudModel, repo: string, out: string, cacheRoot: string): Promise<EmulatedRun> {
  checkActrun();
  if (plan.jobs.some((j) => j.queue)) throw new Error(`${plan.name}: queue plans need race (their jobs share the work)`);
  commitWorkflow(repo, workflowYaml(plan, cloud));
  mkdirSync(out, { recursive: true });
  const machine = availableParallelism();
  const free = Array.from({ length: machine }, (_, i) => i);
  const queue = [...plan.jobs].sort((a, b) => runnerOf(cloud, b.runner).cores - runnerOf(cloud, a.runner).cores);
  for (const j of queue) if (runnerOf(cloud, j.runner).cores > machine) throw new Error(`${j.runner} needs more cores than this machine has (${machine})`);
  const results: JobResult[] = [];
  const startedAt = new Date().toISOString();
  await new Promise<void>((done) => {
    let running = 0;
    const next = () => {
      // first job that fits the free cores (largest first)
      for (let i = 0; i < queue.length; i++) {
        const need = runnerOf(cloud, queue[i].runner).cores;
        if (need > free.length) continue;
        const job = queue.splice(i, 1)[0];
        const cores = free.splice(0, need);
        running++;
        runJob(repo, out, job, cores, cacheRoot).then((r) => {
          free.push(...r.cpus);
          free.sort((a, b) => a - b);
          const { cpus: _, ...rest } = r;
          results.push(rest);
          running--;
          if (!queue.length && !running) done();
          else next();
        });
        i = -1;
      }
    };
    next();
  });
  const order = new Map(plan.jobs.map((j, i) => [j.id, i]));
  results.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const run: EmulatedRun = { plan, startedAt, jobs: results };
  writeFileSync(join(out, 'result.json'), JSON.stringify(run, null, 2) + '\n');
  return run;
}

/**
 * Run all jobs of the plan at once, job i starting after delays[i].queueMs and sleeping
 * delays[i].setupMs after its local setup. Queue jobs take files from a coordinator in `order`.
 */
export async function race(plan: Plan, cloud: CloudModel, repo: string, out: string, cacheRoot: string, delays: Delay[], order: string[], draw: RaceRun['draw'], crash?: Crash, watchdogQueueMs = 0): Promise<RaceRun> {
  checkActrun();
  const machine = availableParallelism();
  const need = plan.jobs.reduce((a, j) => a + runnerOf(cloud, j.runner).cores, 0);
  if (need > machine) throw new Error(`${plan.name} needs ${need} cores at once, this machine has ${machine}`);
  const hasQueue = plan.jobs.some((j) => j.queue);
  const reports = hasQueue && !!plan.report && plan.report !== 'run';
  const pending = new Map<number, () => void>();
  const running = new Map<number, ChildProcess>();
  const stopped = new Set<number>();
  const lost = new Set<number>();
  const crashed = crash ? { ...crash } : undefined;
  if (crash && crash.job !== 'last' && !plan.jobs.some((j) => j.id === crash.job)) throw new Error(`no job ${crash.job} to crash in ${plan.name}`);
  if (crash?.job === 'last' && !reports) throw new Error(`${plan.name} posts no status: nothing to lose with the reporter`);
  const kill = (job: string) => {
    const i = plan.jobs.findIndex((j) => j.id === job);
    const p = running.get(i);
    if (!p || !crashed) return;
    crashed.atMs = performance.now() - t0;
    crashed.lost = job;
    lost.add(i);
    try {
      process.kill(-p.pid!, 'SIGKILL');
    } catch {
      // already gone
    }
  };
  let claims = 0;
  const coord = hasQueue
    ? await startCoordinator(order, {
        leaseMs: plan.leaseMs,
        report: reports,
        onEvent: (e) => {
          if (!crashed || crashed.atMs !== undefined) return;
          // the reporter: killed before the coordinator answers its last result (it never posts)
          if (crashed.job === 'last') return void (e.kind === 'last' && kill(e.job));
          if (e.kind !== 'claim' || e.job !== crashed.job || !e.file || ++claims !== crashed.afterClaims) return;
          setTimeout(() => kill(crashed.job), crashed.delayMs);
        },
      })
    : undefined;
  // a cancel request: after cloud.cancelMs, drop the queued jobs and stop the running ones
  let t0 = performance.now();
  let cancelledAt: number | undefined;
  let cancelAsked = false;
  const cancel = () => {
    cancelAsked = true;
    setTimeout(() => {
      cancelledAt = performance.now() - t0;
      for (const drop of [...pending.values()]) drop();
      for (const [i, p] of running) {
        stopped.add(i);
        try {
          process.kill(-p.pid!, 'SIGTERM');
        } catch {
          // already gone
        }
      }
    }, cloud.cancelMs);
  };
  const api = reports ? await startFakeGitHub(cancel) : undefined;
  const startedAt = new Date().toISOString();
  const emu: EmulationOptions = { queueUrl: coord?.url, githubApi: api?.url, runStartedAt: startedAt, setupMs: Object.fromEntries(plan.jobs.map((j, i) => [j.id, delays[i].setupMs])) };
  commitWorkflow(repo, workflowYaml(plan, cloud, emu), reports ? watchdogYaml(plan, emu) : undefined);
  mkdirSync(out, { recursive: true });
  t0 = performance.now();
  coord?.start(t0);
  api?.start(t0);
  let next = 0;
  const jobs = await Promise.all(
    plan.jobs.map((j, i) => {
      const cpus = Array.from({ length: runnerOf(cloud, j.runner).cores }, () => next++);
      return new Promise<RaceJob>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(i);
          const spawnMs = performance.now() - t0;
          runJob(repo, out, j, cpus, cacheRoot, (p) => running.set(i, p)).then(({ cpus: _, ...r }) => {
            running.delete(i);
            const test = r.steps.find((s) => s.id === `${j.id}/${STEP.test}`);
            const job: RaceJob = { ...r, delay: delays[i], spawnMs, endMs: spawnMs + r.wallMs, skipped: !!j.queue && test?.status === 'skipped' };
            if (stopped.has(i)) Object.assign(job, { cancelled: 'running', ok: r.units.every((u) => u.status === 'passed') });
            if (lost.has(i)) Object.assign(job, { crashed: true, ok: false });
            resolve(job);
          });
        }, delays[i].queueMs);
        pending.set(i, () => {
          clearTimeout(timer);
          pending.delete(i);
          resolve({ id: j.id, runner: j.runner, cores: cpus.length, files: j.files, shard: j.shard, queue: j.queue, wallMs: 0, steps: [], units: [], ok: true, delay: delays[i], spawnMs: null, endMs: cancelledAt!, skipped: false, cancelled: 'queued' });
        });
      });
    }),
  );
  const makespanMs = Math.max(...jobs.map((j) => j.endMs));
  let watchdog: RaceWatchdog | undefined;
  if (reports) {
    // GitHub's conclusion: a failed or lost job fails the run, unless the run was cancelled
    const conclusion = cancelAsked ? 'cancelled' : jobs.some((j) => !j.ok && !j.cancelled) ? 'failure' : 'success';
    watchdog = { conclusion, ran: conclusion === 'failure', queueMs: watchdogQueueMs };
    if (watchdog.ran) {
      await new Promise((r) => setTimeout(r, Math.max(0, makespanMs + watchdogQueueMs - (performance.now() - t0))));
      const spawnMs = performance.now() - t0;
      const wj: JobSpec = { id: 'watchdog', runner: watchdogRunner, files: [] };
      const r = await runJob(repo, out, wj, [0], cacheRoot, undefined, 'watchdog.yml');
      const state = api!.events.find((e) => e.kind === 'status' && e.by === 'emulated-watchdog')?.state;
      Object.assign(watchdog, { spawnMs, endMs: spawnMs + r.wallMs, ok: r.ok, ...(state ? { state } : {}) });
    }
  }
  await coord?.close();
  await api?.close();
  const run: RaceRun = { plan, startedAt, draw, jobs, makespanMs };
  if (coord) Object.assign(run, { order, events: coord.events });
  if (crashed) run.crash = crashed;
  if (api) {
    const status = api.events.find((e) => e.kind === 'status');
    Object.assign(run, { api: api.events, statusMs: status?.t, watchdog });
    if (status) run.statusBy = status.by === 'emulated-watchdog' ? 'watchdog' : coord!.events.some((e) => e.kind === 'handoff' && e.t <= status.t) ? 'handoff' : 'lane';
    if (plan.report === 'cancel') run.cancelMs = cloud.cancelMs;
  }
  writeFileSync(join(out, 'result.json'), JSON.stringify(run, null, 2) + '\n');
  return run;
}

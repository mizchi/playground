// The emulated runners: each job of a plan runs in its own actrun process (`--job`), in a fresh
// clone (`--workspace-mode tmp`), pinned to as many cores as its runner type has (taskset), so
// that it sees the runner's core count (nproc, vitest's workers). Jobs run side by side when the
// machine has free cores; the cloud's queue and setup are added later (cloud.ts), so the order
// and overlap here do not matter as long as jobs do not share cores.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { CloudModel, JobSpec, Plan } from './model.ts';
import { runnerOf } from './model.ts';
import { TEST_STEP, workflowYaml } from './workflow.ts';

export interface UnitResult {
  path: string;
  ms: number;
  status: string;
}

export interface JobResult {
  id: string;
  runner: string;
  cores: number;
  files: string[];
  shard?: JobSpec['shard'];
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

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const actrun = join(root, 'node_modules/.bin/actrun');

function commitWorkflow(repo: string, yaml: string) {
  const dir = join(repo, '.github/workflows');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plan.yml'), yaml);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  git('add', '.github/workflows/plan.yml');
  try {
    git('-c', 'user.email=fixture@localhost', '-c', 'user.name=fixture', 'commit', '-qm', 'plan');
  } catch {
    // unchanged workflow: nothing to commit
  }
}

function runJob(repo: string, out: string, job: JobSpec, cores: number[], cacheRoot: string): Promise<JobResult & { cpus: number[] }> {
  const dir = join(out, job.id);
  mkdirSync(dir, { recursive: true });
  const args = ['-c', cores.join(','), actrun, 'workflow', 'run', '.github/workflows/plan.yml', '--job', job.id,
    '--run-root', join(dir, 'runs'), '--workspace', join(dir, 'ws'), '--cache-root', cacheRoot, '--trust', '--workspace-mode', 'tmp'];
  const t0 = performance.now();
  return new Promise((resolve) => {
    // actrun's setup-node shim runs `node` by name, which finds the shim itself and loops: give it the real one
    const p = spawn('taskset', args, { cwd: repo, env: { ...process.env, ACTRUN_NODE_BIN: process.execPath }, stdio: ['ignore', 'pipe', 'pipe'] });
    const log: Buffer[] = [];
    p.stdout.on('data', (b) => log.push(b));
    p.stderr.on('data', (b) => log.push(b));
    p.on('close', (code) => {
      const wallMs = performance.now() - t0;
      writeFileSync(join(dir, 'actrun.log'), Buffer.concat(log));
      const runs = existsSync(join(dir, 'runs')) ? readdirSync(join(dir, 'runs')) : [];
      const run = runs.length ? JSON.parse(readFileSync(join(dir, 'runs', runs[0], 'run.json'), 'utf8')) : { steps: [] };
      const steps = (run.steps as { id: string; status: string; duration_ms: number }[]).map((s) => ({ id: s.id, status: s.status, ms: s.duration_ms }));
      const testLog = join(dir, 'runs', runs[0] ?? '', 'tasks', `${job.id}__step_${TEST_STEP}.stdout.log`);
      const units = existsSync(testLog)
        ? readFileSync(testLog, 'utf8').split('\n').filter((l) => l.startsWith('UNIT ')).map((l) => {
            const [, path, ms, status] = l.split(' ');
            return { path: path.slice(path.indexOf('/tests/') + 1), ms: Number(ms), status };
          })
        : [];
      resolve({ id: job.id, runner: job.runner, cores: cores.length, cpus: cores, files: job.files, shard: job.shard, wallMs, steps, units, ok: code === 0 && units.every((u) => u.status === 'passed') });
    });
  });
}

/** Run every job of the plan on emulated runners; returns when all have finished. */
export async function emulate(plan: Plan, cloud: CloudModel, repo: string, out: string, cacheRoot: string): Promise<EmulatedRun> {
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

// node src/cli.ts emulate <plan>...      run plans on emulated runners (actrun), save to results/runs/
// node src/cli.ts plan [cloud flags]     candidates with predicted p50/p90/cost, and the Pareto front
// node src/cli.ts validate [cloud flags] each saved run: predicted vs measured job times (history
//                                        from the other runs), and the cloud outcome of both
// node src/cli.ts race [--draws 6] [--seed 1] [--crash t2:3[:1] | last] <plan>...
//                                        run the plans at once on emulated runners, each job after
//                                        its own drawn queue wait and setup (the same draws for
//                                        every plan), save to results/races/; --crash loses job
//                                        t2's runner 1s after its 3rd file, or (last) the runner
//                                        that hands in the last result, before it posts the status
// node src/cli.ts race-report [cloud flags]
//                                        each race: measured vs predicted makespan (history from
//                                        the other runs and races), and the plans side by side
// Plans are named split-runner-xN[-wK][-status|-cancel][-leaseS]: split = shard (vitest --shard), name
// (equal count in name order), lpt (history, longest first) or queue (files from a coordinator,
// longest first); runner = linux-1c|linux-2c|linux-4c; N jobs; K workers (queue: lanes).
// Queue plans may report the result as a commit status when the last file is done (-status), and
// then cancel the run's other jobs (-cancel); plan --report run,status,cancel compares them.
// -leaseS: the coordinator takes a job's files back when it has not beaten for S seconds.
// Cloud flags: --queue-s 8 --queue-sigma 1 --queue-corr 0 --setup-s 20 --setup-sigma 0.3
//              --concurrency 20 --cancel-s 5 (status to cancelled jobs)
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { cloudSummary, drawDelays, drawWatchdogQueue } from './cloud.ts';
import { simulateQueue } from './dynamic.ts';
import { emulate, race } from './emulator.ts';
import type { Crash, EmulatedRun, RaceRun } from './emulator.ts';
import { defaultCloud, runnerOf, watchdogRunner } from './model.ts';
import type { CloudModel, Report } from './model.ts';
import { candidates, evaluate, pareto, parseShape, buildPlan } from './planner.ts';
import { History, loadFixture, queueOrder } from './predict.ts';
import { rng } from './random.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const repo = join(root, 'work/repo');
const runsDir = join(root, 'results/runs');
const racesDir = join(root, 'results/races');

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'queue-s': { type: 'string', default: '8' },
    'queue-sigma': { type: 'string', default: '1' },
    'setup-s': { type: 'string', default: '20' },
    'setup-sigma': { type: 'string', default: '0.3' },
    concurrency: { type: 'string', default: '20' },
    'queue-corr': { type: 'string', default: '0' },
    'max-jobs': { type: 'string', default: '8' },
    draws: { type: 'string', default: '2000' },
    top: { type: 'string', default: '12' },
    seed: { type: 'string', default: '1' },
    'cancel-s': { type: 'string', default: '5' },
    report: { type: 'string', default: 'run' },
    crash: { type: 'string' },
  },
});
const [cmd, ...args] = positionals;

function cloudFromFlags(): CloudModel {
  const c = defaultCloud();
  for (const r of c.runners) {
    c.queue[r.label] = { medianMs: Number(values['queue-s']) * 1000, sigma: Number(values['queue-sigma']) };
    c.setup[r.label] = { medianMs: Number(values['setup-s']) * 1000, sigma: Number(values['setup-sigma']) };
  }
  c.concurrency = Number(values.concurrency);
  c.queueCorr = Number(values['queue-corr']);
  c.cancelMs = Number(values['cancel-s']) * 1000;
  return c;
}

const load = <T,>(dir: string): (T & { file: string })[] =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => ({ ...JSON.parse(readFileSync(join(dir, f), 'utf8')), file: f })) : [];
const loadRuns = () => load<EmulatedRun>(runsDir);
const loadRaces = () => load<RaceRun>(racesDir);

/** history from the saved runs and races (in time order: the EWMA weighs the later ones more) */
function historyOf(runs: (EmulatedRun | RaceRun)[]) {
  const fx = loadFixture(repo);
  const h = new History();
  for (const r of [...runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) h.observe(r, fx);
  return { h, fx };
}
const everything = () => [...loadRuns(), ...loadRaces()];

const s = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

if (cmd === 'emulate') {
  const cloud = cloudFromFlags();
  mkdirSync(runsDir, { recursive: true });
  for (const name of args) {
    const { h, fx } = historyOf(everything());
    const plan = buildPlan(parseShape(name), fx, h);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const t0 = performance.now();
    const run = await emulate(plan, cloud, repo, join(root, 'work/emulate', `${stamp}-${name}`), join(root, 'work/cache'));
    writeFileSync(join(runsDir, `${stamp}-${name}.json`), JSON.stringify(run, null, 2) + '\n');
    const bad = run.jobs.filter((j) => !j.ok).map((j) => j.id);
    console.log(`${name}: ${run.jobs.length} jobs in ${s(performance.now() - t0)}; job times ${run.jobs.map((j) => s(j.steps.reduce((a, x) => a + x.ms, 0))).join(' ')}${bad.length ? `; FAILED ${bad.join(' ')}` : ''}`);
  }
} else if (cmd === 'plan') {
  const cloud = cloudFromFlags();
  const { h, fx } = historyOf(everything());
  const reports = values.report!.split(',') as Report[];
  const all = candidates(cloud, Number(values['max-jobs']), undefined, reports).map((shape) => evaluate(shape, cloud, fx, h, Number(values.draws)));
  const row = (e: (typeof all)[number]) => `| ${e.plan.name} | ${s(e.longestJobMs)} | ${s(e.cloud.p50Ms)} | ${s(e.cloud.p90Ms)} | ${e.cloud.billedMin.toFixed(1)} | ${e.cloud.cost.toFixed(1)} |`;
  const head = '| plan | longest job | p50 | p90 | billed min | cost |\n|---|---:|---:|---:|---:|---:|';
  console.log(`cloud: queue ${values['queue-s']}s x exp(${values['queue-sigma']} N, ${values['queue-corr']} of it shared by the run), setup ${values['setup-s']}s x exp(${values['setup-sigma']} N), ${cloud.concurrency} at once; history from ${loadRuns().length} runs and ${loadRaces().length} races\n`);
  console.log(`## fastest by p90\n\n${head}\n${[...all].sort((a, b) => a.cloud.p90Ms - b.cloud.p90Ms).slice(0, Number(values.top)).map(row).join('\n')}\n`);
  console.log(`## Pareto front (p90 vs cost)\n\n${head}\n${pareto(all).map(row).join('\n')}`);
} else if (cmd === 'validate') {
  const cloud = cloudFromFlags();
  const runs = loadRuns();
  console.log('| run | jobs | longest job: measured | predicted | error | p90: measured jobs | predicted jobs | error |\n|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const run of runs) {
    const { h, fx } = historyOf(runs.filter((r) => r.file !== run.file));
    const measured = new Map(run.jobs.map((j) => [j.id, j.steps.reduce((a, x) => a + x.ms, 0)]));
    const predicted = new Map(run.plan.jobs.map((j) => [j.id, h.jobMs(j, cloud, fx)]));
    const m = cloudSummary(run.plan, cloud, (id) => measured.get(id)!, Number(values.draws));
    const p = cloudSummary(run.plan, cloud, (id) => predicted.get(id)!, Number(values.draws));
    const lm = Math.max(...measured.values());
    const lp = Math.max(...predicted.values());
    const err = (a: number, b: number) => `${a >= b ? '+' : ''}${(((a - b) / b) * 100).toFixed(0)}%`;
    console.log(`| ${run.plan.name} | ${run.jobs.length} | ${s(lm)} | ${s(lp)} | ${err(lp, lm)} | ${s(m.p90Ms)} | ${s(p.p90Ms)} | ${err(p.p90Ms, m.p90Ms)} |`);
  }
} else if (cmd === 'race') {
  const cloud = cloudFromFlags();
  mkdirSync(racesDir, { recursive: true });
  const draws = Number(values.draws === '2000' ? 6 : values.draws);
  const seed = Number(values.seed);
  let crash: Crash | undefined;
  if (values.crash) {
    const [job, after, delay] = values.crash.split(':');
    crash = job === 'last' ? { job, afterClaims: 0, delayMs: 0 } : { job, afterClaims: Number(after ?? 3), delayMs: Number(delay ?? 1) * 1000 };
  }
  for (let d = 0; d < draws; d++) {
    // rotate the plans' order from draw to draw, so that drift does not favour one
    const names = args.map((_, i) => args[(i + d) % args.length]);
    for (const name of names) {
      const { h, fx } = historyOf(everything());
      const plan = buildPlan(parseShape(name), fx, h);
      // the same seed draws the same waits for job i in every plan (the draws are made job by job)
      const delays = drawDelays(plan, cloud, rng(seed * 1000 + d));
      const order = queueOrder(fx, h);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const draw = { seed, index: d, queue: `${values['queue-s']}s σ${values['queue-sigma']} corr ${values['queue-corr']}`, setup: `${values['setup-s']}s σ${values['setup-sigma']}` };
      const tag = `${stamp}-d${d}-${name}${crash ? `-crash-${crash.job}` : ''}`;
      // the watchdog workflow's queue wait (a run of its own, after the plan's)
      const watchdogQueueMs = drawWatchdogQueue(cloud, rng(seed * 1000 + d + 500));
      const run = await race(plan, cloud, repo, join(root, 'work/race', tag), join(root, 'work/cache'), delays, order, draw, crash, watchdogQueueMs);
      writeFileSync(join(racesDir, `${tag}.json`), JSON.stringify(run, null, 2) + '\n');
      // queue plans: the coordinator's first results (a lost runner may not have printed its files)
      const ran = run.events ? run.events.filter((e) => e.kind === 'done' && !e.dup).map((e) => e.file!) : run.jobs.flatMap((j) => j.units.map((u) => u.path));
      const bad = run.jobs.filter((j) => !j.ok).map((j) => j.id);
      const missing = ran.length !== fx.files.length || new Set(ran).size !== fx.files.length;
      const what = (j: RaceRun['jobs'][number]) =>
        j.crashed ? `LOST at ${s(run.crash!.atMs!)} (${j.units.length} files${run.crash!.job === 'last' ? ', the reporter' : ''})` : j.cancelled ? `cancelled (${j.cancelled}, ${j.units.length} files)` : j.skipped ? 'skipped' : `${j.units.length} files`;
      const expired = (run.events ?? []).filter((e) => e.kind === 'expire').map((e) => `${e.file} of ${e.job} back at ${s(e.t)}`);
      const dups = (run.events ?? []).filter((e) => e.kind === 'done' && e.dup).length;
      const jobs = run.jobs.map((j) => `${j.id} q ${s(j.delay.queueMs)} setup ${s(j.delay.setupMs)} end ${s(j.endMs)} ${what(j)}`).join(', ');
      const st = run.api?.find((e) => e.kind === 'status');
      const status = !run.api ? '' : !st ? ' (NO STATUS)' : ` (status ${s(st.t)} ${st.state} by ${run.statusBy}${run.statusBy === 'lane' ? '' : `: ${st.description}`})`;
      const wd = run.watchdog;
      const watch = !wd ? '' : !wd.ran ? `; watchdog skipped (${wd.conclusion})` : `; watchdog (${wd.conclusion}) q ${s(wd.queueMs)} ${s(wd.spawnMs!)}-${s(wd.endMs!)} ${wd.state ?? 'found the status'}${wd.ok ? '' : ' FAILED'}`;
      console.log(`d${d} ${name}: ${s(run.makespanMs)}${status}; ${jobs}${bad.length ? `; FAILED ${bad.join(' ')}` : ''}${missing ? `; RAN ${ran.length} files (${new Set(ran).size} distinct) of ${fx.files.length}` : ''}${expired.length ? `; ${expired.join(', ')}` : ''}${dups ? `; ${dups} duplicate results` : ''}${watch}`);
    }
  }
} else if (cmd === 'race-report') {
  const cloud = cloudFromFlags();
  const races = loadRaces();
  const runs = loadRuns();
  // measured / predicted = what the result waits for: the run's end, or the commit status
  const rows: { scenario: string; draw: string; plan: string; measured: number; predicted: number; by: string; runEnd: number; predictedRunEnd: number; cost: number; predictedCost: number }[] = [];
  for (const run of races) {
    const { h, fx } = historyOf([...runs, ...races.filter((r) => r.file !== run.file)]);
    // a job the cancellation dropped from the queue was never spawned: its drawn wait stands in
    const start = (j: RaceRun['jobs'][number]) => j.spawnMs ?? j.delay.queueMs;
    const billed = (ms: number, runner: string) => Math.ceil(ms / 60000) * runnerOf(cloud, runner).rate;
    let predicted: number;
    let predictedRunEnd: number;
    let predictedCost: number;
    // who posted the status, measured / predicted (report plans)
    let by = '';
    if (run.plan.jobs.some((j) => j.queue)) {
      const c = { ...cloud, cancelMs: run.cancelMs ?? cloud.cancelMs };
      // a lost runner: at the time it was killed
      // (the reporter: when it hands in the last result; none if the run ended before the crash came)
      const crash = run.crash?.atMs === undefined ? undefined : run.crash.job === 'last' ? { job: 'last' as const } : { job: run.plan.jobs.findIndex((j) => j.id === run.crash!.job), atMs: run.crash.atMs };
      const watchdog = run.watchdog ? { queueMs: run.watchdog.queueMs } : undefined;
      const sim = simulateQueue(run.plan, c, run.jobs.map((j) => ({ queueMs: start(j), setupMs: j.delay.setupMs })), run.order!, (f) => h.unitMs(f), h.queueParams('emulation'), crash, watchdog);
      predicted = sim.resultMs;
      predictedRunEnd = sim.makespanMs;
      predictedCost = sim.cost;
      // (races from before the fallback: a status came from a lane)
      if (run.api) by = `${run.statusBy ?? (run.statusMs === undefined ? 'none' : 'lane')} / ${sim.statusBy ?? 'none'}`;
    } else {
      const ends = run.plan.jobs.map((pj, i) => {
        const j = run.jobs[i];
        return { end: start(j) + h.actrunMs() + j.delay.setupMs + h.jobMs(pj, cloud, fx), j };
      });
      predicted = predictedRunEnd = Math.max(...ends.map((e) => e.end));
      predictedCost = ends.reduce((a, e) => a + billed(e.end - start(e.j), e.j.runner), 0);
    }
    // a job dropped from the queue is not billed
    const wd = run.watchdog;
    const cost = run.jobs.reduce((a, j) => a + (j.spawnMs === null ? 0 : billed(j.endMs - j.spawnMs, j.runner)), 0) + (wd?.ran ? billed(wd.endMs! - wd.spawnMs!, watchdogRunner) : 0);
    // a plan that reports a status but got none (a lost runner's file without a lease): Infinity
    const measured = run.plan.report && run.plan.report !== 'run' ? (run.statusMs ?? Infinity) : run.makespanMs;
    // (a crash that never came, the job cancelled first, still counts with its plan's column)
    const plan = `${run.plan.name}${run.crash ? ` (${run.crash.job === 'last' ? 'reporter' : run.crash.job} lost)` : ''}`;
    rows.push({ scenario: `queue ${run.draw.queue}, setup ${run.draw.setup}, seed ${run.draw.seed}`, draw: `d${run.draw.index}`, plan, measured, predicted, by, runEnd: run.makespanMs, predictedRunEnd, cost, predictedCost });
  }
  const s = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)}s` : 'none');
  const err = (a: number, b: number) => (!Number.isFinite(a) || !Number.isFinite(b) ? (a === b ? 'ok' : 'MISS') : `${a >= b ? '+' : ''}${(((a - b) / b) * 100).toFixed(1)}%`);
  console.log('| queue wait | draw | plan | result: measured | predicted | error | status by | run end: measured | predicted | cost: measured | predicted |\n|---|---|---|---:|---:|---:|---|---:|---:|---:|---:|');
  for (const r of rows) console.log(`| ${r.scenario.split(',')[0].replace('queue ', '')} | ${r.draw} | ${r.plan} | ${s(r.measured)} | ${s(r.predicted)} | ${err(r.predicted, r.measured)} | ${r.by} | ${s(r.runEnd)} | ${s(r.predictedRunEnd)} | ${r.cost} | ${r.predictedCost} |`);
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  // the plans side by side, per scenario (the same draws for every plan)
  for (const sc of [...new Set(rows.map((r) => r.scenario))]) {
    const mine = rows.filter((r) => r.scenario === sc);
    const plans = [...new Set(mine.map((r) => r.plan))];
    console.log(`\n${sc}\n\n| draw | ${plans.join(' | ')} |\n|---|${plans.map(() => '---:').join('|')}|`);
    for (const d of [...new Set(mine.map((r) => r.draw))].sort()) console.log(`| ${d} | ${plans.map((p) => { const r = mine.find((x) => x.draw === d && x.plan === p); return r ? s(r.measured) : '-'; }).join(' | ')} |`);
    console.log(`| mean | ${plans.map((p) => s(mean(mine.filter((r) => r.plan === p).map((r) => r.measured)))).join(' | ')} |`);
    console.log(`| mean run end | ${plans.map((p) => s(mean(mine.filter((r) => r.plan === p).map((r) => r.runEnd)))).join(' | ')} |`);
    console.log(`| mean cost | ${plans.map((p) => mean(mine.filter((r) => r.plan === p).map((r) => r.cost)).toFixed(1)).join(' | ')} |`);
  }
  const rel = (a: number, b: number) => (Number.isFinite(a) && Number.isFinite(b) ? [Math.abs(a - b) / b] : []);
  const abs = rows.flatMap((r) => [...rel(r.predicted, r.measured), ...(r.runEnd !== r.measured ? rel(r.predictedRunEnd, r.runEnd) : [])]);
  const missed = rows.filter((r) => Number.isFinite(r.predicted) !== Number.isFinite(r.measured)).length;
  console.log(`\nprediction error (results, and run ends where they differ): mean ${(mean(abs) * 100).toFixed(1)}%, max ${(Math.max(...abs) * 100).toFixed(1)}% over ${rows.length} races; ${missed} predicted a status where none came, or none where one came`);
} else {
  console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).join('\n'));
}

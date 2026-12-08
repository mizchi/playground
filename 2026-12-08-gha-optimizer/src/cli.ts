// node src/cli.ts emulate <plan>...      run plans on emulated runners (actrun), save to results/runs/
// node src/cli.ts plan [cloud flags]     candidates with predicted p50/p90/cost, and the Pareto front
// node src/cli.ts validate [cloud flags] each saved run: predicted vs measured job times (history
//                                        from the other runs), and the cloud outcome of both
// node src/cli.ts race [--draws 6] [--seed 1] <plan>...
//                                        run the plans at once on emulated runners, each job after
//                                        its own drawn queue wait and setup (the same draws for
//                                        every plan), save to results/races/
// node src/cli.ts race-report [cloud flags]
//                                        each race: measured vs predicted makespan (history from
//                                        the other runs and races), and the plans side by side
// Plans are named split-runner-xN[-wK]: split = shard (vitest --shard), name (equal count in name
// order), lpt (history, longest first) or queue (files from a coordinator, longest first);
// runner = linux-1c|linux-2c|linux-4c; N jobs; K workers (queue: lanes).
// Cloud flags: --queue-s 8 --queue-sigma 1 --queue-corr 0 --setup-s 20 --setup-sigma 0.3 --concurrency 20
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { cloudSummary, drawDelays } from './cloud.ts';
import { simulateQueue } from './dynamic.ts';
import { emulate, race } from './emulator.ts';
import type { EmulatedRun, RaceRun } from './emulator.ts';
import { defaultCloud, runnerOf } from './model.ts';
import type { CloudModel } from './model.ts';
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
  const all = candidates(cloud, Number(values['max-jobs'])).map((shape) => evaluate(shape, cloud, fx, h, Number(values.draws)));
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
      const run = await race(plan, cloud, repo, join(root, 'work/race', `${stamp}-d${d}-${name}`), join(root, 'work/cache'), delays, order, draw);
      writeFileSync(join(racesDir, `${stamp}-d${d}-${name}.json`), JSON.stringify(run, null, 2) + '\n');
      const ran = run.jobs.flatMap((j) => j.units.map((u) => u.path));
      const bad = run.jobs.filter((j) => !j.ok).map((j) => j.id);
      const missing = ran.length !== fx.files.length || new Set(ran).size !== fx.files.length;
      const jobs = run.jobs.map((j) => `${j.id} q ${s(j.delay.queueMs)} setup ${s(j.delay.setupMs)} end ${s(j.endMs)} ${j.skipped ? 'skipped' : `${j.units.length} files`}`).join(', ');
      console.log(`d${d} ${name}: ${s(run.makespanMs)}; ${jobs}${bad.length ? `; FAILED ${bad.join(' ')}` : ''}${missing ? `; RAN ${ran.length} files (${new Set(ran).size} distinct) of ${fx.files.length}` : ''}`);
    }
  }
} else if (cmd === 'race-report') {
  const cloud = cloudFromFlags();
  const races = loadRaces();
  const runs = loadRuns();
  const rows: { scenario: string; draw: string; plan: string; measured: number; predicted: number; cost: number; predictedCost: number }[] = [];
  for (const run of races) {
    const { h, fx } = historyOf([...runs, ...races.filter((r) => r.file !== run.file)]);
    const start = (j: RaceRun['jobs'][number]) => j.spawnMs;
    const billed = (ms: number, runner: string) => Math.ceil(ms / 60000) * runnerOf(cloud, runner).rate;
    let predicted: number;
    let predictedCost: number;
    if (run.plan.jobs.some((j) => j.queue)) {
      const sim = simulateQueue(run.plan, cloud, run.jobs.map((j) => ({ queueMs: start(j), setupMs: j.delay.setupMs })), run.order!, (f) => h.unitMs(f), h.queueParams('emulation'));
      predicted = sim.makespanMs;
      predictedCost = sim.cost;
    } else {
      const ends = run.plan.jobs.map((pj, i) => {
        const j = run.jobs[i];
        return { end: start(j) + h.actrunMs() + j.delay.setupMs + h.jobMs(pj, cloud, fx), j };
      });
      predicted = Math.max(...ends.map((e) => e.end));
      predictedCost = ends.reduce((a, e) => a + billed(e.end - start(e.j), e.j.runner), 0);
    }
    const cost = run.jobs.reduce((a, j) => a + billed(j.endMs - j.spawnMs, j.runner), 0);
    rows.push({ scenario: `queue ${run.draw.queue}, setup ${run.draw.setup}, seed ${run.draw.seed}`, draw: `d${run.draw.index}`, plan: run.plan.name, measured: run.makespanMs, predicted, cost, predictedCost });
  }
  const err = (a: number, b: number) => `${a >= b ? '+' : ''}${(((a - b) / b) * 100).toFixed(1)}%`;
  console.log('| queue wait | draw | plan | makespan: measured | predicted | error | cost: measured | predicted |\n|---|---|---|---:|---:|---:|---:|---:|');
  for (const r of rows) console.log(`| ${r.scenario.split(',')[0].replace('queue ', '')} | ${r.draw} | ${r.plan} | ${s(r.measured)} | ${s(r.predicted)} | ${err(r.predicted, r.measured)} | ${r.cost} | ${r.predictedCost} |`);
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  // the plans side by side, per scenario (the same draws for every plan)
  for (const sc of [...new Set(rows.map((r) => r.scenario))]) {
    const mine = rows.filter((r) => r.scenario === sc);
    const plans = [...new Set(mine.map((r) => r.plan))];
    console.log(`\n${sc}\n\n| draw | ${plans.join(' | ')} |\n|---|${plans.map(() => '---:').join('|')}|`);
    for (const d of [...new Set(mine.map((r) => r.draw))].sort()) console.log(`| ${d} | ${plans.map((p) => { const r = mine.find((x) => x.draw === d && x.plan === p); return r ? s(r.measured) : '-'; }).join(' | ')} |`);
    console.log(`| mean | ${plans.map((p) => s(mean(mine.filter((r) => r.plan === p).map((r) => r.measured)))).join(' | ')} |`);
    console.log(`| mean cost | ${plans.map((p) => mean(mine.filter((r) => r.plan === p).map((r) => r.cost)).toFixed(1)).join(' | ')} |`);
  }
  const abs = rows.map((r) => Math.abs(r.predicted - r.measured) / r.measured);
  console.log(`\nprediction error: mean ${(mean(abs) * 100).toFixed(1)}%, max ${(Math.max(...abs) * 100).toFixed(1)}% over ${rows.length} races`);
} else {
  console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).join('\n'));
}

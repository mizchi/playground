// node src/cli.ts emulate <plan>...      run plans on emulated runners (actrun), save to results/runs/
// node src/cli.ts plan [cloud flags]     candidates with predicted p50/p90/cost, and the Pareto front
// node src/cli.ts validate [cloud flags] each saved run: predicted vs measured job times (history
//                                        from the other runs), and the cloud outcome of both
// Plans are named split-runner-xN[-wK]: split = shard (vitest --shard), name (equal count in name
// order) or lpt (history, longest first); runner = linux-1c|linux-2c|linux-4c; N jobs; K workers.
// Cloud flags: --queue-s 8 --queue-sigma 1 --queue-corr 0 --setup-s 20 --setup-sigma 0.3 --concurrency 20
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { cloudSummary } from './cloud.ts';
import { emulate } from './emulator.ts';
import type { EmulatedRun } from './emulator.ts';
import { defaultCloud } from './model.ts';
import type { CloudModel } from './model.ts';
import { candidates, evaluate, pareto, parseShape, buildPlan } from './planner.ts';
import { History, loadFixture } from './predict.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const repo = join(root, 'work/repo');
const runsDir = join(root, 'results/runs');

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

const loadRuns = (): (EmulatedRun & { file: string })[] =>
  existsSync(runsDir)
    ? readdirSync(runsDir).filter((f) => f.endsWith('.json')).sort().map((f) => ({ ...JSON.parse(readFileSync(join(runsDir, f), 'utf8')), file: f }))
    : [];

function historyOf(runs: EmulatedRun[]) {
  const fx = loadFixture(repo);
  const h = new History();
  for (const r of runs) h.observe(r, fx);
  return { h, fx };
}

const s = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

if (cmd === 'emulate') {
  const cloud = cloudFromFlags();
  mkdirSync(runsDir, { recursive: true });
  for (const name of args) {
    const { h, fx } = historyOf(loadRuns());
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
  const { h, fx } = historyOf(loadRuns());
  const all = candidates(cloud, Number(values['max-jobs'])).map((shape) => evaluate(shape, cloud, fx, h, Number(values.draws)));
  const row = (e: (typeof all)[number]) => `| ${e.plan.name} | ${s(e.longestJobMs)} | ${s(e.cloud.p50Ms)} | ${s(e.cloud.p90Ms)} | ${e.cloud.billedMin.toFixed(1)} | ${e.cloud.cost.toFixed(1)} |`;
  const head = '| plan | longest job | p50 | p90 | billed min | cost |\n|---|---:|---:|---:|---:|---:|';
  console.log(`cloud: queue ${values['queue-s']}s x exp(${values['queue-sigma']} N, ${values['queue-corr']} of it shared by the run), setup ${values['setup-s']}s x exp(${values['setup-sigma']} N), ${cloud.concurrency} at once; history from ${loadRuns().length} runs\n`);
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
} else {
  console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).join('\n'));
}

// node probes/compare-queue.ts [5:0.5,8:1,30:1.5] [queue corr]  (README, result 3)
// Best static plan vs best queue plan per queue-wait scenario, with the history of runs and races.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { History, loadFixture } = await import(root + '/src/predict.ts');
const { candidates, evaluate, parseShape } = await import(root + '/src/planner.ts');
const { defaultCloud } = await import(root + '/src/model.ts');
const fx = loadFixture(root + '/work/repo');
const h = new History();
const all = ['results/runs', 'results/races']
  .filter((d) => existsSync(`${root}/${d}`))
  .flatMap((d) => readdirSync(`${root}/${d}`).map((f) => JSON.parse(readFileSync(`${root}/${d}/${f}`, 'utf8'))))
  .sort((a: any, b: any) => a.startedAt.localeCompare(b.startedAt));
for (const r of all) h.observe(r, fx);
const s = (ms: number) => `${(ms / 1000).toFixed(0)}s`;
const scenarios = (process.argv[2] ?? '5:0.5,8:1,30:1.5').split(',').map((x) => x.split(':').map(Number));
const corr = Number(process.argv[3] ?? 0);
console.log(`queue corr ${corr}\n`);
console.log('| キュー待ち | 計画 | いちばん長いジョブ | p50 | p90 | テストが終わるまで p90 | 費用 |\n|---|---|---:|---:|---:|---:|---:|');
for (const [q, sg] of scenarios) {
  const c = defaultCloud();
  for (const r of c.runners) c.queue[r.label] = { medianMs: q * 1000, sigma: sg };
  c.queueCorr = corr;
  const ev = candidates(c, 8).map((x: any) => evaluate(x, c, fx, h));
  const byP90 = (xs: any[]) => [...xs].sort((a, b) => a.cloud.p90Ms - b.cloud.p90Ms);
  const statics = ev.filter((e: any) => e.shape.split !== 'queue');
  const queues = ev.filter((e: any) => e.shape.split === 'queue');
  const usual = evaluate(parseShape('shard-linux-2c-x4'), c, fx, h);
  const bestStatic = byP90(statics)[0];
  const bestQueue = byP90(queues)[0];
  const budget = usual.cloud.cost;
  const queueInBudget = byP90(queues.filter((e: any) => e.cloud.cost <= budget))[0];
  const sameShape = evaluate({ ...bestStatic.shape, split: 'queue', workers: undefined }, c, fx, h);
  const rows: [string, any][] = [
    ['よくある書き方', usual],
    ['静的で p90 最短', bestStatic],
    ['同じ runner とジョブ数のキュー', sameShape],
    ['キューで p90 最短', bestQueue],
    ['キューで、よくある書き方の費用以下で p90 最短', queueInBudget],
  ];
  for (const [tag, e] of rows) {
    if (!e) continue;
    const done = e.cloud.testsDoneP90Ms === undefined ? '-' : s(e.cloud.testsDoneP90Ms);
    console.log(`| ${q}s、σ ${sg} | ${tag}: \`${e.plan.name}\` | ${s(e.longestJobMs)} | ${s(e.cloud.p50Ms)} | ${s(e.cloud.p90Ms)} | ${done} | ${e.cloud.cost.toFixed(1)} |`);
  }
}

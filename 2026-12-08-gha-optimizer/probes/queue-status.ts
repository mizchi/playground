// node probes/queue-status.ts [5:0.5,8:1,30:1.5] [queue corr]  (README, result 4)
// Queue plans that report the result as a commit status (and cancel the rest of the run) vs the
// best static plan and the queue plan that waits for every job, per queue-wait scenario.
import { readFileSync, readdirSync } from 'node:fs';
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { History, loadFixture } = await import(root + '/src/predict.ts');
const { candidates, evaluate, parseShape } = await import(root + '/src/planner.ts');
const { defaultCloud } = await import(root + '/src/model.ts');
const fx = loadFixture(root + '/work/repo');
const h = new History();
const all = ['results/runs', 'results/races'].flatMap((d) => readdirSync(`${root}/${d}`).map((f) => JSON.parse(readFileSync(`${root}/${d}/${f}`, 'utf8')))).sort((a: any, b: any) => a.startedAt.localeCompare(b.startedAt));
for (const r of all) h.observe(r, fx);
const s = (ms: number) => `${(ms / 1000).toFixed(0)}s`;
const scenarios = (process.argv[2] ?? '5:0.5,8:1,30:1.5').split(',').map((x) => x.split(':').map(Number));
const corr = Number(process.argv[3] ?? 0);
const cloudFor = (q: number, sg: number) => {
  const c = defaultCloud();
  for (const r of c.runners) c.queue[r.label] = { medianMs: q * 1000, sigma: sg };
  c.queueCorr = corr;
  return c;
};
const byP90 = (xs: any[]) => [...xs].sort((a, b) => a.cloud.p90Ms - b.cloud.p90Ms);
const row = (scenario: string, tag: string, e: any) =>
  `| ${scenario} | ${tag}: \`${e.plan.name}\` | ${s(e.cloud.p50Ms)} | ${s(e.cloud.p90Ms)} | ${e.cloud.runP90Ms === undefined ? s(e.cloud.p90Ms) : s(e.cloud.runP90Ms)} | ${e.cloud.cost.toFixed(1)} |`;

console.log(`queue corr ${corr}, cancel ${defaultCloud().cancelMs / 1000}s after the status\n`);
console.log('| キュー待ち | 計画 | 結果 p50 | 結果 p90 | 全ジョブの終わり p90 | 費用 |\n|---|---|---:|---:|---:|---:|');
for (const [q, sg] of scenarios) {
  const c = cloudFor(q, sg);
  const ev = candidates(c, 8, undefined, ['run', 'status', 'cancel']).map((x: any) => evaluate(x, c, fx, h));
  const usual = evaluate(parseShape('shard-linux-2c-x4'), c, fx, h);
  const of = (report: string) => ev.filter((e: any) => e.shape.split === 'queue' && (e.shape.report ?? 'run') === report);
  const bestStatic = byP90(ev.filter((e: any) => e.shape.split !== 'queue'))[0];
  const rows: [string, any][] = [
    ['よくある書き方', usual],
    ['静的で p90 最短', bestStatic],
    ['キュー、全ジョブを待つ', byP90(of('run'))[0]],
    ['キュー、commit status', byP90(of('status'))[0]],
    ['キュー、status のあと cancel', byP90(of('cancel'))[0]],
    ['キュー、cancel、よくある書き方の費用以下', byP90(of('cancel').filter((e: any) => e.cloud.cost <= usual.cloud.cost))[0]],
    ['キュー、cancel、静的な最良の費用以下', byP90(of('cancel').filter((e: any) => e.cloud.cost <= bestStatic.cloud.cost))[0]],
  ];
  for (const [tag, e] of rows) if (e) console.log(row(`${q}s、σ ${sg}`, tag, e));
}

// the same queue plan, reported three ways: jobs picked up late cost time (run) or money (status)
console.log('\n| キュー待ち | 計画 | 結果 p50 | 結果 p90 | 全ジョブの終わり p90 | 費用 |\n|---|---|---:|---:|---:|---:|');
for (const [q, sg] of [[8, 1], [30, 1.5]]) {
  const c = cloudFor(q, sg);
  for (const n of ['queue-linux-4c-x2', 'queue-linux-4c-x4', 'queue-linux-4c-x8'])
    for (const suffix of ['', '-status', '-cancel']) console.log(row(`${q}s、σ ${sg}`, suffix ? suffix.slice(1) : 'run', evaluate(parseShape(n + suffix), c, fx, h)));
}
const p = h.queueParams('cloud');
console.log(`\nparams: status ${p.statusMs.toFixed(0)}ms after the last result (${h.queue.status.length} observed), tail ${p.tailMs.toFixed(0)}ms, skip ${p.skipMs.toFixed(0)}ms`);

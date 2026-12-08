// node probes/queue-late.ts  (README, result 3)
// queue plans with more jobs: the run's end (waits for every job) vs when the tests are done
import { readFileSync, readdirSync } from 'node:fs';
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { History, loadFixture } = await import(root + '/src/predict.ts');
const { evaluate, parseShape } = await import(root + '/src/planner.ts');
const { defaultCloud } = await import(root + '/src/model.ts');
const fx = loadFixture(root + '/work/repo');
const h = new History();
const all = ['results/runs', 'results/races'].flatMap((d) => readdirSync(`${root}/${d}`).map((f) => JSON.parse(readFileSync(`${root}/${d}/${f}`, 'utf8')))).sort((a: any, b: any) => a.startedAt.localeCompare(b.startedAt));
for (const r of all) h.observe(r, fx);
const s = (ms: number) => `${(ms / 1000).toFixed(0)}s`;
console.log('| キュー待ち | 計画 | p90（全ジョブの終わり） | テストが終わるまで p90 | 費用 |\n|---|---|---:|---:|---:|');
for (const [q, sg] of [[8, 1], [30, 1.5]]) {
  const c = defaultCloud();
  for (const r of c.runners) c.queue[r.label] = { medianMs: q * 1000, sigma: sg };
  for (const n of ['queue-linux-4c-x1', 'queue-linux-4c-x2', 'queue-linux-4c-x4', 'queue-linux-4c-x8', 'queue-linux-2c-x8']) {
    const e = evaluate(parseShape(n), c, fx, h);
    console.log(`| ${q}s、σ ${sg} | \`${n}\` | ${s(e.cloud.p90Ms)} | ${s(e.cloud.testsDoneP90Ms)} | ${e.cloud.cost.toFixed(1)} |`);
  }
}
const p = h.queueParams('cloud');
console.log(`\nparams: check ${p.checkMs.toFixed(0)}ms, pre 1c ${p.preMs(1).toFixed(0)} 2c ${p.preMs(2).toFixed(0)} 4c ${p.preMs(4).toFixed(0)}, file +${p.fileMs.toFixed(0)}ms, skip ${p.skipMs.toFixed(0)}, tail ${p.tailMs.toFixed(0)}, actrun ${p.offsetMs.toFixed(0)}; files observed ${h.queue.file.length}, skipped jobs ${h.queue.skip.length}`);

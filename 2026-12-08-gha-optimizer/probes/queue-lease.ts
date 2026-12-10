// node probes/queue-lease.ts [plan] [draws]  (README, result 5)
// A queue plan that reports a commit status and cancels, with and without the coordinator's lease:
// what waiting for files that may come back costs when no runner is lost, and when the result
// comes when one runner is lost mid-file (a working job, at a uniform time while it works).
import { readFileSync, readdirSync } from 'node:fs';
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { History, loadFixture, queueOrder } = await import(root + '/src/predict.ts');
const { buildPlan, parseShape } = await import(root + '/src/planner.ts');
const { defaultCloud } = await import(root + '/src/model.ts');
const { drawDelays } = await import(root + '/src/cloud.ts');
const { simulateQueue } = await import(root + '/src/dynamic.ts');
const { quantile, rng } = await import(root + '/src/random.ts');
const fx = loadFixture(root + '/work/repo');
const h = new History();
const all = ['results/runs', 'results/races'].flatMap((d) => readdirSync(`${root}/${d}`).map((f) => JSON.parse(readFileSync(`${root}/${d}/${f}`, 'utf8')))).sort((a: any, b: any) => a.startedAt.localeCompare(b.startedAt));
for (const r of all) h.observe(r, fx);
const base = process.argv[2] ?? 'queue-linux-4c-x4-cancel';
const draws = Number(process.argv[3] ?? 2000);
const p = h.queueParams('cloud');
const order = queueOrder(fx, h);
const unit = (f: string) => h.unitMs(f);
const s = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(0)}s` : 'なし');

console.log(`${base}, ${draws} draws\n`);
console.log('| キュー待ち | リース | runner を失う | status が出ない | 結果 p50 | 結果 p90 | 費用 |\n|---|---|---|---:|---:|---:|---:|');
for (const [q, sg] of [[8, 1], [30, 1.5]]) {
  const c = defaultCloud();
  for (const r of c.runners) c.queue[r.label] = { medianMs: q * 1000, sigma: sg };
  for (const lease of [0, 10, 30, 60]) {
    const plan = buildPlan(parseShape(lease ? `${base}-lease${lease}` : base), fx, h);
    for (const lose of [false, true]) {
      const r = rng(7);
      const pick = rng(11);
      const runs = [];
      for (let d = 0; d < draws; d++) {
        const delays = drawDelays(plan, c, r);
        let crash;
        if (lose) {
          // the same runner and time with and without a lease: from the plan without one
          const still = simulateQueue({ ...plan, leaseMs: undefined }, c, delays, order, unit, p);
          const working = still.jobs.map((j: any, i: number) => ({ i, w: j.work })).filter((x: any) => x.w);
          const x = working[Math.floor(pick() * working.length)];
          crash = { job: x.i, atMs: x.w[0] + pick() * (x.w[1] - x.w[0]) };
        }
        runs.push(simulateQueue(plan, c, delays, order, unit, p, crash));
      }
      const ms = runs.map((x: any) => x.resultMs);
      const none = runs.filter((x: any) => !Number.isFinite(x.resultMs)).length / runs.length;
      const cost = runs.reduce((a: number, x: any) => a + x.cost, 0) / runs.length;
      console.log(`| ${q}s、σ ${sg} | ${lease ? `${lease}s` : 'なし'} | ${lose ? '1 台' : 'なし'} | ${(none * 100).toFixed(0)}% | ${s(quantile(ms, 0.5))} | ${s(quantile(ms, 0.9))} | ${cost.toFixed(1)} |`);
    }
  }
}

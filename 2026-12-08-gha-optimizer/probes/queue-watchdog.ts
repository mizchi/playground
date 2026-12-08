// node probes/queue-watchdog.ts [plan] [draws]  (README, result 6)
// A queue plan that reports a commit status and cancels, when its status may not come: no runner
// lost, one lost mid-file (a working job, at a uniform time while it works), or the runner of the
// lane that hands in the last result (before it posts). With and without the coordinator's lease
// (a waiting lane takes the duty over), and with the watchdog workflow after the run.
import { readFileSync, readdirSync } from 'node:fs';
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { History, loadFixture, queueOrder } = await import(root + '/src/predict.ts');
const { buildPlan, parseShape } = await import(root + '/src/planner.ts');
const { defaultCloud } = await import(root + '/src/model.ts');
const { drawDelays, drawWatchdog } = await import(root + '/src/cloud.ts');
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
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const loses = { none: 'なし', mid: '作業中の 1 台', reporter: '報告役' } as const;

console.log(`${base}, ${draws} draws; watchdog: its queue wait and setup as any linux-1c job's, then ${(Math.max(0, p.watchdogMs - p.offsetMs) / 1000).toFixed(1)}s to the status (${(p.watchdogMs / 1000).toFixed(1)}s in actrun, ${h.queue.watchdog.length} observed, less actrun's ${(p.offsetMs / 1000).toFixed(1)}s)\n`);
console.log('| キュー待ち | リース | runner を失う | watchdog なしで status が出ない | 出したのは lane / 引き継ぎ / watchdog | うち結果がそろわず failure | 結果 p50 | 結果 p90 | 実行の終わり p50 / p90 | 費用 | watchdog が動いた |\n|---|---|---|---:|---|---:|---:|---:|---:|---:|---:|');
for (const [q, sg] of [[8, 1], [30, 1.5]]) {
  const c = defaultCloud();
  for (const r of c.runners) c.queue[r.label] = { medianMs: q * 1000, sigma: sg };
  for (const lease of [0, 10]) {
    const plan = buildPlan(parseShape(lease ? `${base}-lease${lease}` : base), fx, h);
    for (const lose of Object.keys(loses) as (keyof typeof loses)[]) {
      const r = rng(7);
      const pick = rng(11);
      const rw = rng(13);
      const bare = [];
      const runs = [];
      for (let d = 0; d < draws; d++) {
        const delays = drawDelays(plan, c, r);
        let crash;
        if (lose === 'mid') {
          // the same runner and time with and without a lease: from the plan without one
          const still = simulateQueue({ ...plan, leaseMs: undefined }, c, delays, order, unit, p);
          const working = still.jobs.map((j: any, i: number) => ({ i, w: j.work })).filter((x: any) => x.w);
          const x = working[Math.floor(pick() * working.length)];
          crash = { job: x.i, atMs: x.w[0] + pick() * (x.w[1] - x.w[0]) };
        } else if (lose === 'reporter') crash = { job: 'last' as const };
        bare.push(simulateQueue(plan, c, delays, order, unit, p, crash));
        runs.push(simulateQueue(plan, c, delays, order, unit, p, crash, drawWatchdog(c, rw)));
      }
      const none = bare.filter((x: any) => !Number.isFinite(x.resultMs)).length / draws;
      const by = (b: string) => runs.filter((x: any) => x.statusBy === b).length / draws;
      const partial = runs.filter((x: any) => x.statusBy === 'watchdog' && !x.complete).length / draws;
      const ms = runs.map((x: any) => x.resultMs);
      const cost = runs.reduce((a: number, x: any) => a + x.cost, 0) / draws;
      const ran = runs.filter((x: any) => x.watchdog).length / draws;
      const end = runs.map((x: any) => x.makespanMs);
      console.log(`| ${q}s、σ ${sg} | ${lease ? `${lease}s` : 'なし'} | ${loses[lose]} | ${pct(none)} | ${pct(by('lane'))} / ${pct(by('handoff'))} / ${pct(by('watchdog'))} | ${pct(partial)} | ${s(quantile(ms, 0.5))} | ${s(quantile(ms, 0.9))} | ${s(quantile(end, 0.5))} / ${s(quantile(end, 0.9))} | ${cost.toFixed(1)} | ${pct(ran)} |`);
    }
  }
}

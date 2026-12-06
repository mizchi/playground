// 06 目的を直接最適化する: キャッシュのヒット率そのものを損失に書いて、TTL (どれだけ残すか) を学習する。
//   node examples/06-ttl.ts            温度 0.25 で学習し、本物のキャッシュで確かめる
//   node examples/06-ttl.ts --tau      温度を変えて比べる (演習)
// 学習の中身は examples/ttl.ts
import { hitRate, makeDataset, splitByTime } from "./data.ts";
import { seenAtLeast, tuneRule } from "./rule.ts";
import { learn, terms, ttlCacheHitRate } from "./ttl.ts";

const rows = makeDataset();
const { train: past } = splitByTime(rows);
const CAP = 100;

const taus = process.argv.includes("--tau") ? [0.001, 0.02, 0.25, 2] : [0.25];
for (const tau of taus) {
  const p = learn(past, tau, CAP);
  const { hit } = terms(p, past, tau);
  console.log(`温度 ${tau}: なめらかにしたヒット ${(hit * 100).toFixed(1)}%（学習用の前半）、本物のキャッシュのヒット率 ${(ttlCacheHitRate(rows, p, CAP) * 100).toFixed(1)}%（後半）`);
  console.log(`  学習した log(TTL) = ${p[0].toFixed(2)} + ${p[1].toFixed(2)}×参照回数 + ${p[2].toFixed(2)}×前回からの間隔 + ${p[3].toFixed(2)}×サイズ`);
}
if (!process.argv.includes("--tau")) {
  const k = tuneRule(past, CAP);
  const h = (f: Parameters<typeof hitRate>[2]) => (hitRate(rows, CAP, f) * 100).toFixed(1);
  console.log(`比べる相手（5 章と同じ容量 ${CAP} の LRU）: 全部入れる ${h(() => true)}%、2 回目から入れる ${h(seenAtLeast(1))}%、調整したルール（前に ${k} 回以上） ${h(seenAtLeast(k))}%`);
}

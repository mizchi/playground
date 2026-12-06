// 06 目的を直接最適化する: キャッシュのヒット率そのものを損失に書いて、TTL (どれだけ残すか) を学習する。
//   node examples/06-ttl.ts            温度 0.25 で学習し、本物のキャッシュで確かめる
//   node examples/06-ttl.ts --tau      温度を変えて、学習の進み方を比べる (演習)
// 学習の中身は examples/ttl.ts
import { hitRate, makeDataset, splitByTime } from "./data.ts";
import { seenAtLeast, tuneRule } from "./rule.ts";
import { learn, terms, ttlCacheHitRate, ttlOf } from "./ttl.ts";

const rows = makeDataset();
const { train: past } = splitByTime(rows);
const CAP = 100;
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

if (process.argv.includes("--tau")) {
  // 同じ 2000 ステップの学習の途中で、400・800 ステップの時点の本物のヒット率も測る
  for (const tau of [0.001, 0.02, 0.25, 2]) {
    const cells: string[] = [];
    learn(past, tau, CAP, 2000, [400, 800, 2000], (k, p) => cells.push(`${k} ステップ ${pct(ttlCacheHitRate(rows, ttlOf(p), CAP))}`));
    console.log(`温度 ${tau}: 本物のキャッシュのヒット率 ${cells.join("、")}`);
  }
} else {
  const tau = 0.25;
  const p = learn(past, tau, CAP);
  console.log(`温度 ${tau}: なめらかにしたヒット ${pct(terms(p, past, tau).hit)}（学習用の前半）、本物のキャッシュのヒット率 ${pct(ttlCacheHitRate(rows, ttlOf(p), CAP))}（後半）`);
  console.log(`  学習した log(TTL) = ${p[0].toFixed(2)} + ${p[1].toFixed(2)}×参照回数 + ${p[2].toFixed(2)}×前回からの間隔 + ${p[3].toFixed(2)}×サイズ`);

  // 比べる相手 1: 5 章と同じ LRU のルール
  const k = tuneRule(past, CAP);
  const h = (f: Parameters<typeof hitRate>[2]) => pct(hitRate(rows, CAP, f));
  console.log(`比べる相手（LRU、容量 ${CAP}）: 全部入れる ${h(() => true)}、2 回目から入れる ${h(seenAtLeast(1))}、調整したルール（前に ${k} 回以上） ${h(seenAtLeast(k))}`);

  // 比べる相手 2: 同じ TTL キャッシュで動かすルール「前に K 回以上見たら TTL = T、それ以外は TTL = 1」。K と T は前半で選ぶ
  let best = { K: 1, T: 1, hit: -1 };
  for (const K of [1, 2, 3, 5, 7, 10, 15, 20])
    for (const T of [50, 100, 200, 400, 800, 1600, 3200, 6400, 12800]) {
      const hit = ttlCacheHitRate(past, (x) => (x[0] >= Math.log1p(K) / 4 - 1e-12 ? T : 1), CAP);
      if (hit > best.hit) best = { K, T, hit };
    }
  const ruleTtl = (x: number[]) => (x[0] >= Math.log1p(best.K) / 4 - 1e-12 ? best.T : 1);
  console.log(`比べる相手（同じ TTL キャッシュ）: ルール「前に ${best.K} 回以上見たら TTL ${best.T}」 ${pct(ttlCacheHitRate(rows, ruleTtl, CAP))}`);
}

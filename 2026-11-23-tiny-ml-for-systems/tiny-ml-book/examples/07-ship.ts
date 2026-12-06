// 07 本番に入れる: 6 章の TTL のパラメータを JSON で渡して製品側で使う。性質が変わったデータで何が起きるかを見る。
//   node examples/07-ship.ts
import { hitRate, makeDataset, splitByTime } from "./data.ts";
import { predict, train } from "./lr.ts";
import { seenAtLeast, tuneRule } from "./rule.ts";
import { learn, logTtl, ttlCacheHitRate, ttlOf } from "./ttl.ts";

const CAP = 100;
const rows = makeDataset();
const past = splitByTime(rows).train;
const p = learn(past, 0.25, CAP);

// 1. 学習側: パラメータを JSON にする
const json = JSON.stringify({ p: p.map((v) => +v.toFixed(4)) });
console.log(`書き出したパラメータ: ${json.length} バイト`);

// 2. 製品側: JSON を読んで、TTL を計算する 1 行に使う (学習のコードは要らない)
const model: { p: number[] } = JSON.parse(json);
const ttl = (x: number[]) => Math.exp(model.p[0] + model.p[1] * x[0] + model.p[2] * x[1] + model.p[3] * x[2]);
const maxDiff = Math.max(...rows.map((r) => Math.abs(ttl(r.x) / Math.exp(logTtl(p, r.x)) - 1)));
console.log(`製品側の TTL と学習側の TTL の差: 最大 ${(maxDiff * 100).toFixed(2)}%（小数 4 桁に丸めたぶん）`);

// 3. 性質が変わったデータ: バーストのキーが大きく、二度と来ないキーが小さくなった (キーの並びは同じ)
const shifted = makeDataset(20000, 200, 1, true);
const lr = train(past); // 1 章のモデル (サイズを一番の手がかりにしていた)
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const report = (name: string, data: typeof rows, lrModel: typeof lr, ttlP: number[]) => {
  const k = tuneRule(splitByTime(data).train, CAP);
  const rule = hitRate(data, CAP, seenAtLeast(k));
  const lrHit = hitRate(data, CAP, (r) => predict(lrModel.w, lrModel.b, r.x) >= 0.5);
  console.log(`${name}: 調整したルール ${pct(rule)}、1 章のモデル ${pct(lrHit)}、6 章の TTL ${pct(ttlCacheHitRate(data, ttlOf(ttlP), CAP))}`);
};
report("元のデータ            ", rows, lr, p);
report("性質が変わったデータ  ", shifted, lr, p);
const shPast = splitByTime(shifted).train;
report("変わったデータで学習し直す", shifted, train(shPast), learn(shPast, 0.25, CAP));

// 4. TTL が性質の変化を受けにくかった理由: 元のパラメータで、キーの種類ごとの TTL の中央値を見る
const median = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)];
const ttlMedian = (data: typeof rows, f: (r: (typeof rows)[number]) => boolean) =>
  median(splitByTime(data).test.filter(f).map((r) => Math.exp(logTtl(p, r.x)))).toFixed(0);
const often = seenAtLeast(10);
console.log(`元のパラメータの TTL の中央値（リクエスト数）: 前に 10 回以上見たキー ${ttlMedian(rows, often)} → ${ttlMedian(shifted, often)}、それ以外 ${ttlMedian(rows, (r) => !often(r))} → ${ttlMedian(shifted, (r) => !often(r))}（元のデータ → 変わったデータ）`);

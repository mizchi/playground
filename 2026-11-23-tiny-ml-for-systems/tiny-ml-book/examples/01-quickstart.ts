// 01 クイックスタート: 小さなキャッシュで、手で書いたルールと、学習したモデルを比べる。
//   node examples/01-quickstart.ts
import { FEATURES, hitRate, makeDataset, splitByTime } from "./data.ts";
import { predict, train } from "./lr.ts";

const rows = makeDataset(); // 2 万リクエスト
const { train: past } = splitByTime(rows); // 前半で学習し、後半のヒット率で比べる
const CAP = 100; // キャッシュに入るキーの数

// 1. 全部入れる (ふつうの LRU)
console.log(`全部入れる（LRU）          ヒット率 ${(hitRate(rows, CAP, () => true) * 100).toFixed(1)}%`);
// 2. 手で書いたルール: 前に一度でも見たキーなら入れる
console.log(`ルール（2 回目から入れる） ヒット率 ${(hitRate(rows, CAP, (r) => r.x[0] > 0) * 100).toFixed(1)}%`);
// 3. 学習したモデル: 「また来る」度合いが 0.5 以上なら入れる
const { w, b } = train(past);
console.log(`学習したモデル             ヒット率 ${(hitRate(rows, CAP, (r) => predict(w, b, r.x) >= 0.5) * 100).toFixed(1)}%`);

console.log("学習で決まった重み:");
FEATURES.forEach((name, i) => console.log(`  ${name}: ${w[i] >= 0 ? "+" : ""}${w[i].toFixed(2)}`));
console.log(`  定数: ${b >= 0 ? "+" : ""}${b.toFixed(2)}`);

// 4. モデルが実際にしている判断: 後半のリクエストを種類ごとに分け、「入れる」と答える割合を数える
const { test: future } = splitByTime(rows);
const seen = (r: (typeof rows)[number]) => Math.round(Math.expm1(r.x[0] * 4)); // 前に見た回数
const groups: [string, (r: (typeof rows)[number]) => boolean][] = [
  ["初めて来た小さいキー（ニュースなど）", (r) => seen(r) === 0 && r.x[2] < 0.55],
  ["初めて来た大きいキー（クローラなど）", (r) => seen(r) === 0 && r.x[2] >= 0.55],
  ["前に 1〜9 回見た小さいキー（ニュースの 2 回目以降）", (r) => seen(r) >= 1 && seen(r) <= 9 && r.x[2] < 0.55],
  ["前に 1〜9 回見た大きめのキー（人気のキー）", (r) => seen(r) >= 1 && seen(r) <= 9 && r.x[2] >= 0.55],
  ["前に 10 回以上見たキー", (r) => seen(r) >= 10],
];
console.log("モデルが「入れる」と答える割合（後半）:");
for (const [name, f] of groups) {
  const g = future.filter(f);
  const yes = g.filter((r) => predict(w, b, r.x) >= 0.5).length;
  console.log(`  ${name}: ${((yes / g.length) * 100).toFixed(0)}%（${g.length} 件）`);
}

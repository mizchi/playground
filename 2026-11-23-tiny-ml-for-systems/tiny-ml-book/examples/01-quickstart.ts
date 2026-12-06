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

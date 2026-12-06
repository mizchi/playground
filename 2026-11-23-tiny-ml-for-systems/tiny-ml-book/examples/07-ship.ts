// 07 本番に入れる: 重みを JSON で渡して製品側で使う。性質が変わったデータで何が起きるかを見る。
//   node examples/07-ship.ts
import { hitRate, makeDataset, splitByTime } from "./data.ts";
import { predict, train } from "./lr.ts";

const CAP = 100;
const rows = makeDataset();
const { w, b } = train(splitByTime(rows).train);

// 1. 学習側: 重みを JSON にする
const json = JSON.stringify({ w, b });
console.log(`書き出した重み: ${json.length} バイト`);

// 2. 製品側: JSON を読んで、判断の 1 行に使う (学習のコードは要らない)
const model: { w: number[]; b: number } = JSON.parse(json);
const admit = (x: number[]) => {
  let z = model.b;
  for (let i = 0; i < x.length; i++) z += model.w[i] * x[i];
  return 1 / (1 + Math.exp(-z)) >= 0.5;
};
const same = rows.every((r) => admit(r.x) === predict(w, b, r.x) >= 0.5);
console.log(`製品側の判断が学習側と全部一致: ${same}`);

// 3. 性質が変わったデータ: バーストのキーが大きく、二度と来ないキーが小さくなった
const shifted = makeDataset(20000, 200, 1, true);
const base = (data: typeof rows) => hitRate(data, CAP, (r) => r.x[0] > 0);
console.log(`元のデータ:         ベースライン ${(base(rows) * 100).toFixed(1)}%、モデル ${(hitRate(rows, CAP, (r) => admit(r.x)) * 100).toFixed(1)}%`);
console.log(`性質が変わったデータ: ベースライン ${(base(shifted) * 100).toFixed(1)}%、モデル（元のまま） ${(hitRate(shifted, CAP, (r) => admit(r.x)) * 100).toFixed(1)}%`);
const re = train(splitByTime(shifted).train);
console.log(`性質が変わったデータで学習し直すと: モデル ${(hitRate(shifted, CAP, (r) => predict(re.w, re.b, r.x) >= 0.5) * 100).toFixed(1)}%`);

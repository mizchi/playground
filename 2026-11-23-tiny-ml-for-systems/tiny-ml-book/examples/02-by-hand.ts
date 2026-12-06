// 02 モデルの出力を、1 リクエストぶん手順どおりに計算して見せる。
//   node examples/02-by-hand.ts
import { FEATURES, makeDataset, splitByTime } from "./data.ts";
import { predict, sigmoid, train } from "./lr.ts";

const rows = makeDataset();
const { w, b } = train(splitByTime(rows).train); // 1 章と同じ学習
// 2 回目に来た小さいキーと、初めて来た大きいキーを 1 つずつ選ぶ
const samples = [rows.find((r) => r.x[0] > 0 && r.x[2] < 0.6)!, rows.find((r) => r.x[0] === 0 && r.x[2] > 0.8)!];
for (const r of samples) {
  let z = b;
  const terms = [`${b.toFixed(2)}`];
  r.x.forEach((v, i) => {
    z += w[i] * v;
    terms.push(`${w[i] >= 0 ? "+" : "−"} ${Math.abs(w[i]).toFixed(2)} × ${v.toFixed(2)}`);
  });
  console.log(`特徴量 ${FEATURES.map((n, i) => `${n}=${r.x[i].toFixed(2)}`).join("、")}`);
  console.log(`  z = ${terms.join(" ")} = ${z.toFixed(2)}`);
  console.log(`  sigmoid(z) = ${sigmoid(z).toFixed(3)} → ${sigmoid(z) >= 0.5 ? "入れる" : "入れない"}（predict と一致: ${Math.abs(sigmoid(z) - predict(w, b, r.x)) < 1e-12}）`);
}

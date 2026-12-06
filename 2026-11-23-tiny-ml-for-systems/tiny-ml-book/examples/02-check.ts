// 02 の演習を確かめる。  node examples/02-check.ts <predict を書いたファイル>
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const file = process.argv[2];
if (!file) throw new Error("usage: node examples/02-check.ts <file>");
const { predict } = await import(pathToFileURL(resolve(file)).href);

const cases: [number[], number, number[], number][] = [
  [[0, 0, 0], 0, [0.3, 0.5, 0.7], 0.5], // 重みが全部 0 なら、z = 0 で 0.5
  [[2, 0, 0], 0, [1, 0, 0], 0.880797], // z = 2
  [[2.96, -0.92, -9.1], 4.35, [0.17, 0.53, 0.5], 0.45403], // 1 章の重み、2 回目に来た小さいキー (z = -0.1844)
  [[2.96, -0.92, -9.1], 4.35, [0, 0, 0.8], 0.05069], // 初めて来た大きいキー (z = -2.93)
];
let fails = 0;
for (const [w, b, x, want] of cases) {
  const got = predict(w, b, x);
  const ok = Math.abs(got - want) < 1e-5;
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"} predict(w=[${w}], b=${b}, x=[${x}]) = ${got.toFixed(4)}（期待 ${want}）`);
}
console.log(fails === 0 ? "全部 PASS" : `${fails} 件 FAIL`);

// 勾配チェック: 誤差逆伝搬で計算した勾配と、数値で測った勾配 (少し動かして差を取る) を比べる。
//   node examples/04-gradcheck.ts <backward を書いたファイル>
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { rng } from "./data.ts";
import { init, lossOf, type Net } from "./mlp.ts";

const { backward } = await import(pathToFileURL(resolve(process.argv[2])).href);
const r = rng(7);
const data = Array.from({ length: 6 }, () => ({ x: [r() * 2 - 1, r() * 2 - 1, r() * 2 - 1], y: r() < 0.5 ? 1 : 0 }));
const n: Net = init(3, 4, 3);

// 誤差逆伝搬の勾配 (データの平均)
const g = { W1: n.W1.map((row) => row.map(() => 0)), b1: n.b1.map(() => 0), w2: n.w2.map(() => 0), b2: 0 };
for (const { x, y } of data) {
  const d = backward(n, x, y);
  d.W1.forEach((row: number[], j: number) => row.forEach((v, i) => (g.W1[j][i] += v / data.length)));
  d.b1.forEach((v: number, j: number) => (g.b1[j] += v / data.length));
  d.w2.forEach((v: number, j: number) => (g.w2[j] += v / data.length));
  g.b2 += d.b2 / data.length;
}

// 数値で測った勾配と比べる
let worst = 0;
let where = "";
const h = 1e-5;
const probe = (name: string, get: () => number, set: (v: number) => void, analytic: number) => {
  const orig = get();
  set(orig + h);
  const up = lossOf(n, data);
  set(orig - h);
  const down = lossOf(n, data);
  set(orig);
  const numeric = (up - down) / (2 * h);
  const rel = Math.abs(numeric - analytic) / Math.max(1e-8, Math.abs(numeric) + Math.abs(analytic));
  if (rel > worst) [worst, where] = [rel, `${name}（数値 ${numeric.toFixed(5)}、逆伝搬 ${analytic.toFixed(5)}）`];
};
n.W1.forEach((row, j) => row.forEach((_, i) => probe(`W1[${j}][${i}]`, () => row[i], (v) => (row[i] = v), g.W1[j][i])));
n.b1.forEach((_, j) => probe(`b1[${j}]`, () => n.b1[j], (v) => (n.b1[j] = v), g.b1[j]));
n.w2.forEach((_, j) => probe(`w2[${j}]`, () => n.w2[j], (v) => (n.w2[j] = v), g.w2[j]));
probe("b2", () => n.b2, (v) => (n.b2 = v), g.b2);

console.log(`最大の相対誤差 ${worst.toExponential(2)}: ${where}`);
console.log(worst < 1e-6 ? "PASS 勾配が一致した" : "FAIL 勾配が一致しない");

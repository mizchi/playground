// 03 学習 = 損失を、勾配の逆向きに少しずつ下げること。
//   node examples/03-gd.ts                 学習率を 3 通り変えて、損失の下がり方を表で出す
//   node examples/03-gd.ts --write-spec    figures/03-loss.vl.json (損失の下がり方のグラフ) を書き直す
//   node examples/03-gd.ts --check-spec    グラフの値が、いまの計算と一致するかを確かめる
import { readFileSync, writeFileSync } from "node:fs";
import { makeDataset, splitByTime } from "./data.ts";
import { loss, predict } from "./lr.ts";

const rows = splitByTime(makeDataset()).train;
const w0 = [0, 0, 0];

// 1. 勾配: 重みを少し動かしたら、損失がどれだけ変わるか
//    数値で測った値 (少し動かして差を取る) と、式で計算した値 (予測 − 正解 に特徴量を掛けて平均) を比べる
const h = 1e-5;
for (let i = 0; i < 3; i++) {
  const up = [...w0], down = [...w0];
  up[i] += h;
  down[i] -= h;
  const numeric = (loss(up, 0, rows) - loss(down, 0, rows)) / (2 * h);
  let formula = 0;
  for (const { x, y } of rows) formula += (predict(w0, 0, x) - y) * x[i];
  formula /= rows.length;
  console.log(`重み ${i} の勾配: 数値で測ると ${numeric.toFixed(5)}、式で計算すると ${formula.toFixed(5)}`);
}

// 2. 勾配降下を、学習率を変えて回す
const steps = 500;
const curves: { lr: number; step: number; loss: number }[] = [];
for (const lr of [0.1, 3, 30]) {
  const w = [0, 0, 0];
  let b = 0;
  const marks: string[] = [];
  for (let s = 0; s <= steps; s++) {
    const L = loss(w, b, rows);
    if (s % 5 === 0) curves.push({ lr, step: s, loss: +L.toFixed(4) });
    if ([0, 10, 50, 200, 500].includes(s)) marks.push(`${s}: ${L.toFixed(3)}`);
    const gw = [0, 0, 0];
    let gb = 0;
    for (const { x, y } of rows) {
      const e = predict(w, b, x) - y;
      for (let i = 0; i < 3; i++) gw[i] += e * x[i];
      gb += e;
    }
    for (let i = 0; i < 3; i++) w[i] -= (lr * gw[i]) / rows.length;
    b -= (lr * gb) / rows.length;
  }
  console.log(`学習率 ${String(lr).padStart(4)} の損失（ステップ: 値）  ${marks.join("  ")}`);
}

// 3. グラフ (Vega-Lite) の spec
const spec = {
  $schema: "https://vega.github.io/schema/vega-lite/v6.json",
  config: { font: 'system-ui, -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif', axis: { labelFontSize: 13, titleFontSize: 14 }, legend: { labelFontSize: 13, titleFontSize: 13, orient: "bottom" }, title: { fontSize: 15 } },
  padding: { left: 16, right: 16, top: 8, bottom: 8 },
  title: "損失 — 下がって落ち着けばよい",
  width: 300,
  height: 200,
  data: { values: curves },
  mark: { type: "line", strokeWidth: 2 },
  encoding: {
    x: { field: "step", type: "quantitative", title: "ステップ", axis: { tickCount: 5 } },
    y: { field: "loss", type: "quantitative", title: "損失", axis: { tickCount: 5 } },
    color: { field: "lr", type: "nominal", title: "学習率", scale: { domain: [0.1, 3, 30], range: ["#0969da", "#1a7f37", "#d1242f"] } },
  },
};
const path = new URL("../figures/03-loss.vl.json", import.meta.url);
const text = `${JSON.stringify(spec, null, 1)}\n`;
if (process.argv.includes("--write-spec")) writeFileSync(path, text);
if (process.argv.includes("--check-spec")) {
  let cur = "";
  try { cur = readFileSync(path, "utf8"); } catch {}
  console.log(cur === text ? "spec: figures/03-loss.vl.json is up to date" : "spec: figures/03-loss.vl.json is STALE");
}

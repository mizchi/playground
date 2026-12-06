// 06 の図: ヒットの段差 (0 か 1) と、sigmoid でなめらかにした形を、温度ごとに描く Vega-Lite の spec を作る。
//   node examples/06-chart.ts --write-spec | --check-spec
import { readFileSync, writeFileSync } from "node:fs";

const values: { d: number; curve: string; v: number }[] = [];
for (let i = -60; i <= 60; i++) {
  const d = i / 20; // log TTL − log 次までの間隔
  values.push({ d, curve: "段差（本当のヒット）", v: d >= 0 ? 1 : 0 });
  for (const tau of [0.02, 0.25, 2]) values.push({ d, curve: `温度 ${tau}`, v: +(1 / (1 + Math.exp(-d / tau))).toFixed(4) });
}
const curves = ["段差（本当のヒット）", "温度 0.02", "温度 0.25", "温度 2"];
const spec = {
  $schema: "https://vega.github.io/schema/vega-lite/v6.json",
  config: { font: 'system-ui, -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif', axis: { labelFontSize: 13, titleFontSize: 14 }, legend: { labelFontSize: 13, titleFontSize: 13, orient: "bottom", columns: 1 }, title: { fontSize: 15 } },
  padding: { left: 16, right: 16, top: 8, bottom: 8 },
  title: "ヒットの段差 — 温度が小さいほど段差に近い",
  width: 300,
  height: 200,
  data: { values },
  mark: { type: "line", strokeWidth: 2, interpolate: "step-after" },
  encoding: {
    x: { field: "d", type: "quantitative", title: "log(TTL) − log(次までの間隔)" },
    y: { field: "v", type: "quantitative", title: "ヒット" },
    color: { field: "curve", type: "nominal", title: null, sort: curves, scale: { domain: curves, range: ["#1f2328", "#d1242f", "#bf8700", "#0969da"] } },
  },
};
const path = new URL("../figures/06-soft.vl.json", import.meta.url);
const text = `${JSON.stringify(spec, null, 1)}\n`;
if (process.argv.includes("--write-spec")) writeFileSync(path, text);
if (process.argv.includes("--check-spec")) {
  let cur = "";
  try { cur = readFileSync(path, "utf8"); } catch {}
  console.log(cur === text ? "spec: figures/06-soft.vl.json is up to date" : "spec: figures/06-soft.vl.json is STALE");
}

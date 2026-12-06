// 05 効くかどうかを測る: 単純なルール (ベースライン) と、未来を見た上限で挟む。
//   node examples/05-measure.ts                 表を出す
//   node examples/05-measure.ts --write-spec    figures/05-hits.vl.json を書き直す
//   node examples/05-measure.ts --check-spec    グラフの値が、いまの計算と一致するかを確かめる
import { readFileSync, writeFileSync } from "node:fs";
import { backward } from "./04-backprop.answer.ts";
import { hitRate, makeDataset, splitByTime } from "./data.ts";
import { accuracy, predict, train } from "./lr.ts";
import { seenAtLeast, tuneRule } from "./rule.ts";
import { fit, forward, init } from "./mlp.ts";

const rows = makeDataset();
const { train: past, test: future } = splitByTime(rows);
const { w, b } = train(past);
const lr = (x: number[]) => predict(w, b, x);
const net = fit(init(3, 8, 1), past, backward, 20, 0.05);
const mlp = (x: number[]) => forward(net, x).p;

// 1. ヒット率を、調整したルール (ベースライン) と上限で挟む
type Policy = [string, (r: (typeof rows)[number]) => boolean];
const policiesFor = (k: number): Policy[] => [
  ["全部入れる（LRU）", () => true],
  ["2 回目から入れる", seenAtLeast(1)],
  ["調整したルール", seenAtLeast(k)], // k は前半のデータだけで選ぶ
  ["ロジスティック回帰", (r) => lr(r.x) >= 0.5],
  ["MLP", (r) => mlp(r.x) >= 0.5],
  ["上限（未来を見る）", (r) => r.y === 1],
];
const bars: { cap: string; policy: string; hit: number }[] = [];
for (const cap of [50, 100, 200]) {
  const k = tuneRule(past, cap);
  console.log(`容量 ${String(cap).padStart(3)}: 調整したルールは「前に ${k} 回以上見たら入れる」（前半で選んだ）`);
  const cells = policiesFor(k).map(([name, f]) => {
    const h = hitRate(rows, cap, f) * 100;
    bars.push({ cap: `容量 ${cap}`, policy: name, hit: +h.toFixed(1) });
    return `${name} ${h.toFixed(1)}%`;
  });
  console.log(`容量 ${String(cap).padStart(3)}: ${cells.join("  ")}`);
}
// 上限はラベル (200 リクエスト以内にまた来るか) を完全に当てた値で、ヒット率の本当の最大ではない
console.log(`参考: 「300 リクエスト以内にまた来る」を完全に当てて入れると、容量 100 で ${(hitRate(rows, 100, (r) => r.next <= 300) * 100).toFixed(1)}%`);

// 2. 正解率の落とし穴: 「また来る」は全体の 3 割弱しかない
const pos = future.filter((r) => r.y === 1).length / future.length;
const posPast = past.filter((r) => r.y === 1).length / past.length;
console.log(`前半で「また来る」の割合: ${(posPast * 100).toFixed(1)}%（前半の正解率: 全部「来ない」 ${(accuracy(() => 0, past) * 100).toFixed(1)}%、ロジスティック回帰 ${(accuracy(lr, past) * 100).toFixed(1)}%）`);
console.log(`後半で「また来る」の割合: ${(pos * 100).toFixed(1)}%`);
console.log(`正解率: 全部「来ない」と答える ${(accuracy(() => 0, future) * 100).toFixed(1)}%、ロジスティック回帰 ${(accuracy(lr, future) * 100).toFixed(1)}%、MLP ${(accuracy(mlp, future) * 100).toFixed(1)}%`);

const names = policiesFor(1).map(([n]) => n);
const spec = {
  $schema: "https://vega.github.io/schema/vega-lite/v6.json",
  config: { font: 'system-ui, -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif', axis: { labelFontSize: 13, titleFontSize: 14, grid: false }, title: { fontSize: 15 }, view: { stroke: null } },
  padding: { left: 72, right: 24, top: 8, bottom: 8 },
  title: "ヒット率 — 2 本の線の間のどこか",
  vconcat: ["容量 50", "容量 100", "容量 200"].map((cap) => ({
    title: { text: cap, fontSize: 14, anchor: "start" },
    width: 240,
    height: 140,
    data: { values: bars.filter((d) => d.cap === cap) },
    layer: [
      {
        mark: "bar",
        encoding: {
          y: { field: "policy", type: "nominal", sort: names, title: null },
          x: { field: "hit", type: "quantitative", title: "ヒット率（%）", scale: { domain: [0, 60] } },
          color: { field: "policy", type: "nominal", legend: null, sort: names, scale: { domain: names, range: ["#8c959f", "#6e7781", "#424a53", "#d1242f", "#bf3989", "#0969da"] } },
        },
      },
      { mark: { type: "text", align: "left", dx: 4, fontSize: 13 }, encoding: { y: { field: "policy", type: "nominal", sort: names }, x: { field: "hit", type: "quantitative" }, text: { field: "hit", type: "quantitative", format: ".1f" } } },
    ],
  })),
};
const path = new URL("../figures/05-hits.vl.json", import.meta.url);
const text = `${JSON.stringify(spec, null, 1)}\n`;
if (process.argv.includes("--write-spec")) writeFileSync(path, text);
if (process.argv.includes("--check-spec")) {
  let cur = "";
  try { cur = readFileSync(path, "utf8"); } catch {}
  console.log(cur === text ? "spec: figures/05-hits.vl.json is up to date" : "spec: figures/05-hits.vl.json is STALE");
}

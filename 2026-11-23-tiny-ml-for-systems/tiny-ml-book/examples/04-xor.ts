// 04 XOR: 「どちらか片方だけ 1 なら 1」は、ロジスティック回帰では学べず、隠れ層を足すと学べる。
//   node examples/04-xor.ts
import { backward } from "./04-backprop.answer.ts";
import { predict, train } from "./lr.ts";
import { fit, forward, init } from "./mlp.ts";

const xor = [
  { key: 0, x: [0, 0], y: 0 },
  { key: 0, x: [0, 1], y: 1 },
  { key: 0, x: [1, 0], y: 1 },
  { key: 0, x: [1, 1], y: 0 },
];
const show = (name: string, f: (x: number[]) => number) =>
  console.log(`${name}: ${xor.map(({ x }) => `[${x}]→${f(x).toFixed(2)}`).join("  ")}`);

const { w, b } = train(xor, 5000, 1);
show("ロジスティック回帰", (x) => predict(w, b, x));
const net = fit(init(2, 4, 2), xor, backward);
show("MLP（隠れ層 4）     ", (x) => forward(net, x).p);
console.log("正解:              [0,0]→0  [0,1]→1  [1,0]→1  [1,1]→0");

// 誤りのある逆伝搬 (演習の出発点) では、学習がうまくいかない。
// ただ、出力からは、原因がデータか、設定か、コードの誤りかは分からない (それを切り分けるのが勾配チェック)
const { backward: buggy } = await import("./04-backprop.ts");
const net2 = fit(init(2, 4, 2), xor, buggy);
show("MLP（誤りのある逆伝搬）", (x) => forward(net2, x).p);

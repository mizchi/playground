// 04 の演習の答え: 誤差逆伝搬 (1 サンプルぶんの勾配)。
import { forward, type Grads, type Net } from "./mlp.ts";

export function backward(n: Net, x: number[], y: number): Grads {
  const { a, p } = forward(n, x);
  const d2 = p - y; // 出力の誤差 (sigmoid と交差エントロピーの組み合わせだと、予測 − 正解 になる)
  const w2 = a.map((v) => d2 * v); // 出力の重みの勾配 = 出力の誤差 × 隠れ層の値
  const d1 = n.w2.map((w, j) => (a[j] > 0 ? w * d2 : 0)); // 隠れ層の誤差: 出力の重みで戻し、ReLU が 0 にした所は消す
  const W1 = d1.map((d) => x.map((v) => d * v)); // 隠れ層の重みの勾配 = 隠れ層の誤差 × 入力
  return { W1, b1: d1, w2, b2: d2 };
}

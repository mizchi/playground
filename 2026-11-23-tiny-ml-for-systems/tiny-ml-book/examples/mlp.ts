// 隠れ層が 1 つの小さな MLP。入力 → 隠れ層 (ReLU) → 出力 (sigmoid)。
import { rng } from "./data.ts";

export interface Net {
  W1: number[][]; // 隠れ層の重み (隠れ層の数 × 入力の数)
  b1: number[];
  w2: number[]; // 出力の重み (隠れ層の数)
  b2: number;
}
export type Grads = Net; // 勾配は、重みと同じ形

export function init(inputs: number, hidden: number, seed = 1): Net {
  const r = rng(seed);
  const rand = () => (r() * 2 - 1) * Math.sqrt(2 / inputs);
  return {
    W1: Array.from({ length: hidden }, () => Array.from({ length: inputs }, rand)),
    b1: new Array(hidden).fill(0.1),
    w2: Array.from({ length: hidden }, rand),
    b2: 0,
  };
}

/** a は隠れ層の値 (ReLU の後)、p は出力 */
export function forward(n: Net, x: number[]): { a: number[]; p: number } {
  const a = n.W1.map((row, j) => Math.max(0, n.b1[j] + row.reduce((s, w, i) => s + w * x[i], 0)));
  const z = n.b2 + a.reduce((s, v, j) => s + n.w2[j] * v, 0);
  return { a, p: 1 / (1 + Math.exp(-z)) };
}

export function lossOf(n: Net, data: { x: number[]; y: number }[]): number {
  let s = 0;
  for (const { x, y } of data) {
    const { p } = forward(n, x);
    s -= y * Math.log(p + 1e-12) + (1 - y) * Math.log(1 - p + 1e-12);
  }
  return s / data.length;
}

/** backward (1 サンプルぶんの勾配を返す関数) を使って、勾配降下で学習する */
export function fit(n: Net, data: { x: number[]; y: number }[], backward: (n: Net, x: number[], y: number) => Grads, steps = 3000, lr = 0.5): Net {
  for (let s = 0; s < steps; s++) {
    for (const { x, y } of data) {
      const g = backward(n, x, y);
      n.W1.forEach((row, j) => row.forEach((_, i) => (row[i] -= lr * g.W1[j][i])));
      n.b1.forEach((_, j) => (n.b1[j] -= lr * g.b1[j]));
      n.w2.forEach((_, j) => (n.w2[j] -= lr * g.w2[j]));
      n.b2 -= lr * g.b2;
    }
  }
  return n;
}

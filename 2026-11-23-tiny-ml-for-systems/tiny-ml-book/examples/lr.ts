// ロジスティック回帰: 重み付きの和を sigmoid に通して、0〜1 の値 (入れるべき度合い) にするモデル。
import type { Row } from "./data.ts";

export const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** モデルの出力: sigmoid(w·x + b) */
export function predict(w: number[], b: number, x: number[]): number {
  let z = b;
  for (let i = 0; i < x.length; i++) z += w[i] * x[i];
  return sigmoid(z);
}

/** 損失 (交差エントロピー): 予測が正解から外れるほど大きくなる */
export function loss(w: number[], b: number, rows: Row[]): number {
  let s = 0;
  for (const { x, y } of rows) {
    const p = predict(w, b, x);
    s -= y * Math.log(p + 1e-12) + (1 - y) * Math.log(1 - p + 1e-12);
  }
  return s / rows.length;
}

/** 勾配降下で学習する。損失を w と b で微分した値 (勾配) の逆向きに、少しずつ動かす */
export function train(rows: Row[], steps = 2000, lr = 3.0): { w: number[]; b: number } {
  const d = rows[0].x.length;
  const w = new Array<number>(d).fill(0);
  let b = 0;
  for (let s = 0; s < steps; s++) {
    const gw = new Array<number>(d).fill(0);
    let gb = 0;
    for (const { x, y } of rows) {
      const e = predict(w, b, x) - y; // 予測 − 正解 (これが勾配のもとになる)
      for (let i = 0; i < d; i++) gw[i] += e * x[i];
      gb += e;
    }
    for (let i = 0; i < d; i++) w[i] -= (lr * gw[i]) / rows.length;
    b -= (lr * gb) / rows.length;
  }
  return { w, b };
}

/** 正解率: 0.5 以上を「また来る」と予測したとき、ラベルと一致した割合 */
export function accuracy(f: (x: number[]) => number, rows: Row[]): number {
  let ok = 0;
  for (const { x, y } of rows) if ((f(x) >= 0.5 ? 1 : 0) === y) ok++;
  return ok / rows.length;
}

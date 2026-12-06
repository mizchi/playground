// 02 の演習の答え。
/** 重み w・定数 b のモデルで、特徴量 x の出力 (0〜1) を返す */
export function predict(w: number[], b: number, x: number[]): number {
  let z = b;
  for (let i = 0; i < x.length; i++) z += w[i] * x[i];
  return 1 / (1 + Math.exp(-z));
}

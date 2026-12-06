// 04 の演習: この誤差逆伝搬には誤りが 1 つある。直して、
//   node examples/04-gradcheck.ts examples/04-backprop.ts
// が PASS になるようにする。
import { forward, type Grads, type Net } from "./mlp.ts";

export function backward(n: Net, x: number[], y: number): Grads {
  const { a, p } = forward(n, x);
  const d2 = p - y; // 出力の誤差
  const w2 = a.map((v) => d2 * v); // 出力の重みの勾配
  const d1 = n.w2.map((w) => w * d2); // 隠れ層の誤差
  const W1 = d1.map((d) => x.map((v) => d * v)); // 隠れ層の重みの勾配
  return { W1, b1: d1, w2, b2: d2 };
}

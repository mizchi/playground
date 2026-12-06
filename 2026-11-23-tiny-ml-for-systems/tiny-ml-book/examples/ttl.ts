// TTL (どれだけ残すか) を、キャッシュのヒット率そのものを損失にして学習する。6 章・7 章で使う。
import type { Row } from "./data.ts";

// TTL のモデル: log(TTL) = c + v・x (特徴量の重み付きの和)。パラメータは [c, v0, v1, v2] の 4 つ
export const logTtl = (p: number[], x: number[]) => p[0] + p[1] * x[0] + p[2] * x[1] + p[3] * x[2];

// なめらかにした目的: TTL より早く次が来ればヒット。段差を sigmoid に置き換える
//   ヒット     ≈ sigmoid((log TTL − log 次までの間隔) / 温度)
//   占有       = min(次までの間隔, TTL) の平均 = キャッシュに平均何個入っているか
//   損失       = −ヒット + 10 × max(0, 占有 / 容量 − 1)²     (容量を超えた分だけ罰する)
export function terms(p: number[], data: Row[], tau: number) {
  let hit = 0, occ = 0;
  for (const r of data) {
    const lt = logTtl(p, r.x);
    if (Number.isFinite(r.next)) hit += 1 / (1 + Math.exp(-(lt - Math.log(r.next)) / tau));
    occ += Math.min(r.next, Math.exp(lt));
  }
  return { hit: hit / data.length, occ: occ / data.length };
}
function lossOf(p: number[], data: Row[], tau: number, CAP: number) {
  const { hit, occ } = terms(p, data, tau);
  return -hit + 10 * Math.max(0, occ / CAP - 1) ** 2;
}

/** 学習の後、定数 c だけをずらして、平均の占有をちょうど容量に合わせる (占有は c について単調なので二分探索) */
function calibrate(p: number[], past: Row[], tau: number, CAP: number): number[] {
  let lo = -20, hi = 20;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (terms([p[0] + mid, ...p.slice(1)], past, tau).occ < CAP) lo = mid;
    else hi = mid;
  }
  return [p[0] + lo, ...p.slice(1)];
}

/**
 * 勾配は数値で測る (少し動かして差を取る)。JAX などの自動微分は、これを速く正確にやる道具。
 * 重みの動かし方は Adam: 勾配の移動平均を、勾配の大きさの移動平均 (の平方根) で割って歩幅にする。
 * at に並べたステップ数で、そのときの (容量に合わせた) パラメータを onStep に渡す
 */
export function learn(past: Row[], tau: number, CAP = 100, steps = 2000, at: number[] = [], onStep?: (k: number, p: number[]) => void): number[] {
  const p = [Math.log(200), 0, 0, 0];
  const m = [0, 0, 0, 0], v = [0, 0, 0, 0];
  for (let k = 1; k <= steps; k++) {
    const g = p.map((_, i) => {
      const up = [...p], down = [...p];
      up[i] += 1e-4;
      down[i] -= 1e-4;
      return (lossOf(up, past, tau, CAP) - lossOf(down, past, tau, CAP)) / 2e-4;
    });
    for (let i = 0; i < 4; i++) {
      m[i] = 0.9 * m[i] + 0.1 * g[i];
      v[i] = 0.999 * v[i] + 0.001 * g[i] * g[i];
      p[i] -= (0.2 * (m[i] / (1 - 0.9 ** k))) / (Math.sqrt(v[i] / (1 - 0.999 ** k)) + 1e-8);
    }
    if (onStep && at.includes(k)) onStep(k, calibrate(p, past, tau, CAP));
  }
  return calibrate(p, past, tau, CAP);
}

/** パラメータ p から、特徴量 x の TTL を返す関数を作る */
export const ttlOf = (p: number[]) => (x: number[]) => Math.exp(logTtl(p, x));

/** 本物のキャッシュ: 期限 (今 + TTL) の早いものから追い出す。容量はキーの数で厳密に守る。ヒットは列の後半で数える */
export function ttlCacheHitRate(rows: Row[], ttl: (x: number[]) => number, CAP = 100): number {
  const expiry = new Map<number, number>();
  const start = Math.floor(rows.length / 2);
  let hits = 0;
  rows.forEach((r, t) => {
    const e = expiry.get(r.key);
    const hit = e !== undefined && e >= t;
    if (e !== undefined && !hit) expiry.delete(r.key);
    const newExp = t + ttl(r.x);
    if (hit || expiry.size < CAP) expiry.set(r.key, newExp);
    else {
      // 満杯: 期限が一番早いものと比べ、新しいほうが長く残る予定なら入れ替える
      let vk = -1, ve = Infinity;
      for (const [k, x] of expiry) if (x < ve) [vk, ve] = [k, x];
      if (newExp > ve) {
        expiry.delete(vk);
        expiry.set(r.key, newExp);
      }
    }
    if (hit && t >= start) hits++;
  });
  return hits / (rows.length - start);
}

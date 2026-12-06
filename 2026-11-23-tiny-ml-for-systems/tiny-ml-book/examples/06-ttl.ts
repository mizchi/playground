// 06 目的を直接最適化する: キャッシュのヒット率そのものを損失に書いて、TTL (どれだけ残すか) を学習する。
//   node examples/06-ttl.ts            温度 0.25 で学習し、本物のキャッシュで確かめる
//   node examples/06-ttl.ts --tau      温度を 3 通り変えて比べる (演習)
import { hitRate, makeDataset, type Row, splitByTime } from "./data.ts";

const rows = makeDataset();
const { train: past } = splitByTime(rows);
const CAP = 100;

// TTL のモデル: log(TTL) = c + v・x (特徴量の重み付きの和)。パラメータは [c, v0, v1, v2] の 4 つ
const logTtl = (p: number[], x: number[]) => p[0] + p[1] * x[0] + p[2] * x[1] + p[3] * x[2];

// なめらかにした目的: TTL より早く次が来ればヒット。段差を sigmoid に置き換える
//   ヒット     ≈ sigmoid((log TTL − log 次までの間隔) / 温度)
//   占有       = min(次までの間隔, TTL) の平均 = キャッシュに平均何個入っているか
//   損失       = −ヒット + 10 × max(0, 占有 / 容量 − 1)²     (容量を超えた分だけ罰する)
function terms(p: number[], data: Row[], tau: number) {
  let hit = 0, occ = 0;
  for (const r of data) {
    const lt = logTtl(p, r.x);
    if (Number.isFinite(r.next)) hit += 1 / (1 + Math.exp(-(lt - Math.log(r.next)) / tau));
    occ += Math.min(r.next, Math.exp(lt));
  }
  return { hit: hit / data.length, occ: occ / data.length };
}
function lossOf(p: number[], data: Row[], tau: number) {
  const { hit, occ } = terms(p, data, tau);
  return -hit + 10 * Math.max(0, occ / CAP - 1) ** 2;
}

/** 勾配は数値で測る (少し動かして差を取る)。JAX などの自動微分は、これを速く正確にやる道具 */
function learn(tau: number, steps = 800) {
  const p = [Math.log(200), 0, 0, 0];
  const m = [0, 0, 0, 0], v = [0, 0, 0, 0]; // Adam (勾配の移動平均で歩幅を決める勾配降下)
  for (let k = 1; k <= steps; k++) {
    const g = p.map((_, i) => {
      const up = [...p], down = [...p];
      up[i] += 1e-4;
      down[i] -= 1e-4;
      return (lossOf(up, past, tau) - lossOf(down, past, tau)) / 2e-4;
    });
    for (let i = 0; i < 4; i++) {
      m[i] = 0.9 * m[i] + 0.1 * g[i];
      v[i] = 0.999 * v[i] + 0.001 * g[i] * g[i];
      p[i] -= (0.2 * (m[i] / (1 - 0.9 ** k))) / (Math.sqrt(v[i] / (1 - 0.999 ** k)) + 1e-8);
    }
  }
  // 学習の後、定数 c をずらして、平均の占有をちょうど容量に合わせる (占有は c について単調なので二分探索)
  let lo = -20, hi = 20;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (terms([p[0] + mid, ...p.slice(1)], past, tau).occ < CAP) lo = mid;
    else hi = mid;
  }
  p[0] += lo;
  return p;
}

/** 本物のキャッシュ: 期限 (今 + TTL) の早いものから追い出す。容量はキーの数で厳密に守る */
function ttlCacheHitRate(p: number[]): number {
  const expiry = new Map<number, number>();
  const start = Math.floor(rows.length / 2);
  let hits = 0;
  rows.forEach((r, t) => {
    const e = expiry.get(r.key);
    const hit = e !== undefined && e >= t;
    if (e !== undefined && !hit) expiry.delete(r.key);
    const newExp = t + Math.exp(logTtl(p, r.x));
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

const taus = process.argv.includes("--tau") ? [0.02, 0.25, 2] : [0.25];
for (const tau of taus) {
  const p = learn(tau);
  const { hit } = terms(p, past, tau);
  console.log(`温度 ${tau}: なめらかにしたヒット ${(hit * 100).toFixed(1)}%（学習用の前半）、本物のキャッシュのヒット率 ${(ttlCacheHitRate(p) * 100).toFixed(1)}%（後半）`);
  console.log(`  学習した log(TTL) = ${p[0].toFixed(2)} + ${p[1].toFixed(2)}×参照回数 + ${p[2].toFixed(2)}×前回からの間隔 + ${p[3].toFixed(2)}×サイズ`);
}
if (!process.argv.includes("--tau")) {
  console.log(`比べる相手（5 章と同じ容量 ${CAP}）: 全部入れる ${(hitRate(rows, CAP, () => true) * 100).toFixed(1)}%、ベースライン ${(hitRate(rows, CAP, (r) => r.x[0] > 0) * 100).toFixed(1)}%`);
}

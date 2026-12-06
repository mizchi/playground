// 手で書くルール「前に k 回以上見たキーなら入れる」と、その k を過去のデータで選ぶ関数。
import { hitRate, type Row } from "./data.ts";

/** 前に k 回以上見たキーなら入れる (k = 1 が 1 章の「2 回目から入れる」) */
export const seenAtLeast = (k: number) => (r: Row) => r.x[0] >= Math.log1p(k) / 4 - 1e-12;

/**
 * 過去のデータ (past) だけで k を選ぶ。hitRate は渡した列の後半でヒットを数えるので、
 * past の前半でキャッシュを温め、past の後半で比べることになる
 */
export function tuneRule(past: Row[], capacity: number, ks = [1, 2, 3, 5, 7, 10, 15, 20]): number {
  let best = ks[0], bestHit = -1;
  for (const k of ks) {
    const h = hitRate(past, capacity, seenAtLeast(k));
    if (h > bestHit) [best, bestHit] = [k, h];
  }
  return best;
}

// 教材用の小さな合成データ: キャッシュへのリクエスト列と、そこから作る「特徴量」と「ラベル」。
//
// リクエストは 3 種類が混ざっている:
//   5 割: よく使われる 300 個のキーのどれか (小さい番号ほど人気。サイズは中くらい)
//   3 割: 二度と来ない新しいキー (クローラなど。サイズは大きめ)
//   2 割: 「バースト」。新しい小さいキーが、短い間に何度か来て、それきりになる (ニュースなど)
// キャッシュの判断は「このキーは、近いうちにまた来るか」を当てること。

/** 決定的な乱数 (同じ seed なら毎回同じ列になる) */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Row {
  key: number; // どのキーへのリクエストか
  x: number[]; // 特徴量: [これまでの参照回数, 前回からの間隔, サイズ] (どれも 0〜1 くらいにそろえる)
  y: number; // ラベル: 次の H リクエスト以内にまた来たら 1、来なかったら 0
  next: number; // 次に同じキーが来るまでのリクエスト数 (来なければ Infinity)。6 章で使う
}

export const FEATURES = ["参照回数", "前回からの間隔", "サイズ"];

/**
 * n リクエストの列を作り、各リクエストの特徴量とラベルを返す。
 * shifted = true は 7 章用: バーストのキーを大きく、二度と来ないキーを小さくした「性質の変わった」データ
 */
export function makeDataset(n = 20000, H = 200, seed = 1, shifted = false): Row[] {
  const r = rng(seed);
  const keys: number[] = [];
  const size = new Map<number, number>();
  const bursts: { key: number; left: number }[] = [];
  let next = 1000;
  for (let i = 0; i < n; i++) {
    const u = r();
    let k: number;
    if (u < 0.5) {
      k = Math.floor(300 * r() * r()); // 人気のキー
      if (!size.has(k)) size.set(k, Math.round(4000 * Math.exp(2 * r())));
    } else if (u < 0.8) {
      k = next++; // 二度と来ないキー
      size.set(k, shifted ? Math.round(500 * Math.exp(r())) : Math.round(20000 * Math.exp(2 * r())));
    } else {
      if (bursts.length === 0 || r() < 0.25) {
        bursts.push({ key: next, left: 2 + Math.floor(6 * r()) });
        size.set(next++, shifted ? Math.round(20000 * Math.exp(2 * r())) : Math.round(500 * Math.exp(r())));
      }
      const j = Math.floor(r() * bursts.length);
      k = bursts[j].key;
      if (--bursts[j].left === 0) bursts.splice(j, 1);
    }
    keys.push(k);
  }
  // ラベルには「未来」が要るので、後ろから見て、同じキーが次に来る位置を求める
  const nextUse = new Array<number>(n).fill(-1);
  const seenAt = new Map<number, number>();
  for (let i = n - 1; i >= 0; i--) {
    nextUse[i] = seenAt.get(keys[i]) ?? -1;
    seenAt.set(keys[i], i);
  }
  // 特徴量は「その時点までに分かること」だけで作る
  const count = new Map<number, number>();
  const last = new Map<number, number>();
  const rows: Row[] = [];
  for (let i = 0; i < n; i++) {
    const k = keys[i];
    const c = count.get(k) ?? 0;
    const gap = last.has(k) ? i - last.get(k)! : 0;
    rows.push({
      key: k,
      x: [Math.log1p(c) / 4, Math.log1p(gap) / 10, Math.log2(size.get(k)!) / 20],
      y: nextUse[i] >= 0 && nextUse[i] - i <= H ? 1 : 0,
      next: nextUse[i] >= 0 ? nextUse[i] - i : Infinity,
    });
    count.set(k, c + 1);
    last.set(k, i);
  }
  return rows;
}

/** 前半で学習し、後半で確かめる (過去で学んで、未来で試す) */
export function splitByTime(rows: Row[]): { train: Row[]; test: Row[] } {
  const h = Math.floor(rows.length / 2);
  return { train: rows.slice(0, h), test: rows.slice(h) };
}

/**
 * 小さな LRU キャッシュ (容量はキーの数) で、後半のヒット率を測る。
 * admit(row) が true のときだけ、外れたキーをキャッシュに入れる
 */
export function hitRate(rows: Row[], capacity: number, admit: (r: Row) => boolean): number {
  const cache = new Map<number, true>(); // Map は入れた順を覚えているので、先頭が一番古い
  const start = Math.floor(rows.length / 2);
  let hits = 0;
  rows.forEach((r, i) => {
    const hit = cache.has(r.key);
    if (hit) {
      cache.delete(r.key);
      cache.set(r.key, true); // 使ったので一番新しくする
    } else if (admit(r)) {
      cache.set(r.key, true);
      if (cache.size > capacity) cache.delete(cache.keys().next().value!); // 一番古いものを追い出す
    }
    if (hit && i >= start) hits++;
  });
  return hits / (rows.length - start);
}

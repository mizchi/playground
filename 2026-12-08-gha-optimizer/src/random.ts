// Seeded random numbers (mulberry32) and the distributions the experiment draws from.

export type Rng = () => number;

export function rng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** standard normal (Box-Muller) */
export function normal(r: Rng): number {
  const u = Math.max(r(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

/** n draws of median * exp(sigma * N(0, 1)) */
export function lognormal(n: number, median: number, sigma: number, r: Rng): number[] {
  return Array.from({ length: n }, () => median * Math.exp(sigma * normal(r)));
}

export const quantile = (xs: number[], q: number) => {
  const y = [...xs].sort((a, b) => a - b);
  if (!y.length) return NaN;
  const i = (y.length - 1) * q;
  const lo = Math.floor(i);
  return y[lo] + (y[Math.min(lo + 1, y.length - 1)] - y[lo]) * (i - lo);
};

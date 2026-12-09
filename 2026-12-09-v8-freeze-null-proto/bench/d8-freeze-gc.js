// d8 --trace-gc d8-freeze-gc.js
// Creates and freezes 1e6 null-prototype objects and keeps only the last one.
// With the per-object map copy (baseline), the maps pile up in old space.
const N = 1e6;
let keep;
const t0 = performance.now();
for (let i = 0; i < N; i++) {
  const o = Object.create(null); o.a = i; o.b = i + 1; o.c = i + 2;
  keep = Object.freeze(o);
}
print(`ms=${(performance.now() - t0).toFixed(1)} last=${keep.a}`);

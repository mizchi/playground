// Repro for the crbug issue draft (upstream/crbug-issue-draft.md).
//   d8 crbug-repro.js
//   node crbug-repro.js
// Optional map count (d8 or node with --allow-natives-syntax):
//   d8 --allow-natives-syntax crbug-repro.js -- maps
//
// Freezing a dictionary-mode object (Object.create(null) + properties, a
// {__proto__: null} literal, or an object that went to dictionary mode by
// `delete`) gives every object its own map, so a load site that sees many of
// them goes megamorphic.

const log = typeof console !== "undefined" ? console.log : print;
const args = typeof process !== "undefined" ? process.argv.slice(2)
           : typeof arguments !== "undefined" ? [...arguments] : [];

const N = 1000;    // objects per case
const ROUNDS = 7;  // report the median

const cases = {
  "Object.create(null)":         (i) => { const o = Object.create(null); o.a = i; o.b = i; o.c = i; return o; },
  "freeze(Object.create(null))": (i) => { const o = Object.create(null); o.a = i; o.b = i; o.c = i; return Object.freeze(o); },
  "freeze({__proto__: null})":   (i) => Object.freeze({ __proto__: null, a: i, b: i, c: i }),
  "freeze(after delete)":        (i) => { const o = { a: i, b: i, c: i, d: i }; delete o.d; return Object.freeze(o); },
  "freeze({a, b, c})":           (i) => Object.freeze({ a: i, b: i, c: i }),
};

// One load function per case (new Function with a unique body), so the
// inline caches of one case do not leak into the next.
let id = 0;
const makeSum = () => new Function("objs", `/* ${id++} */
  let s = 0;
  for (let i = 0; i < objs.length; i++) s += objs[i].a + objs[i].b + objs[i].c;
  return s;`);
const makeCreate = (make) => new Function("make", "n", `/* ${id++} */
  let last;
  for (let i = 0; i < n; i++) last = make(i);
  return last;`).bind(null, make);

function median(f) {
  const xs = [];
  for (let r = 0; r < ROUNDS; r++) xs.push(f());
  xs.sort((x, y) => x - y);
  return xs[ROUNDS >> 1];
}

function nsPer(fn, unitsPerCall) {
  let calls = 0;
  const t0 = performance.now();
  let t1 = t0;
  do { fn(); calls++; t1 = performance.now(); } while (t1 - t0 < 50);
  return ((t1 - t0) * 1e6) / (calls * unitsPerCall);
}

const countMaps = args.includes("maps")
  ? new Function("objs", `
      const reps = [];
      for (const o of objs) if (!reps.some((r) => %HaveSameMap(r, o))) reps.push(o);
      return reps.length;`)
  : null;

log(`${"case".padEnd(30)}${"create ns".padStart(11)}${"load ns".padStart(10)}${countMaps ? "   maps/" + N : ""}`);
for (const [name, make] of Object.entries(cases)) {
  const objs = Array.from({ length: N }, (_, i) => make(i));
  const sum = makeSum();
  const create = makeCreate(make);
  const load = median(() => nsPer(() => sum(objs), N * 3));
  const alloc = median(() => nsPer(() => create(N), N));
  const maps = countMaps ? `${String(countMaps(objs)).padStart(9)}` : "";
  log(`${name.padEnd(30)}${alloc.toFixed(1).padStart(11)}${load.toFixed(2).padStart(10)}${maps}`);
}

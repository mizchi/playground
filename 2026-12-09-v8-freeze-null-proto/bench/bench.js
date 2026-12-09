// node bench.js [filter]
// Microbenchmarks for Object.freeze / null-prototype objects.
// Every case gets its own freshly compiled function with unique source text,
// so the feedback (inline caches) of one case never leaks into another.
"use strict";

const N = 1000;          // objects per pool (reads), allocations per inner loop (creates)
const ROUNDS = 7;
const MIN_MS = 60;       // run each sample for at least this long

// NOTE: new Function() with identical source text hits V8's compilation cache
// and shares the feedback (IC state) between the resulting closures. A unique
// comment per function keeps every case's ICs independent.
let fnCounter = 0;
function makeFn(params, body) {
  return new Function("P", "NP", ...params, `/* fn ${fnCounter++} */ ${body}`).bind(null, P, NP);
}

// ---- object factories (each returns a fresh object with a, b, c) ----------
const factories = {
  "literal":                     "return { a: i, b: i + 1, c: i + 2 };",
  "freeze(literal)":             "return Object.freeze({ a: i, b: i + 1, c: i + 2 });",
  "Object.create(null)":         "const o = Object.create(null); o.a = i; o.b = i + 1; o.c = i + 2; return o;",
  "freeze(Object.create(null))": "const o = Object.create(null); o.a = i; o.b = i + 1; o.c = i + 2; return Object.freeze(o);",
  "{__proto__:null,...}":        "return { __proto__: null, a: i, b: i + 1, c: i + 2 };",
  "freeze({__proto__:null,...})":"return Object.freeze({ __proto__: null, a: i, b: i + 1, c: i + 2 });",
  "setProto(literal,null)":      "return Object.setPrototypeOf({ a: i, b: i + 1, c: i + 2 }, null);",
  "freeze(setProto(literal,null))": "return Object.freeze(Object.setPrototypeOf({ a: i, b: i + 1, c: i + 2 }, null));",
  // null prototype, but the map stays attached: change the prototype while the object is still empty
  "setProto({},null)+a,b,c":     "const o = Object.setPrototypeOf({}, null); o.a = i; o.b = i + 1; o.c = i + 2; return o;",
  "freeze(setProto({},null)+a,b,c)": "const o = Object.setPrototypeOf({}, null); o.a = i; o.b = i + 1; o.c = i + 2; return Object.freeze(o);",
  // non-null prototype
  "{__proto__:P,...}":           "return { __proto__: P, a: i, b: i + 1, c: i + 2 };",
  "freeze({__proto__:P,...})":   "return Object.freeze({ __proto__: P, a: i, b: i + 1, c: i + 2 });",
  "Object.create(P)+a,b,c":      "const o = Object.create(P); o.a = i; o.b = i + 1; o.c = i + 2; return o;",
  "freeze(Object.create(P)+a,b,c)": "const o = Object.create(P); o.a = i; o.b = i + 1; o.c = i + 2; return Object.freeze(o);",
  // prototype chain without Object.prototype: o -> NP (empty, null-proto) -> null
  "Object.create(NP)+a,b,c":     "const o = Object.create(NP); o.a = i; o.b = i + 1; o.c = i + 2; return o;",
  "freeze(Object.create(NP)+a,b,c)": "const o = Object.create(NP); o.a = i; o.b = i + 1; o.c = i + 2; return Object.freeze(o);",
};
const NP = Object.create(null);
const P = { m() { return 1; } };

function measure(fn, arg) {
  // returns ns per inner op (fn performs N ops per call)
  const samples = [];
  for (let r = 0; r < ROUNDS; r++) {
    let iters = 0;
    const t0 = performance.now();
    let t1 = t0;
    do { fn(arg); iters++; t1 = performance.now(); } while (t1 - t0 < MIN_MS);
    samples.push(((t1 - t0) * 1e6) / (iters * N));
  }
  samples.sort((x, y) => x - y);
  return samples[ROUNDS >> 1];
}

const filter = process.argv[2] ? new RegExp(process.argv[2]) : null;
const rows = [];
for (const [name, body] of Object.entries(factories)) {
  if (filter && !filter.test(name)) continue;

  // creation cost
  const make = makeFn(["i"], body);
  const createLoop = makeFn(["make"],
    `let s = 0; for (let i = 0; i < ${N}; i++) { const o = make(i); s += o.a; } return s;`);
  const createNs = measure(createLoop, make);

  // read cost: one monomorphic-in-source load site over a pool of N objects
  const pool = []; for (let i = 0; i < N; i++) pool.push(make(i));
  const readLoop = makeFn(["pool"],
    `let s = 0; for (let i = 0; i < pool.length; i++) { const o = pool[i]; s += o.a + o.b + o.c; } return s;`);
  const readNs = measure(readLoop, pool) / 3;

  // read cost when the pool is small (8 objects reused) -> fits megamorphic stub cache
  const small = pool.slice(0, 8);
  const readSmall = makeFn(["pool"],
    `let s = 0; for (let j = 0; j < ${N / 8}; j++) for (let i = 0; i < 8; i++) { const o = pool[i]; s += o.a + o.b + o.c; } return s;`);
  const readSmallNs = measure(readSmall, small) / 3;

  rows.push({ case: name, "create ns/obj": +createNs.toFixed(1),
              "read ns/prop (1000 objs)": +readNs.toFixed(2),
              "read ns/prop (8 objs)": +readSmallNs.toFixed(2) });
}
console.log(`node ${process.version} / V8 ${process.versions.v8}  flags: ${process.execArgv.join(" ") || "(none)"}`);
console.table(rows);

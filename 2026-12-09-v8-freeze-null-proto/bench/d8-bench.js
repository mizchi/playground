// d8 --allow-natives-syntax d8-bench.js [-- filter]
// d8 version of bench.js: creation / read cost, whether the objects of one
// case share a map, and the heap they take.
"use strict";

const N = 1000;          // objects per pool (reads), allocations per inner loop (creates)
const ROUNDS = 7;
const MIN_MS = 60;       // run each sample for at least this long

const P = { m() { return 1; } };

// new Function() with identical source text shares feedback through the
// compilation cache, so every generated function gets a unique comment.
let fnCounter = 0;
function makeFn(params, body) {
  return new Function("P", ...params, `/* fn ${fnCounter++} */ ${body}`).bind(null, P);
}

const dict = "const o = Object.create(null); o.a = i; o.b = i + 1; o.c = i + 2;";
const factories = {
  "literal":                        "return { a: i, b: i + 1, c: i + 2 };",
  "freeze(literal)":                "return Object.freeze({ a: i, b: i + 1, c: i + 2 });",
  "Object.create(null)":            `${dict} return o;`,
  "freeze(Object.create(null))":    `${dict} return Object.freeze(o);`,
  "seal(Object.create(null))":      `${dict} return Object.seal(o);`,
  "preventExt(Object.create(null))": `${dict} return Object.preventExtensions(o);`,
  "{__proto__:null,...}":           "return { __proto__: null, a: i, b: i + 1, c: i + 2 };",
  "freeze({__proto__:null,...})":   "return Object.freeze({ __proto__: null, a: i, b: i + 1, c: i + 2 });",
  "freeze(literal + delete)":       "const o = { a: i, b: i + 1, c: i + 2, d: 0 }; delete o.a; o.a = i; return Object.freeze(o);",
  "setProto(literal,null)":         "return Object.setPrototypeOf({ a: i, b: i + 1, c: i + 2 }, null);",
  "freeze(setProto(literal,null))": "return Object.freeze(Object.setPrototypeOf({ a: i, b: i + 1, c: i + 2 }, null));",
  "{__proto__:P,...}":              "return { __proto__: P, a: i, b: i + 1, c: i + 2 };",
  "freeze({__proto__:P,...})":      "return Object.freeze({ __proto__: P, a: i, b: i + 1, c: i + 2 });",
  "Object.create(P)":               "const o = Object.create(P); o.a = i; o.b = i + 1; o.c = i + 2; return o;",
  "freeze(Object.create(P))":       "const o = Object.create(P); o.a = i; o.b = i + 1; o.c = i + 2; return Object.freeze(o);",
};

function measure(fn, arg) {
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

function distinctMaps(objs) {
  const reps = [];
  for (const o of objs) if (!reps.some((r) => %HaveSameMap(r, o))) reps.push(o);
  return reps.length;
}

const filter = typeof arguments !== "undefined" && arguments[0] ? new RegExp(arguments[0]) : null;
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);
print(`d8 ${version()}`);
print(`${pad("case", 34)}${lpad("create ns", 11)}${lpad("read ns (1000)", 16)}${lpad("read ns (8)", 13)}${lpad("maps/1000", 11)}`);
for (const [name, body] of Object.entries(factories)) {
  if (filter && !filter.test(name)) continue;
  const make = makeFn(["i"], body);
  const createLoop = makeFn(["make"],
    `let s = 0; for (let i = 0; i < ${N}; i++) { const o = make(i); s += o.a; } return s;`);
  const createNs = measure(createLoop, make);

  const pool = []; for (let i = 0; i < N; i++) pool.push(make(i));
  const readLoop = makeFn(["pool"],
    `let s = 0; for (let i = 0; i < pool.length; i++) { const o = pool[i]; s += o.a + o.b + o.c; } return s;`);
  const readNs = measure(readLoop, pool) / 3;

  const small = pool.slice(0, 8);
  const readSmall = makeFn(["pool"],
    `let s = 0; for (let j = 0; j < ${N / 8}; j++) for (let i = 0; i < 8; i++) { const o = pool[i]; s += o.a + o.b + o.c; } return s;`);
  const readSmallNs = measure(readSmall, small) / 3;

  print(`${pad(name, 34)}${lpad(createNs.toFixed(1), 11)}${lpad(readNs.toFixed(2), 16)}${lpad(readSmallNs.toFixed(2), 13)}${lpad(distinctMaps(pool), 11)}`);
}

// node store-bench.js
// Cost of overwriting an existing property (o.a = v) per representation.
"use strict";
const N = 1000, ROUNDS = 7, MIN_MS = 60;
let fnCounter = 0;
const fn = (params, body) => new Function(...params, `/* fn ${fnCounter++} */ ${body}`);
const factories = {
  "literal": "return { a: i, b: i + 1, c: i + 2 };",
  "Object.create(null)": "const o = Object.create(null); o.a = i; o.b = i + 1; o.c = i + 2; return o;",
  "setProto({},null)+a,b,c": "const o = Object.setPrototypeOf({}, null); o.a = i; o.b = i + 1; o.c = i + 2; return o;",
};
function measure(f, arg) {
  const s = [];
  for (let r = 0; r < ROUNDS; r++) {
    let it = 0; const t0 = performance.now(); let t1 = t0;
    do { f(arg); it++; t1 = performance.now(); } while (t1 - t0 < MIN_MS);
    s.push(((t1 - t0) * 1e6) / (it * N));
  }
  return s.sort((x, y) => x - y)[ROUNDS >> 1];
}
const rows = [];
for (const [name, body] of Object.entries(factories)) {
  const make = fn(["i"], body);
  const pool = Array.from({ length: N }, (_, i) => make(i));
  const write = fn(["pool"], "for (let i = 0; i < pool.length; i++) { const o = pool[i]; o.a = i; o.b = i; o.c = i; }");
  rows.push({ case: name, "write ns/prop (1000 objs)": +(measure(write, pool) / 3).toFixed(2) });
}
console.log(`node ${process.version} / V8 ${process.versions.v8}`);
console.table(rows);

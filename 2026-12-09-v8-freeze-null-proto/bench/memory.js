// node --expose-gc --allow-natives-syntax memory.js
// Heap bytes per object and number of distinct maps for 100k objects.
"use strict";
const COUNT = 100_000;
const factories = {
  "literal": (i) => ({ a: i, b: i + 1, c: i + 2 }),
  "freeze(literal)": (i) => Object.freeze({ a: i, b: i + 1, c: i + 2 }),
  "Object.create(null)": (i) => { const o = Object.create(null); o.a = i; o.b = i + 1; o.c = i + 2; return o; },
  "freeze(Object.create(null))": (i) => { const o = Object.create(null); o.a = i; o.b = i + 1; o.c = i + 2; return Object.freeze(o); },
  "setProto(literal,null)": (i) => Object.setPrototypeOf({ a: i, b: i + 1, c: i + 2 }, null),
  "freeze(setProto(literal,null))": (i) => Object.freeze(Object.setPrototypeOf({ a: i, b: i + 1, c: i + 2 }, null)),
};
const rows = [];
for (const [name, make] of Object.entries(factories)) {
  make(0); make(1);  // warm up transitions
  gc(); gc();
  const before = process.memoryUsage().heapUsed;
  const keep = new Array(COUNT);
  for (let i = 0; i < COUNT; i++) keep[i] = make(i);
  gc(); gc();
  const after = process.memoryUsage().heapUsed;
  // count distinct maps among the first 1000 objects
  const reps = [];
  for (let i = 0; i < 1000; i++) {
    if (!reps.some((r) => %HaveSameMap(r, keep[i]))) reps.push(keep[i]);
  }
  rows.push({ case: name, "bytes/obj": Math.round((after - before) / COUNT - 4 /* array slot */),
              "distinct maps in first 1000": reps.length });
}
console.log(`node ${process.version} / V8 ${process.versions.v8}`);
console.table(rows);

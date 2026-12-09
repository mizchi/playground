// d8 --allow-natives-syntax --expose-gc d8-memory.js
// Heap bytes per object (performance.measureMemory) and distinct maps.
"use strict";
const COUNT = 100_000;
const P = { m() { return 1; } };
const factories = {
  "literal": (i) => ({ a: i, b: i + 1, c: i + 2 }),
  "freeze(literal)": (i) => Object.freeze({ a: i, b: i + 1, c: i + 2 }),
  "Object.create(null)": (i) => { const o = Object.create(null); o.a = i; o.b = i + 1; o.c = i + 2; return o; },
  "freeze(Object.create(null))": (i) => { const o = Object.create(null); o.a = i; o.b = i + 1; o.c = i + 2; return Object.freeze(o); },
  "freeze(setProto(literal,null))": (i) => Object.freeze(Object.setPrototypeOf({ a: i, b: i + 1, c: i + 2 }, null)),
  "freeze({__proto__:P,...})": (i) => Object.freeze({ __proto__: P, a: i, b: i + 1, c: i + 2 }),
};
async function heapBytes() {
  gc(); gc();
  const r = await performance.measureMemory({ execution: "eager" });
  return r.total.jsMemoryEstimate;
}
async function main() {
  print(`d8 ${version()}`);
  print(`${"case".padEnd(34)}${"bytes/obj".padStart(11)}${"maps/1000".padStart(11)}`);
  for (const [name, make] of Object.entries(factories)) {
    make(0); make(1);
    const before = await heapBytes();
    let keep = new Array(COUNT);
    for (let i = 0; i < COUNT; i++) keep[i] = make(i);
    const after = await heapBytes();
    const reps = [];
    for (let i = 0; i < 1000; i++) if (!reps.some((r) => %HaveSameMap(r, keep[i]))) reps.push(keep[i]);
    print(`${name.padEnd(34)}${String(Math.round((after - before) / COUNT - 4)).padStart(11)}${String(reps.length).padStart(11)}`);
    keep = null;
  }
}
main();

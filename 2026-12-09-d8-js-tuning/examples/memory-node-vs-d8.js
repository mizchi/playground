// node --expose-gc examples/memory-node-vs-d8.js
// d8 --expose-gc examples/memory-node-vs-d8.js
// Heap bytes per object, measured the same way in node and d8: the heap in use
// after GC, with and without COUNT live objects (includes one array slot each).
// node uses process.memoryUsage().heapUsed, d8 uses performance.measureMemory.
"use strict";
const out = globalThis.print ?? console.log;
const heapUsed = typeof process !== "undefined"
  ? () => process.memoryUsage().heapUsed
  : null;
const COUNT = 100_000;
const factories = {
  "{a, b, c}": (i) => ({ a: i, b: i + 1, c: i + 2 }),
  "Object.create(null) + a, b, c": (i) => {
    const o = Object.create(null); o.a = i; o.b = i + 1; o.c = i + 2; return o;
  },
  "[a, b, c]": (i) => [i, i + 1, i + 2],
};
async function used() {
  gc(); gc();
  if (heapUsed) return heapUsed();
  const r = await performance.measureMemory({ execution: "eager" });
  return r.total.jsMemoryEstimate;
}
(async () => {
  for (const [name, f] of Object.entries(factories)) {
    const before = await used();
    const keep = new Array(COUNT);
    for (let i = 0; i < COUNT; i++) keep[i] = f(i);
    const after = await used();
    out(`${name.padEnd(32)}${String(Math.round((after - before) / COUNT)).padStart(6)} bytes/obj  (incl. 1 array slot)`);
    keep.length = 0;
  }
})();

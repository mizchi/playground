// d8 --allow-natives-syntax --expose-gc examples/memory.js
// Heap bytes per object and the number of distinct maps, for a few ways of
// building the same record.
"use strict";

const COUNT = 100_000;
const factories = {
  "{a, b, c}": (i) => ({ a: i, b: i + 1, c: i + 2 }),
  "{a, b, c} with a double": (i) => ({ a: i + 0.5, b: i + 1, c: i + 2 }),
  "Object.create(null) + a, b, c": (i) => {
    const o = Object.create(null); o.a = i; o.b = i + 1; o.c = i + 2; return o;
  },
  "freeze(Object.create(null) + ...)": (i) => {
    const o = Object.create(null); o.a = i; o.b = i + 1; o.c = i + 2; return Object.freeze(o);
  },
  "[a, b, c]": (i) => [i, i + 1, i + 2],
};

async function heapBytes() {
  gc(); gc();
  const r = await performance.measureMemory({ execution: "eager" });
  return r.total.jsMemoryEstimate;
}

// Count distinct maps by keeping one representative per map.
function distinctMaps(objs) {
  const reps = [];
  for (const o of objs) if (!reps.some((r) => %HaveSameMap(r, o))) reps.push(o);
  return reps.length;
}

async function main() {
  print(`${"case".padEnd(36)}${"bytes/obj".padStart(10)}${"maps/1000".padStart(11)}`);
  for (const [name, make] of Object.entries(factories)) {
    make(0); make(1);
    const before = await heapBytes();
    let keep = new Array(COUNT);
    for (let i = 0; i < COUNT; i++) keep[i] = make(i);
    const after = await heapBytes();
    // 4 bytes per object are the slot in `keep` (pointer compression).
    const perObject = Math.round((after - before) / COUNT - 4);
    print(`${name.padEnd(36)}${String(perObject).padStart(10)}${String(distinctMaps(keep.slice(0, 1000))).padStart(11)}`);
    keep = null;
  }
}
main();

// d8 examples/bench.js [-- filter]      or      node examples/bench.js [filter]
// A small harness for comparing implementations in d8.
//
// - Every case gets its own copy of the measured loop (new Function with a
//   unique source text), so the cases do not share IC feedback. With the same
//   source text, new Function shares feedback through the compilation cache.
// - Each sample runs for at least MIN_MS; the median of ROUNDS is reported.
// - The result is accumulated into a sink, so the work cannot be optimized away.
"use strict";

const print = globalThis.print ?? console.log;            // d8 has print(), node has console.log()
const argv = typeof process !== "undefined" ? process.argv.slice(2)   // node
           : typeof arguments !== "undefined" ? [...arguments] : [];  // d8: arguments after --
const ROUNDS = 7, MIN_MS = 50, N = 10_000;
let fnId = 0;
function loopFor(body) {
  // body uses `data` and returns a number; the loop runs it N times.
  return new Function("data", `/* case ${fnId++} */
    let sink = 0;
    for (let iter = 0; iter < ${N}; iter++) { ${body} }
    return sink;`);
}

function measure(fn, data) {
  const samples = [];
  for (let r = 0; r < ROUNDS; r++) {
    let iters = 0, sink = 0;
    const t0 = performance.now();
    let t1 = t0;
    do { sink += fn(data); iters++; t1 = performance.now(); } while (t1 - t0 < MIN_MS);
    if (sink === 42.4242) print("");  // keep sink alive
    samples.push(((t1 - t0) * 1e6) / (iters * N));
  }
  samples.sort((a, b) => a - b);
  return samples[ROUNDS >> 1];
}

const data = Array.from({ length: 64 }, (_, i) => i);
const cases = {
  "for (index)":   "let s = 0; for (let i = 0; i < data.length; i++) s += data[i]; sink += s;",
  "for...of":      "let s = 0; for (const v of data) s += v; sink += s;",
  "reduce":        "sink += data.reduce((a, b) => a + b, 0);",
  "forEach":       "let s = 0; data.forEach((v) => { s += v; }); sink += s;",
};

const filter = argv[0] ? new RegExp(argv[0]) : null;
print(`${"case".padEnd(16)}${"ns / iteration".padStart(16)}`);
for (const [name, body] of Object.entries(cases)) {
  if (filter && !filter.test(name)) continue;
  print(`${name.padEnd(16)}${measure(loopFor(body), data).toFixed(1).padStart(16)}`);
}

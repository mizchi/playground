import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let pw; try { pw = require("playwright"); } catch { pw = require("/opt/node-tools/node_modules/playwright"); }
const { chromium } = pw;
const b = await chromium.launch();
const p = await b.newPage();
const r = await p.evaluate(() => {
  const N = 46855742, CH = 128 * 1024, R = 12;
  const mem = new WebAssembly.Memory({ initial: 1200 });
  const src = new Uint8Array(mem.buffer, 0, N);
  for (let i = 0; i < N; i += 4096) src[i] = i & 255;
  const med = (f) => { const ts = []; for (let i = 0; i < R; i++) { const t = performance.now(); f(); ts.push(performance.now() - t); } ts.sort((a, b) => a - b); return +ts[R >> 1].toFixed(2); };
  let keep;
  const reuse = new Uint8Array(N);
  return {
    "slice() (bindgen 相当)": med(() => { keep = new Uint8Array(mem.buffer, 0, N).slice(); }),
    "new Uint8Array(N) のみ": med(() => { keep = new Uint8Array(N); }),
    "new Uint8Array(N) + fill(0 以外) で全ページに触れる": med(() => { keep = new Uint8Array(N); keep.fill(1); }),
    "new + set(view)": med(() => { keep = new Uint8Array(N); keep.set(new Uint8Array(mem.buffer, 0, N)); }),
    "再利用バッファへ set(view)": med(() => { reuse.set(new Uint8Array(mem.buffer, 0, N)); }),
    "new + 128KiB ずつ set": med(() => { keep = new Uint8Array(N); for (let o = 0; o < N; o += CH) keep.set(new Uint8Array(mem.buffer, o, Math.min(CH, N - o)), o); }),
    "new + 同じ 128KiB 窓から繰り返し set (L2 に載った状態)": med(() => { keep = new Uint8Array(N); const w = new Uint8Array(mem.buffer, 0, CH); for (let o = 0; o + CH <= N; o += CH) keep.set(w, o); }),
  };
});
for (const [k, v] of Object.entries(r)) console.log(`${String(v).padStart(7)} ms  ${k}`);
await b.close();

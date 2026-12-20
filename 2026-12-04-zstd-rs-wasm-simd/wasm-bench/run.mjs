// usage: node wasm-bench/run.mjs [--rounds N] [--decompress-only|--compress-only] variant...
// ラウンドごとに新しいブラウザーコンテキストを開き、構成の読み込み順を回転させる。
import { createRequire } from "node:module";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = require("/opt/node-tools/node_modules/playwright"); }

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const args = process.argv.slice(2);
let rounds = 3, opts = {}, variants = [], out = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--rounds") rounds = Number(args[++i]);
  else if (args[i] === "--compress-only") opts.skipDecompress = true;
  else if (args[i] === "--decompress-only") opts.skipCompress = true;
  else if (args[i] === "--out") out = args[++i];
  else variants.push(args[i]);
}
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/") p = "/wasm-bench/web/index.html";
  if (p === "/bench.js") p = "/wasm-bench/web/bench.js";
  const fp = path.join(root, p);
  if (!fp.startsWith(root) || !fs.existsSync(fp)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": types[path.extname(fp)] ?? "application/octet-stream" });
  fs.createReadStream(fp).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await playwright.chromium.launch();
const MiB = 1048576;
const all = [];
for (let r = 0; r < rounds; r++) {
  const order = variants.map((_, i) => variants[(i + r) % variants.length]);
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error") console.error("[page]", m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => window.benchReady === true);
  const res = await page.evaluate(([v, o]) => window.runBench(v, o), [order, opts]);
  await ctx.close();
  const bad = res.verify.filter((x) => x.roundtrip === false || x.decodeMatches === false);
  const diff = res.verify.filter((x) => x.sameAsFirst === false);
  if (bad.length) { console.error("VERIFY FAILED", bad); process.exitCode = 1; }
  const line = [];
  for (const v of variants) {
    const x = res.result[v];
    const inTotal = 46855742;
    const ct = Object.values(x.compress).reduce((a, b) => a + b, 0);
    const size = Object.values(x.sizes).reduce((a, b) => a + b, 0);
    const c = opts.skipCompress ? null : inTotal / MiB / (ct / 1000);
    const d = opts.skipDecompress ? null : x.decodedLen / MiB / (x.decompress / 1000);
    all.push({ round: r, variant: v, compressMiBs: c, decompressMiBs: d, compressedBytes: size, memoryMiB: x.memoryBytes / MiB, perFileMs: x.compress, decompressMs: x.decompress });
    line.push(`${v}: C ${c?.toFixed(1) ?? "-"} MiB/s, D ${d?.toFixed(1) ?? "-"} MiB/s, size ${size}`);
  }
  console.log(`round ${r + 1}/${rounds} ${diff.length ? "(compressed bytes differ: " + [...new Set(diff.map((d) => d.variant))].join(",") + ")" : "(compressed bytes identical)"}\n  ` + line.join("\n  "));
  if (r === 0) console.log("  ua:", res.ua);
}
const med = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? s[(s.length - 1) >> 1] : null; };
console.log("median over rounds:");
for (const v of variants) {
  const xs = all.filter((x) => x.variant === v);
  console.log(`  ${v.padEnd(18)} C ${med(xs.map((x) => x.compressMiBs))?.toFixed(1) ?? "-"}  D ${med(xs.map((x) => x.decompressMiBs))?.toFixed(1) ?? "-"}  mem ${xs.at(-1).memoryMiB.toFixed(2)} MiB`);
}
// 同じラウンド内で先頭の構成と比べた速度比 (ラウンド間の CPU 変動を打ち消す)
console.log(`speed ratio vs ${variants[0]} (median [min, max] over ${rounds} rounds):`);
for (const v of variants.slice(1)) {
  const fmt = (key) => {
    const rs = [];
    for (let r = 0; r < rounds; r++) {
      const a = all.find((x) => x.round === r && x.variant === variants[0])[key];
      const b = all.find((x) => x.round === r && x.variant === v)[key];
      if (a != null && b != null) rs.push(b / a);
    }
    if (!rs.length) return "-";
    const s = [...rs].sort((x, y) => x - y);
    const pct = (x) => `${x >= 1 ? "+" : ""}${((x - 1) * 100).toFixed(1)}%`;
    return `${pct(med(rs))} [${pct(s[0])}, ${pct(s.at(-1))}] wins ${rs.filter((x) => x > 1).length}/${rs.length}`;
  };
  console.log(`  ${v.padEnd(18)} C ${fmt("compressMiBs")}   D ${fmt("decompressMiBs")}`);
}
if (out) fs.writeFileSync(out, JSON.stringify(all, null, 2));
await browser.close();
server.close();

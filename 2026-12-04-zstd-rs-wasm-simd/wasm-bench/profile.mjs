// usage: node wasm-bench/profile.mjs <variant> <compress|decompress> [iters]
// Chrome DevTools Protocol の Profiler で wasm 関数ごとの self time を集計する。
import { createRequire } from "node:module";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = require("/opt/node-tools/node_modules/playwright"); }
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const [variant, mode, itersArg] = process.argv.slice(2);
const iters = Number(itersArg ?? 10);
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/") { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>p</title>"); return; }
  const fp = path.join(root, p);
  if (!fp.startsWith(root) || !fs.existsSync(fp)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": fp.endsWith(".js") ? "text/javascript" : fp.endsWith(".wasm") ? "application/wasm" : "application/octet-stream" });
  fs.createReadStream(fp).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await playwright.chromium.launch();
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/`);
await page.evaluate(async ([v, mode]) => {
  const m = await import(`/pkg/${v}/zstd_rs_wasm.js`);
  await m.default({ module_or_path: `/pkg/${v}/zstd_rs_wasm_bg.wasm` });
  const files = mode === "decompress" ? ["all.zst"] : ["dickens", "xml", "ooffice", "nci", "mozilla", "samba"];
  window.inputs = [];
  for (const f of files) window.inputs.push(new Uint8Array(await (await fetch(`/corpus/${f}`)).arrayBuffer()));
  window.m = m;
  for (const x of window.inputs) m[mode](x); // ウォームアップ (Tier-up)
  for (const x of window.inputs) m[mode](x);
}, [variant, mode]);
const cdp = await page.context().newCDPSession(page);
await cdp.send("Profiler.enable");
await cdp.send("Profiler.setSamplingInterval", { interval: 50 });
await cdp.send("Profiler.start");
await page.evaluate(([mode, n]) => { for (let i = 0; i < n; i++) for (const x of window.inputs) window.m[mode](x); }, [mode, iters]);
const { profile } = await cdp.send("Profiler.stop");
const self = new Map();
const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const dt = new Map();
for (let i = 0; i < profile.samples.length; i++) dt.set(profile.samples[i], (dt.get(profile.samples[i]) ?? 0) + (profile.timeDeltas[i] ?? 0));
let total = 0;
for (const [id, t] of dt) { const n = byId.get(id); const name = n.callFrame.functionName || `(${n.callFrame.url.split("/").pop()})`; self.set(name, (self.get(name) ?? 0) + t); total += t; }
const rows = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25);
for (const [name, t] of rows) console.log(`${(100 * t / total).toFixed(1).padStart(5)}%  ${(t / 1000).toFixed(0).padStart(7)} ms  ${name.slice(0, 120)}`);
await browser.close(); server.close();

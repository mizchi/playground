// usage: node wasm-bench/glue.mjs <pkg> [rounds] [method...]
import { createRequire } from "node:module";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = require("/opt/node-tools/node_modules/playwright"); }
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const [pkg, roundsArg, ...rest] = process.argv.slice(2);
const rounds = Number(roundsArg ?? 5);
const names = rest.length ? rest : ["current", "presized", "view", "len-only"];
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/") { res.writeHead(200, { "content-type": "text/html" }); res.end('<!doctype html><script type="module" src="/wasm-bench/web/glue.js"></script>'); return; }
  const fp = path.join(root, p);
  if (!fp.startsWith(root) || !fs.existsSync(fp)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": types[path.extname(fp)] ?? "application/octet-stream" });
  fs.createReadStream(fp).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await playwright.chromium.launch();
const open = async () => { const ctx = await browser.newContext(); const page = await ctx.newPage(); await page.goto(url); await page.waitForFunction(() => window.glueReady); return { ctx, page }; };
const MiB = 1048576;
const rows = [];
for (let r = 0; r < rounds; r++) {
  const order = names.map((_, i) => names[(i + r) % names.length]);
  const { ctx, page } = await open();
  const res = await page.evaluate(([p, n]) => window.speed(p, n), [pkg, order]);
  await ctx.close();
  rows.push(res);
  console.log(`round ${r + 1}: ` + names.map((n) => `${n} ${(res.len / MiB / (res.ms[n] / 1000)).toFixed(1)} MiB/s${res.ok[n] ? "" : " (MISMATCH)"}`).join(", "));
}
const med = (xs) => [...xs].sort((a, b) => a - b)[(xs.length - 1) >> 1];
console.log("median:");
for (const n of names) {
  const speeds = rows.map((r) => r.len / MiB / (r.ms[n] / 1000));
  const ratio = rows.map((r) => r.ms[names[0]] / r.ms[n]);
  console.log(`  ${n.padEnd(10)} ${med(speeds).toFixed(1).padStart(7)} MiB/s  vs ${names[0]}: ${((med(ratio) - 1) * 100).toFixed(1)}% (wins ${ratio.filter((x) => x > 1).length}/${rounds})`);
}
console.log("linear memory (MiB): fresh instance before -> after 1st decode -> after 12 decodes");
for (const n of names) {
  const { ctx, page } = await open();
  const m = await page.evaluate(([p, n]) => window.memory(p, n), [pkg, n]);
  await ctx.close();
  console.log(`  ${n.padEnd(10)} ${(m.before / MiB).toFixed(2)} -> ${(m.first / MiB).toFixed(2)} -> ${(m.after12 / MiB).toFixed(2)}`);
}
await browser.close(); server.close();

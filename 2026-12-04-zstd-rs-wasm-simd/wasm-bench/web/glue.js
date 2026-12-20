// wasm-bindgen 境界の比較。各方式を反復ごとに交互に実行する (upstream と同じ 2 回 + 10 回、6 番目)。
const FILES = ["dickens", "xml", "ooffice", "nci", "mozilla", "samba"];

async function load(pkg) {
  const m = await import(`/pkg/${pkg}/zstd_rs_wasm.js`);
  const exports = await m.default({ module_or_path: `/pkg/${pkg}/zstd_rs_wasm_bg.wasm` });
  return { m, exports };
}

// zero-copy view: memory.buffer をサイズ可変にし (memory.grow で detach しない)、
// 出力 Vec を wasm 側に残したまま view を返す。view が GC されたら解放する
function makeView({ m, exports }) {
  const buffer = exports.memory.toResizableBuffer();
  const registry = new FinalizationRegistry((handle) => m.output_free(handle));
  return (input) => {
    const handle = m.decompress_keep(input);
    const view = new Uint8Array(buffer, m.output_ptr(handle), m.output_len(handle));
    registry.register(view, handle);
    return view;
  };
}

window.methods = (lib, names) => {
  const all = {
    current: (x) => lib.m.decompress(x),
    presized: (x) => lib.m.decompress_presized(x),
    "len-only": (x) => lib.m.decompress_len(x),
  };
  if (names.includes("view")) all.view = makeView(lib);
  // 呼び出し側の出力バッファを再利用する (追加 API の想定)。ページフォルトが起きない
  let reused = null;
  all.into = (x) => {
    const h = lib.m.decompress_keep(x);
    const len = lib.m.output_len(h);
    if (!reused || reused.length !== len) reused = new Uint8Array(len);
    reused.set(new Uint8Array(lib.exports.memory.buffer, lib.m.output_ptr(h), len));
    lib.m.output_free(h);
    return reused;
  };
  return Object.fromEntries(names.map((n) => [n, all[n]]));
};

window.speed = async (pkg, names) => {
  const lib = await load(pkg);
  const frame = new Uint8Array(await (await fetch("/corpus/all.zst")).arrayBuffer());
  const parts = [];
  for (const f of FILES) parts.push(new Uint8Array(await (await fetch(`/corpus/${f}`)).arrayBuffer()));
  const expected = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0; for (const p of parts) { expected.set(p, o); o += p.length; }
  const ms = window.methods(lib, names);
  const times = Object.fromEntries(names.map((n) => [n, []]));
  const ok = {};
  for (let it = 0; it < 12; it++) {
    for (const n of names) {
      const t0 = performance.now();
      const out = ms[n](frame);
      const t1 = performance.now();
      if (it >= 2) times[n].push(t1 - t0);
      if (it === 0) {
        if (typeof out === "number") ok[n] = out === expected.length;
        else { let same = out.length === expected.length; for (let i = 0; same && i < out.length; i++) if (out[i] !== expected[i]) same = false; ok[n] = same; }
      }
    }
  }
  const rep = (ts) => [...ts].sort((a, b) => a - b)[5];
  return { ms: Object.fromEntries(names.map((n) => [n, rep(times[n])])), ok, mem: lib.exports.memory.buffer.byteLength, len: expected.length };
};

// 新しいインスタンスで 1 回だけ復号したときと、12 回連続で復号したときの線形メモリ
window.memory = async (pkg, name) => {
  const lib = await load(pkg);
  const frame = new Uint8Array(await (await fetch("/corpus/all.zst")).arrayBuffer());
  const f = window.methods(lib, [name])[name];
  const before = lib.exports.memory.buffer.byteLength;
  let keep = f(frame);
  const first = lib.exports.memory.buffer.byteLength;
  for (let i = 0; i < 11; i++) keep = f(frame);
  return { before, first, after12: lib.exports.memory.buffer.byteLength };
};
window.glueReady = true;

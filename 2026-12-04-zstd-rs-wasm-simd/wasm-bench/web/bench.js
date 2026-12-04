// upstream の wasm-bench と同じ集計:
//   各ファイル 2 回ウォームアップ → 10 回計測 → 短い順 6 番目を代表値
//   圧縮速度 = 入力合計 / 代表時間の合計、復号速度 = 集約フレームの展開サイズ / 代表時間
// 構成間の比較のため、各反復で全構成を交互に実行する。
const FILES = ["dickens", "xml", "ooffice", "nci", "mozilla", "samba"];
const WARMUP = 2, ITERS = 10, PICK = 5;

async function fetchBytes(path) {
  const r = await fetch(path);
  if (!r.ok) throw new Error(`fetch ${path}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

function equal(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function representative(times) {
  const s = [...times].sort((x, y) => x - y);
  return s[PICK];
}

window.runBench = async function (variants, opts = {}) {
  const mods = [];
  for (const name of variants) {
    const m = await import(`/pkg/${name}/zstd_rs_wasm.js`);
    const exports = await m.default({ module_or_path: `/pkg/${name}/zstd_rs_wasm_bg.wasm` });
    mods.push({ name, m, exports });
  }
  const files = opts.files ?? FILES;
  const corpus = {};
  for (const f of files) corpus[f] = await fetchBytes(`/corpus/${f}`);
  const result = Object.fromEntries(variants.map((v) => [v, { compress: {}, sizes: {}, decompress: null }]));
  const verify = [];

  if (!opts.skipCompress) for (const f of files) {
    const input = corpus[f];
    const times = mods.map(() => []);
    const outs = [];
    for (let it = 0; it < WARMUP + ITERS; it++) {
      for (let k = 0; k < mods.length; k++) {
        const t0 = performance.now();
        const out = mods[k].m.compress(input);
        const t1 = performance.now();
        if (it >= WARMUP) times[k].push(t1 - t0);
        if (it === 0) outs[k] = out;
      }
    }
    for (let k = 0; k < mods.length; k++) {
      result[mods[k].name].compress[f] = representative(times[k]);
      result[mods[k].name].sizes[f] = outs[k].length;
      // 圧縮出力が基準 (先頭の構成) と全バイト一致するか、および自己往復できるか
      const same = equal(outs[k], outs[0]);
      const rt = equal(mods[k].m.decompress(outs[k]), input);
      verify.push({ variant: mods[k].name, file: f, sameAsFirst: same, roundtrip: rt });
    }
  }

  if (!opts.skipDecompress) {
    const frame = await fetchBytes("/corpus/all.zst");
    const expectedLen = files.length === FILES.length ? FILES.reduce((a, f) => a + corpus[f].length, 0) : null;
    const times = mods.map(() => []);
    for (let it = 0; it < WARMUP + ITERS; it++) {
      for (let k = 0; k < mods.length; k++) {
        const t0 = performance.now();
        const out = mods[k].m.decompress(frame);
        const t1 = performance.now();
        if (it >= WARMUP) times[k].push(t1 - t0);
        if (it === 0 && expectedLen !== null) {
          // 連結した元データと全バイト照合
          let ok = out.length === expectedLen, off = 0;
          for (const f of FILES) { if (!ok) break; const c = corpus[f]; for (let i = 0; i < c.length; i++) if (out[off + i] !== c[i]) { ok = false; break; } off += c.length; }
          verify.push({ variant: mods[k].name, file: "all.zst", decodeMatches: ok });
        }
        result[mods[k].name].decodedLen = out.length;
      }
    }
    for (let k = 0; k < mods.length; k++) result[mods[k].name].decompress = representative(times[k]);
  }

  for (const md of mods) result[md.name].memoryBytes = md.exports.memory.buffer.byteLength;
  return { result, verify, ua: navigator.userAgent };
};
window.benchReady = true;

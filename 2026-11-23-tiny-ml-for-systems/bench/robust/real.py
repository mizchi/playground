"""実トレースで同じ比較をする。

  ../python/.venv/bin/python robust/real.py            (bench ディレクトリから。全部で 30〜40 分)
  ../python/.venv/bin/python robust/real.py --report   (計測せず、real.json から表だけ作る)

トレースは CMU PDL が公開している oracleGeneral 形式 (zstd 圧縮、1 リクエスト 24 バイト):
  uint32 timestamp, uint64 obj_id, uint32 obj_size, int64 next_access_vtime
https://ftp.pdl.cmu.edu/pub/datasets/twemcacheWorkload/cacheDatasets/ (README に形式と引用先)

各トレースの先頭 N リクエストだけを、curl で取りながら展開して読む (ファイル全体は落とさない)。
特徴量は合成トレースと同じ 11 次元の並びにする。ただし実トレースには「種別」「クライアント」が無いので、
その 7 列は 0 にして、サイズ・これまでの参照回数・見たことがあるか・前回からの間隔の 4 つだけが効く。
時間の単位は、合成トレースと同じくリクエストの番号。
"""

import json
import os
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
import zstandard

BENCH = Path(__file__).resolve().parent.parent
BASE = "https://ftp.pdl.cmu.edu/pub/datasets/twemcacheWorkload/cacheDatasets"
TRACES = {
    "meta_reag": f"{BASE}/metaCDN/meta_reag.oracleGeneral.zst",
    "wiki_2019t": f"{BASE}/wiki/wiki_2019t.oracleGeneral.zst",
    "twitter_c52": f"{BASE}/twitter/cluster52.oracleGeneral.zst",
}
N = 2_000_000
CAPS = [0.005, 0.02]
TARGETS = ["bhr", "mix0.2", "mix0.4", "ohr"]
PY = str(BENCH / "python/.venv/bin/python")
OUT = BENCH / "robust" / "real.json"
REC = np.dtype([("ts", "<u4"), ("id", "<u8"), ("size", "<u4"), ("next", "<i8")])


def fetch(url, n):
    """curl で取りながら zstd を展開し、先頭 n リクエストだけ読む"""
    p = subprocess.Popen(["curl", "-sS", "--fail", url], stdout=subprocess.PIPE)
    reader = zstandard.ZstdDecompressor().stream_reader(p.stdout)
    buf = bytearray()
    while len(buf) < n * REC.itemsize:
        chunk = reader.read(1 << 22)
        if not chunk:
            break
        buf += chunk
    p.kill()
    p.wait()
    k = min(n, len(buf) // REC.itemsize)
    return np.frombuffer(bytes(buf[: k * REC.itemsize]), dtype=REC)


def convert(name, url):
    recs = fetch(url, N)
    # meta のトレースには、サイズが uint32 の最大値 (4294967295) の記録がある。実際のサイズではないので除く
    bad = recs["size"] == np.iinfo(np.uint32).max
    recs = recs[~bad]
    n = len(recs)
    _, ids = np.unique(recs["id"], return_inverse=True)
    ids = ids.astype(np.uint32)
    size = np.maximum(recs["size"], 1).astype(np.uint32)  # 一部のトレースにはサイズ 0 の記録がある
    t = np.arange(n)
    # 同じ id の 1 つ前と 1 つ後のリクエストの番号 (id ごとに並べ替えて隣を見る)
    order = np.lexsort((t, ids))
    same = ids[order][1:] == ids[order][:-1]
    prev = np.full(n, -1)
    nxt = np.full(n, -1)
    prev[order[1:][same]] = order[:-1][same]
    nxt[order[:-1][same]] = order[1:][same]
    # これまでの参照回数 (この id が何回目か)
    first = np.r_[True, ~same]
    grp_start = np.maximum.accumulate(np.where(first, np.arange(n), 0))
    count = np.empty(n, np.int64)
    count[order] = np.arange(n) - grp_start
    seen = prev >= 0
    X = np.zeros((n, 11), np.float32)
    X[:, 7] = np.log2(size) / 24
    X[:, 8] = np.log1p(count) / 6
    X[:, 9] = seen
    X[:, 10] = np.where(seen, np.log1p(t - np.maximum(prev, 0)) / 14, 0)
    last_size = np.zeros(ids.max() + 1, np.float64)
    last_size[ids] = size  # id ごとの最後のサイズ
    unique_bytes = last_size.sum()
    mean_size = size.mean()
    dirs = []
    for cap in CAPS:
        d = BENCH / "data" / "real" / f"{name}-c{cap}"
        (d / "scores").mkdir(parents=True, exist_ok=True)
        capacity = int(unique_bytes * cap)
        H = int(round(capacity / mean_size))
        y = ((nxt >= 0) & (nxt - t <= H)).astype(np.float32)
        X.tofile(d / "cache_X.f32")
        y.tofile(d / "cache_y.f32")
        ids.tofile(d / "cache_id.u32")
        size.tofile(d / "cache_size.u32")
        (d / "cache.json").write_text(json.dumps({"n": n, "d": 11, "train": n * 3 // 10, "H": H, "capacity": capacity}, separators=(",", ":")))
        dirs.append((cap, d))
    stats = {"dropped_bad_size": int(bad.sum()), "requests": n, "objects": int(ids.max() + 1), "mean_size": float(mean_size),
             "one_hit_ratio": float(np.mean((~seen) & (nxt < 0))), "unique_bytes": float(unique_bytes)}
    print(f"{name}: {stats}", flush=True)
    return dirs, stats


def sh(cmd, cwd, **env):
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, env={**os.environ, "RUSTC_BOOTSTRAP": "1", **env})
    if r.returncode != 0:
        sys.exit(f"failed: {' '.join(cmd)}\n{r.stderr[-2000:]}")
    return r.stdout


def pipeline(d):
    sh(["cargo", "run", "--release", "-q", "--", "scores"], BENCH / "rust", BENCH_DATA=str(d), SKIP_PERPETUAL="1")
    for tgt in TARGETS:
        sh([PY, "jax/ttl.py", tgt], BENCH, BENCH_DATA=str(d))
    out = sh(["cargo", "run", "--release", "-q", "--", "sim"], BENCH / "rust", BENCH_DATA=str(d), MOKA_RUNS="3")
    rows = {}
    for line in out.splitlines():
        m = re.match(r"^(.*?)\s+([\d.]+)%\s+([\d.]+)%$", line)
        if m:
            rows[m.group(1).strip()] = [float(m.group(2)), float(m.group(3))]
    m = re.search(r"moka over \d+ runs: OHR ([\d.]+)-([\d.]+)%, BHR ([\d.]+)-([\d.]+)%", out)
    span = [float(x) for x in m.groups()] if m else None
    g = sh(["cargo", "run", "--release", "-q", "--", "gates"], BENCH / "rust", BENCH_DATA=str(d))
    gates = {}
    for line in g.splitlines():
        m = re.match(r"^(.*?)\s+([\d.]+)/([\d.]+)\s+([\d.]+)/([\d.]+)\s+([\d.]+)/([\d.]+)$", line)
        if m:
            v = [float(x) for x in m.groups()[1:]]
            gates[m.group(1).strip()] = {"lru": v[0:2], "ttl_mix0.4": v[2:4], "ttl_ohr": v[4:6]}
    return rows, span, gates


def report(results):
    pick = [
        ("LRU", lambda r: r["rows"].get("LRU (admit all)")),
        ("moka", lambda r: r["rows"].get("moka 0.12 (TinyLFU)")),
        ("quick_cache", lambda r: r["rows"].get("quick_cache 0.7 (S3-FIFO)")),
        ("MLP admission", lambda r: r["rows"].get("LRU + rust-own-mlp16 p>0.5")),
        ("TTL α=0.4+門番（1 つずつ）", lambda r: r["rows"].get("TTL cache + freq gate, jax-mix0.4")),
        ("TTL α=0.4+門番（moka 相当）", lambda r: r["gates"].get("合計 + 半分に + スケッチ (moka 相当)", {}).get("ttl_mix0.4")),
        ("TTL OHR+門番（moka 相当）", lambda r: r["gates"].get("合計 + 半分に + スケッチ (moka 相当)", {}).get("ttl_ohr")),
        ("TTL BHR", lambda r: r["rows"].get("TTL cache, learned jax-bhr")),
        ("上限 (admission)", lambda r: r["rows"].get("LRU + oracle (future)")),
    ]
    lines = ["| トレース | 容量 | " + " | ".join(n for n, _ in pick) + " |", "|---|---|" + "---|" * len(pick)]
    for r in results:
        cells = [f"{v[0]:.1f} / {v[1]:.1f}" if v else "—" for v in (f(r) for _, f in pick)]
        lines.append(f"| {r['trace']} | {r['cap'] * 100:g}% | " + " | ".join(cells) + " |")
    lines += ["", "各セルは OHR / BHR（%）。moka は 3 回の平均。", ""]
    lines += ["| トレース | リクエスト | オブジェクト | 平均サイズ | 一度きりの割合 |", "|---|---|---|---|---|"]
    seen = set()
    for r in results:
        if r["trace"] in seen:
            continue
        seen.add(r["trace"])
        s = r["stats"]
        lines.append(f"| {r['trace']} | {s['requests']:,} | {s['objects']:,} | {s['mean_size']:,.0f} B | {s['one_hit_ratio'] * 100:.1f}% |")
    return "\n".join(lines)


if __name__ == "__main__":
    results = json.loads(OUT.read_text()) if OUT.exists() else []
    if "--report" not in sys.argv:
        done = {(r["trace"], r["cap"]) for r in results}
        for name, url in TRACES.items():
            if all((name, c) in done for c in CAPS):
                continue
            dirs, stats = convert(name, url)
            for cap, d in dirs:
                if (name, cap) in done:
                    continue
                print(f"{name} cap {cap * 100:g}% ...", flush=True)
                rows, span, gates = pipeline(d)
                results.append({"trace": name, "cap": cap, "stats": stats, "rows": rows, "moka_span": span, "gates": gates})
                OUT.write_text(json.dumps(results, indent=1, ensure_ascii=False))
    text = report(results)
    (BENCH / "robust" / "REAL.md").write_text(text + "\n")
    print(text)

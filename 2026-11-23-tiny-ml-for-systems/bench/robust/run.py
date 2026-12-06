"""頑健性の確認: 容量とトレースを変えて、各手段のヒット率を測る。

  python3 robust/run.py            (bench ディレクトリから。全条件で 20 分ほど)
  python3 robust/run.py --report   (計測せず、results.json から表だけ作る)

条件ごとに次を流す (データは data/robust/<条件>/ に置く):
  1. トレースと特徴量の書き出し   node ../ts/src/cache-admission.ts   (SEED・DUMP_CAP・DUMP_DIR)
  2. MLP の admission の学習      rust: cargo run -- scores           (SKIP_PERPETUAL)
  3. TTL の学習 (JAX)            jax/ttl.py bhr / mix0.2 / mix0.4 / ohr
  4. シミュレーション             rust: cargo run -- sim              (MOKA_RUNS=3)
結果は robust/results.json に条件ごとに追記し、済んだ条件は飛ばす (途中から再開できる)。
"""

import json
import os
import re
import subprocess
import sys
from pathlib import Path

BENCH = Path(__file__).resolve().parent.parent
ROOT = BENCH.parent
OUT = BENCH / "robust" / "results.json"
SEEDS = [2026, 1, 2]
CAPS = [0.0025, 0.005, 0.01, 0.02, 0.05]
TARGETS = ["bhr", "mix0.2", "mix0.4", "ohr"]
PY = str(BENCH / "python/.venv/bin/python")


def sh(cmd, cwd, **env):
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, env={**os.environ, "RUSTC_BOOTSTRAP": "1", **env})
    if r.returncode != 0:
        sys.exit(f"failed: {' '.join(cmd)}\n{r.stderr[-2000:]}")
    return r.stdout


def run_condition(seed, cap):
    d = BENCH / "data" / "robust" / f"s{seed}-c{cap}"
    (d / "scores").mkdir(parents=True, exist_ok=True)
    sh(["node", "ts/src/cache-admission.ts"], ROOT, SEED=str(seed), DUMP_DIR=str(d), DUMP_CAP=str(cap))
    sh(["cargo", "run", "--release", "-q", "--", "scores"], BENCH / "rust", BENCH_DATA=str(d), SKIP_PERPETUAL="1")
    for t in TARGETS:
        sh([PY, "jax/ttl.py", t], BENCH, BENCH_DATA=str(d))
    out = sh(["cargo", "run", "--release", "-q", "--", "sim"], BENCH / "rust", BENCH_DATA=str(d), MOKA_RUNS="3")
    rows = {}
    for line in out.splitlines():
        m = re.match(r"^(.*?)\s+([\d.]+)%\s+([\d.]+)%$", line)
        if m:
            rows[m.group(1).strip()] = [float(m.group(2)), float(m.group(3))]
    m = re.search(r"moka over \d+ runs: OHR ([\d.]+)-([\d.]+)%, BHR ([\d.]+)-([\d.]+)%", out)
    moka_span = [float(x) for x in m.groups()] if m else None
    return {"seed": seed, "cap": cap, "rows": rows, "moka_span": moka_span}


def load():
    return json.loads(OUT.read_text()) if OUT.exists() else []


def report(results):
    pick = [
        ("LRU", "LRU (admit all)"),
        ("moka", "moka 0.12 (TinyLFU)"),
        ("quick_cache", "quick_cache 0.7 (S3-FIFO)"),
        ("MLP admission", "LRU + rust-own-mlp16 p>0.5"),
        ("TTL α=0.2+門番", "TTL cache + freq gate, jax-mix0.2"),
        ("TTL α=0.4+門番", "TTL cache + freq gate, jax-mix0.4"),
        ("TTL OHR+門番", "TTL cache + freq gate, jax-ohr"),
        ("TTL BHR", "TTL cache, learned jax-bhr"),
        ("上限 (admission)", "LRU + oracle (future)"),
    ]
    lines = ["| 種 | 容量 | " + " | ".join(n for n, _ in pick) + " |", "|---|---|" + "---|" * len(pick)]
    for r in sorted(results, key=lambda r: (r["seed"], r["cap"])):
        cells = []
        for _, key in pick:
            v = r["rows"].get(key)
            cells.append(f"{v[0]:.1f} / {v[1]:.1f}" if v else "—")
        lines.append(f"| {r['seed']} | {r['cap'] * 100:g}% | " + " | ".join(cells) + " |")
    lines += ["", "各セルは OHR / BHR（%）。moka は 3 回の平均。", ""]

    # moka に両方で勝ったか (moka の 3 回の最大値と比べる、厳しめの判定)
    lines += ["| 種 | 容量 | moka の幅（OHR / BHR） | " + " | ".join(f"{t} が両方で勝つ" for t in ["α=0.2+門番", "α=0.4+門番"]) + " |",
              "|---|---|---|---|---|"]
    wins = {"jax-mix0.2": 0, "jax-mix0.4": 0}
    for r in sorted(results, key=lambda r: (r["seed"], r["cap"])):
        s = r["moka_span"]
        cells = []
        for t in wins:
            v = r["rows"].get(f"TTL cache + freq gate, {t}")
            ok = v and s and v[0] > s[1] and v[1] > s[3]
            wins[t] += bool(ok)
            cells.append("○" if ok else "×")
        lines.append(f"| {r['seed']} | {r['cap'] * 100:g}% | {s[0]:.1f}〜{s[1]:.1f} / {s[2]:.1f}〜{s[3]:.1f} | " + " | ".join(cells) + " |")
    n = len(results)
    lines += ["", f"両方で勝った条件の数（moka の 3 回の最大値より上）: α=0.2+門番 {wins['jax-mix0.2']}/{n}、α=0.4+門番 {wins['jax-mix0.4']}/{n}"]
    return "\n".join(lines)


if __name__ == "__main__":
    results = load()
    if "--report" not in sys.argv:
        done = {(r["seed"], r["cap"]) for r in results}
        for seed in SEEDS:
            for cap in CAPS:
                if (seed, cap) in done:
                    continue
                print(f"seed {seed} cap {cap * 100:g}% ...", flush=True)
                results.append(run_condition(seed, cap))
                OUT.write_text(json.dumps(results, indent=1, ensure_ascii=False))
    text = report(results)
    (BENCH / "robust" / "RESULT.md").write_text(text + "\n")
    print(text)

"""門番の分解を全条件で回し、moka と比べる。

  python3 robust/gates.py   (bench ディレクトリから。robust/run.py の後に。10 分ほど)

各条件のデータ (data/robust/<条件>/) で `cargo run -- gates` を回し、
学習 TTL (α=0.4) + 各門番の OHR / BHR を、results.json にある moka の 3 回の幅と比べる。
結果は robust/gates.json と robust/GATES.md に書く。
"""

import json
import os
import re
import subprocess
from pathlib import Path

BENCH = Path(__file__).resolve().parent.parent
results = json.loads((BENCH / "robust/results.json").read_text())
out = []
for r in sorted(results, key=lambda r: (r["seed"], r["cap"])):
    d = BENCH / "data" / "robust" / f"s{r['seed']}-c{r['cap']}"
    p = subprocess.run(["cargo", "run", "--release", "-q", "--", "gates"], cwd=BENCH / "rust", capture_output=True, text=True,
                       env={**os.environ, "RUSTC_BOOTSTRAP": "1", "BENCH_DATA": str(d)}, check=True)
    rows = {}
    for line in p.stdout.splitlines():
        m = re.match(r"^(.*?)\s+([\d.]+)/([\d.]+)\s+([\d.]+)/([\d.]+)\s+([\d.]+)/([\d.]+)$", line)
        if m:
            v = [float(x) for x in m.groups()[1:]]
            rows[m.group(1).strip()] = {"lru": v[0:2], "ttl_mix0.4": v[2:4], "ttl_ohr": v[4:6]}
    out.append({"seed": r["seed"], "cap": r["cap"], "moka_span": r["moka_span"], "rows": rows})
    print(f"seed {r['seed']} cap {r['cap'] * 100:g}% done", flush=True)
(BENCH / "robust/gates.json").write_text(json.dumps(out, indent=1, ensure_ascii=False))

names = list(out[0]["rows"].keys())
lines = ["学習 TTL（α=0.4）に各門番を付けたとき、moka（3 回の最大値）に OHR・BHR の両方で勝った条件の数（15 条件中）。", "",
         "| 門番 | 両方で勝った条件 | OHR の平均（moka との差） | BHR の平均（moka との差） |", "|---|---|---|---|"]
for n in names:
    wins, dohr, dbhr = 0, [], []
    for r in out:
        v, s = r["rows"][n]["ttl_mix0.4"], r["moka_span"]
        wins += v[0] > s[1] and v[1] > s[3]
        dohr.append(v[0] - (s[0] + s[1]) / 2)
        dbhr.append(v[1] - (s[2] + s[3]) / 2)
    lines.append(f"| {n} | {wins}/{len(out)} | {sum(dohr) / len(dohr):+.2f} | {sum(dbhr) / len(dbhr):+.2f} |")
lines += ["", "LRU に各門番を付けたときの、moka との差（15 条件の平均）。", "", "| 門番 | OHR の差 | BHR の差 |", "|---|---|---|"]
for n in names:
    dohr = [r["rows"][n]["lru"][0] - (r["moka_span"][0] + r["moka_span"][1]) / 2 for r in out]
    dbhr = [r["rows"][n]["lru"][1] - (r["moka_span"][2] + r["moka_span"][3]) / 2 for r in out]
    lines.append(f"| {n} | {sum(dohr) / len(dohr):+.2f} | {sum(dbhr) / len(dbhr):+.2f} |")
text = "\n".join(lines)
(BENCH / "robust/GATES.md").write_text(text + "\n")
print(text)

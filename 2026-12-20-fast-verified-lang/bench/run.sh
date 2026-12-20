#!/usr/bin/env bash
# 5 つの実装をビルドして走らせ、Markdown の表を results.md に書く。
# 使い方: ./run.sh [scale]   (scale は問題の大きさの倍率。既定 1)
# Verus は VERUS (verus の実行ファイル) が指すものを使う。見つからなければ Verus は飛ばす。
# MoonBit は MOON (moon の実行ファイル) が指すもの、なければ PATH の moon を使う。見つからなければ飛ばす。
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.elan/bin:$PATH"
scale="${1:-1}"

(cd lean-native && lake build -q)
(cd rust && cargo build -q --release)
VERUS="${VERUS:-$(command -v verus || true)}"
if [ -n "$VERUS" ]; then
  ./verus/build.sh "$VERUS"
fi
MOON="${MOON:-$(command -v moon || true)}"
if [ -n "$MOON" ]; then
  (cd moonbit && "$MOON" build -q --target native --release > /dev/null)
fi

raw=$(mktemp)
{
  ./lean-native/.lake/build/bin/bench "$scale"
  ./rust/target/release/inlean "$scale"
  ./rust/target/release/hand "$scale"
  if [ -n "$VERUS" ]; then ./verus/target/bench "$scale"; fi
  if [ -n "$MOON" ]; then ./moonbit/_build/native/release/build/main/main.exe "$scale"; fi
} | tee "$raw"

python3 - "$raw" "$scale" > results.md <<'PY'
import sys, platform, subprocess
rows = [l.rstrip("\n").split("\t") for l in open(sys.argv[1]) if l.strip()]
ms, val, names = {}, {}, []
for impl, name, t, r in rows:
    ms[impl, name] = int(t); val.setdefault(name, set()).add(r)
    if name not in names: names.append(name)
impls = ["lean-native", "inlean", "verus", "moonbit", "rust-hand"]
cpu = next((l.split(":", 1)[1].strip() for l in open("/proc/cpuinfo") if l.startswith("model name")), platform.processor())
print(f"scale = {sys.argv[2]}、10 回のうち最速 (ミリ秒)。括弧内は rust-hand (変種は元の題材の rust-hand) との比。CPU: {cpu}\n")
print("| 題材 | " + " | ".join(impls) + " | 結果が一致 |")
print("|---|" + "---:|" * len(impls) + "---|")
for n in names:
    # 変種 (sieve-bytes など) は、元の題材の rust-hand と比べる。
    base = ms.get(("rust-hand", n.split("-")[0]))
    cells = []
    for i in impls:
        t = ms.get((i, n))
        cells.append("—" if t is None else f"{t}" + (f" ({t / base:.1f}x)" if base else ""))
    print(f"| {n} | " + " | ".join(cells) + f" | {'yes' if len(val[n]) == 1 else 'NO'} |")
PY
rm -f "$raw"
cat results.md

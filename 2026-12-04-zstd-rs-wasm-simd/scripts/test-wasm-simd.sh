#!/usr/bin/env bash
# simd パッチの lib ユニットテストを wasm32-wasip1 (simd128 あり / なし) で実行し、
# SIMD 側の分岐を検証する。dev-dependencies (公式 zstd の C 実装) は wasm 向けに
# ビルドできないため、外したコピー work/wasi-test で実行する。
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf work/wasi-test && mkdir -p work/wasi-test
cp -r work/simd/src work/simd/Cargo.toml work/wasi-test/
python3 - work/wasi-test/Cargo.toml <<'PY'
import re, sys
p = sys.argv[1]; s = open(p).read()
s = re.sub(r"\[dev-dependencies\].*?(?=\n\[workspace\])", "", s, flags=re.S)
s = re.sub(r"\[workspace\][^\[]*", "[workspace]\n", s)
open(p, "w").write(s)
PY
export CARGO_TARGET_WASM32_WASIP1_RUNNER="node --no-warnings $PWD/scripts/wasi-runner.mjs"
for flags in "-C target-feature=+simd128" ""; do
  echo "== RUSTFLAGS='$flags'"
  (cd work/wasi-test && RUSTFLAGS="$flags" cargo test -q --release --lib --target wasm32-wasip1 --target-dir "../target-wasi${flags:+-simd}")
done

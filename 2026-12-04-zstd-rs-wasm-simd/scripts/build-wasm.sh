#!/usr/bin/env bash
# usage: build-wasm.sh <variant: base|simd> <simd128: on|off> <out-name>
# pkg/<out-name>/ に wasm-bindgen --target web の出力を置き、wasm-opt -O3 をかける。
set -euo pipefail
cd "$(dirname "$0")/.."
variant=$1; simd=$2; name=$3
WASM_OPT=${WASM_OPT:-$PWD/work/tools/binaryen-version_133/bin/wasm-opt}
bash scripts/select.sh "$variant"
flags=""
[ "$simd" = on ] && flags="-C target-feature=+simd128"
flags="$flags ${EXTRA_RUSTFLAGS:-}"
tdir=wasm-bench/wasm/target/$name
RUSTFLAGS="$flags" cargo build -q --release --target wasm32-unknown-unknown \
  --manifest-path wasm-bench/wasm/Cargo.toml --target-dir "$tdir" ${CARGO_FEATURES:+--features "$CARGO_FEATURES"}
rm -rf pkg/$name
wasm-bindgen --target web --out-dir pkg/$name "$tdir/wasm32-unknown-unknown/release/zstd_rs_wasm.wasm"
"$WASM_OPT" -O3 ${WASM_OPT_EXTRA:-} pkg/$name/zstd_rs_wasm_bg.wasm -o pkg/$name/zstd_rs_wasm_bg.wasm
echo "$name: $(stat -c %s pkg/$name/zstd_rs_wasm_bg.wasm) bytes"

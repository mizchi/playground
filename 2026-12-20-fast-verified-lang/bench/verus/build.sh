#!/usr/bin/env bash
# bench.rs を Verus で検証し、通ったら rustc で最適化コンパイルして target/bench を作る。
# 使い方: ./build.sh <verus の実行ファイル>
# Z3 は PATH にあるか、VERUS_Z3_PATH で指す (Verus が固定している版。今は 4.16.0)。
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p target
"$1" bench.rs --compile -C opt-level=3 -C codegen-units=1 -o target/bench

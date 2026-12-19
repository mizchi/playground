#!/usr/bin/env bash
# 差分テスト用に、base と simd を別名のパッケージとして work/verify/ にコピーする。
# Cargo は同名の path 依存を 2 つ持てないため、パッケージ名を zstd_base / zstd_simd に変える。
# upstream の dev-dependencies (C の zstd) と workspace 設定は不要なので外す。
set -euo pipefail
cd "$(dirname "$0")/.."
for v in base simd; do
  dst=work/verify/zstd_$v
  rm -rf "$dst"
  mkdir -p "$dst"
  cp -r work/$v/src "$dst/"
  awk '/^\[/ { skip = ($0 ~ /^\[(dev-dependencies|workspace)\]/) } !skip' work/$v/Cargo.toml \
    | sed "s/^name = \"shiguredo_zstd\"/name = \"zstd_$v\"/" > "$dst/Cargo.toml"
  # doctest はパッケージ名 shiguredo_zstd を前提にしているので、改名したコピーでは無効にする
  printf '\n[lib]\ndoctest = false\n' >> "$dst/Cargo.toml"
done

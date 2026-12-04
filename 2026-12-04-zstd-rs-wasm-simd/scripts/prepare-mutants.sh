#!/usr/bin/env bash
# cargo-mutants 用の workspace を work/mutants/ に作る。
# simd (upstream のテスト・pbt 込み) を shiguredo_zstd のまま置き、
# base (zstd_base) と差分テスト (verify) を同じ workspace に入れる。
# これで mutant ごとに upstream のテストと差分テストの両方を走らせられる。
#
# 引数 wasm を付けると work/mutants-wasm-ws/ に wasm32-wasip1 用の workspace を作る。
# simd の dev-dependencies (C の zstd) は wasm 向けにビルドできないため、
# simd の統合テストと pbt を外し、lib の単体テストと差分テストだけにする。
set -euo pipefail
cd "$(dirname "$0")/.."
./scripts/prepare-verify.sh
mode=${1:-native}
m=work/mutants
[ "$mode" = wasm ] && m=work/mutants-wasm-ws
rm -rf "$m"; mkdir -p "$m"
cp -r work/simd "$m/simd"; rm -rf "$m/simd/target" "$m/simd/.git" "$m/simd/fuzz" "$m/simd/wasm-bench"
awk '/^\[/ { skip = ($0 ~ /^\[(workspace|profile\.release)\]/) } !skip' work/simd/Cargo.toml > "$m/simd/Cargo.toml"
cp -r work/verify/zstd_base "$m/base"
mkdir -p "$m/verify"; cp -r verify/src verify/tests "$m/verify/"
awk '/^\[/ { skip = ($0 ~ /^\[(workspace|profile\.test)\]/) } !skip' verify/Cargo.toml \
  | sed 's#^zstd_base = .*#zstd_base = { path = "../base" }#; s#^zstd_simd = .*#zstd_simd = { path = "../simd", package = "shiguredo_zstd" }#' > "$m/verify/Cargo.toml"
cat > "$m/Cargo.toml" <<'TOML'
[workspace]
resolver = "3"
members = ["simd", "simd/pbt", "base", "verify"]

[profile.test]
opt-level = 2
TOML
if [ "$mode" = wasm ]; then
  rm -rf "$m/simd/tests" "$m/simd/pbt"
  awk '/^\[/ { skip = ($0 ~ /^\[dev-dependencies\]/) } !skip' "$m/simd/Cargo.toml" > "$m/simd/Cargo.toml.new"
  mv "$m/simd/Cargo.toml.new" "$m/simd/Cargo.toml"
  sed -i 's#members = \["simd", "simd/pbt", "base", "verify"\]#members = ["simd", "base", "verify"]#' "$m/Cargo.toml"
fi
# パッチの差分 (パスを workspace 内の位置に合わせる)
git -C work/simd diff | sed 's#^\(---\|+++\) \([ab]\)/#\1 \2/simd/#; s#^diff --git a/\(.*\) b/#diff --git a/simd/\1 b/simd/#' > "$m/patch.diff"
git -C work/simd ls-files --others --exclude-standard | grep -q wildcopy.rs && \
  git -C work/simd diff --no-index /dev/null src/wildcopy.rs | sed 's#b/src/#b/simd/src/#' >> "$m/patch.diff" || true

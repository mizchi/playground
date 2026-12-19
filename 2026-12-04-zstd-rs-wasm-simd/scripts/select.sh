#!/usr/bin/env bash
# work/<variant> を work/current にコピーする。
# Cargo の path 依存は同名パッケージを 2 つ持てないため、計測対象をこの 1 か所で切り替える。
# cp で mtime を更新し、必ず再ビルドされるようにする。
set -euo pipefail
cd "$(dirname "$0")/.."
v=${1:?usage: select.sh base|simd}
rm -rf work/current
mkdir -p work/current
cp -r work/$v/src work/$v/Cargo.toml work/current/
# upstream の workspace 設定 (pbt) は不要なので外す
sed -i '/^\[workspace\]/,/^$/d; /^members/d; /^exclude/d' work/current/Cargo.toml
echo "$v" > work/current/VARIANT

#!/usr/bin/env bash
# upstream を固定コミットで work/base と work/simd に展開し、simd 側にパッチを当てる。
# コーパスは upstream の wasm-bench と同じ Silesia 6 ファイル (先頭 8 MiB 切り詰め含む)。
set -euo pipefail
cd "$(dirname "$0")/.."
UPSTREAM=https://github.com/shiguredo/zstd-rs
COMMIT=a91e2c648bc9c095a9872f68fa41626b305e6192
mkdir -p work
for v in base simd; do
  if [ ! -d work/$v ]; then
    git clone -q "$UPSTREAM" work/$v
    git -C work/$v checkout -q "$COMMIT"
  fi
done
git -C work/simd reset -q --hard "$COMMIT"
git -C work/simd clean -fdq
for p in patches/*.patch; do
  [ -e "$p" ] && git -C work/simd apply "$PWD/$p"
done
if [ ! -f corpus/samba ]; then
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
  curl -fsSL -o "$tmp/silesia.zip" https://sun.aei.polsl.pl/~sdeor/corpus/silesia.zip
  echo "0626e25f45c0ffb5dc801f13b7c82a3b75743ba07e3a71835a41e3d9f63c77af  $tmp/silesia.zip" | sha256sum -c -
  unzip -q "$tmp/silesia.zip" dickens xml ooffice nci mozilla samba -d "$tmp"
  mkdir -p corpus
  cp "$tmp"/{dickens,xml,ooffice} corpus/
  for f in nci mozilla samba; do head -c 8388608 "$tmp/$f" > corpus/$f; done
fi
# 復号ベンチ用の共通フレーム: 6 ファイル連結を公式 zstd のレベル 1 で圧縮
# (upstream は bokuweb/zstd-wasm レベル 1 を使う。こちらは CLI で代用)
# ファイル経由で圧縮し、upstream (ZSTD_compress) と同じく Frame_Content_Size を含める
if [ ! -f corpus/all.zst ] || ! zstd -lv corpus/all.zst 2>/dev/null | grep -q 'Decompressed Size'; then
  cat corpus/{dickens,xml,ooffice,nci,mozilla,samba} > corpus/all.raw
  zstd -1 -q -f corpus/all.raw -o corpus/all.zst
  rm corpus/all.raw
fi
ls -l corpus
# ファイル別の復号ベンチ用フレーム
for f in dickens xml ooffice nci mozilla samba; do
  [ -f corpus/$f.zst ] || zstd -1 -q -c corpus/$f > corpus/$f.zst
done
# upstream の計測条件と同じ Binaryen 133 の wasm-opt
if [ ! -x work/tools/binaryen-version_133/bin/wasm-opt ]; then
  mkdir -p work/tools
  curl -fsSL https://github.com/WebAssembly/binaryen/releases/download/version_133/binaryen-version_133-x86_64-linux.tar.gz | tar xz -C work/tools
fi

#!/usr/bin/env bash
# fuzz の種コーパスを work/fuzz-corpus/<target>/ に作る。
# upstream のテスト用フレームと、Silesia の断片を公式 zstd CLI で様々な設定で圧縮したものを使う。
set -euo pipefail
cd "$(dirname "$0")/../.."
out=work/fuzz-corpus
rm -rf "$out"; mkdir -p "$out/diff_decode" "$out/diff_decode_dict" "$out/diff_encode"
cp work/simd/tests/fixtures/*.zst "$out/diff_decode/"
tmp=$(mktemp -d)
for f in dickens mozilla nci ooffice samba xml; do
  for size in 300 2000 20000 60000; do
    head -c $((size + 7919)) corpus/$f | tail -c $size > "$tmp/$f.$size"
    cp "$tmp/$f.$size" "$out/diff_encode/$f.$size"
    for opt in "-1" "-3" "-9 --no-check" "-19" "--fast=5" "-3 --long=20" "-6 --no-check"; do
      name=$(echo "$f.$size$opt" | tr -c 'A-Za-z0-9.\n' '_')
      zstd -q -c $opt < "$tmp/$f.$size" > "$out/diff_decode/$name.stdin.zst"
      zstd -q -c $opt "$tmp/$f.$size" > "$out/diff_decode/$name.zst"
    done
  done
done
# 辞書付き: 先頭 2 バイト (LE) に辞書長、続けて辞書、本体
ls "$tmp"/*.300 "$tmp"/*.2000 > "$tmp/list"
zstd -q --train $(cat "$tmp/list") --maxdict=4096 -o "$tmp/dict" 2>/dev/null || head -c 4096 corpus/dickens > "$tmp/dict"
for f in "$tmp"/*.2000 "$tmp"/*.20000; do
  zstd -q -c -3 -D "$tmp/dict" "$f" > "$tmp/body"
  n=$(stat -c %s "$tmp/dict")
  { printf "\\x$(printf %02x $((n & 255)))\\x$(printf %02x $((n >> 8)))"; cat "$tmp/dict" "$tmp/body"; } > "$out/diff_decode_dict/$(basename "$f").bin"
done
rm -rf "$tmp"
ls "$out"/* | wc -l

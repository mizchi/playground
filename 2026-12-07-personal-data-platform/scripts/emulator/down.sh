#!/usr/bin/env bash
# up.sh で立てたものを止める。データ (.emulator/rustfs-data, .emulator/rest-catalog/catalog.db) は残す。
# まっさらにするときは止めたあと rm -rf .emulator/rustfs-data .emulator/rest-catalog/catalog.db
#
# PID ファイルの番号が、いまも up.sh の立てたプロセスか (コマンドラインで) 確かめてから止める。
# 止まるのを待ってから PID ファイルを消す (止まる前に up.sh が走って、止まりかけのものを「動いている」と取らないように)。
# 止まらないものがあれば、両方を試したあと 1 で終わる (呼んだ側が、動いているもののデータを消さないように)。
cd "$(dirname "$0")/../.." || exit 1
status=0
# 止まったが親に回収されていないもの (ゾンビ) は、kill -0 には生きて見えるので、止まったと見る
alive() { kill -0 "$1" 2> /dev/null && ! ps -o stat= -p "$1" 2> /dev/null | grep -q '^Z'; }
for p in rest-catalog:RESTCatalogServer rustfs:"rustfs server"; do
  name=${p%%:*} pattern=${p#*:} f=.emulator/${p%%:*}.pid
  [ -f "$f" ] || continue
  pid=$(cat "$f")
  if ! ps -o args= -p "$pid" 2>/dev/null | grep -q "$pattern"; then
    echo "$name: PID $pid は up.sh が立てたものではない (もう止まっている)。PID ファイルだけ消す"; rm -f "$f"; continue
  fi
  kill "$pid" 2>/dev/null || true
  for _ in $(seq 60); do alive "$pid" || break; sleep 0.5; done
  if alive "$pid"; then
    echo "$name: 30 秒待っても止まらない (PID $pid)。PID ファイルは残す" >&2
    status=1
  else
    rm -f "$f"; echo "止めた: $name"
  fi
done
exit "$status"

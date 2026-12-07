#!/usr/bin/env bash
# up.sh で立てたものを止める。データ (.emulator/rustfs-data, .emulator/rest-catalog/catalog.db) は残す。
# まっさらにするときは止めたあと rm -rf .emulator/rustfs-data .emulator/rest-catalog/catalog.db
cd "$(dirname "$0")/../.."
for p in rest-catalog rustfs; do
  f=.emulator/$p.pid
  [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null && echo "止めた: $p"
  rm -f "$f"
done

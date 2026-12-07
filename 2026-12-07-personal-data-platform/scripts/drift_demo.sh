#!/usr/bin/env bash
# データが変わってコンテキストが古くなるのを、lint が見つけるところを見る。
# demo.sh のあとに実行する。warehouse は汚れるので、戻すときは demo.sh をもう一度。
set -euo pipefail
cd "$(dirname "$0")/.."
export UV_NO_PROGRESS=1
step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

step "12 月のエクスポートに、context にないカテゴリ (医療) が出てきた"
cat > inbox/money_2026-12.csv <<'CSV'
ID,日付,内容,金額,口座,カテゴリ,振替
T900001,2026/12/01,スーパー,-2480,新カード,食費,0
T900002,2026/12/02,歯科医院,-3200,新カード,医療,0
T900003,2026/12/03,ポイント還元,500,新カード,ポイント,0
CSV
uv run pdp ingest
uv run pdp lint || true

step "11 月のエクスポートを取り直した (1 行増えた)。同じファイル名なので置き換える"
before=$(uv run pdp sql "SELECT COUNT(*) FROM finance.transactions WHERE _source_file = 'money_2026-11.csv'" | grep -Eo '│ +[0-9]+ +│' | tr -dc 0-9)
printf "T900010,2026/11/30,書店,-1980,新カード,書籍,0\r\n" >> inbox/money_2026-11.csv  # csv モジュールの出力に合わせて CRLF
uv run pdp ingest
after=$(uv run pdp sql "SELECT COUNT(*) FROM finance.transactions WHERE _source_file = 'money_2026-11.csv'" | grep -Eo '│ +[0-9]+ +│' | tr -dc 0-9)
echo "money_2026-11.csv の行数: $before -> $after"
uv run pdp catalog

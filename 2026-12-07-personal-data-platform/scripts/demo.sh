#!/usr/bin/env bash
# 合成データの生成から、取り込み・集計・lint・MCP までを通しで動かす。何度実行しても同じ結果になる。
set -euo pipefail
cd "$(dirname "$0")/.."
export UV_NO_PROGRESS=1
step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

rm -rf inbox warehouse
step "合成データを inbox/ に書き出す"
uv run python scripts/gen_synthetic.py inbox

step "取り込み (2 回目は何も入らない)"
uv run pdp ingest | tail -3
uv run pdp ingest

step "context の説明を Iceberg の列の doc に写す"
uv run pdp sync-docs | wc -l | xargs echo "変更:"
uv run pdp catalog

step "素朴な SQL: 2026-06 の出金の合計"
uv run pdp sql "SELECT -SUM(amount_jpy) AS naive_spending FROM finance.transactions
                WHERE amount_jpy < 0 AND txn_date BETWEEN DATE '2026-06-01' AND DATE '2026-06-30'"

step "metric: 2026-06 の支出 (振替と重複を除き、返品を差し引く)"
uv run pdp metric spending_jpy --from 2026-06-01 --to 2026-06-30

step "metric: 四半期ごとの平均歩数 (caveat が添えられる)"
uv run pdp metric avg_steps --by quarter

step "検証済みのクエリ: 睡眠が 6 時間未満の日は外食が増えるか"
uv run pdp sql "$(cat context/queries/eating_out_after_short_sleep.sql)"

step "lint"
uv run pdp lint

step "エンジンの差し替え"
uv run python scripts/engine_swap.py

step "MCP"
uv run python scripts/mcp_smoke.py 2>/dev/null

step "ダッシュボード (context/dashboard.yaml の metric を集計した 1 枚の HTML)"
uv run pdp dashboard -o dashboard.html && echo "dashboard.html を書いた"

#!/usr/bin/env bash
# ローカルの基盤を、profile で指定した backend (emulator / s3tables / r2) に移す。
#
#   ./scripts/migrate.sh emulator      # scripts/emulator/up.sh を先に
#   ./scripts/migrate.sh s3tables      # profiles/s3tables.env を作ってから (DESIGN.md の「S3 Tables に移す」)
#
# Iceberg のテーブルそのものは移さない。元ファイルを移して、取り込みをやり直す。
# パイプラインが冪等なので、何度実行してもよい (2 回目以降は何も入らない)。
set -euo pipefail
cd "$(dirname "$0")/.."
export UV_NO_PROGRESS=1
profile=${1:?profile を指定する (emulator / s3tables / r2)}
step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
pdp() { PDP_PROFILE="$profile" uv run pdp "$@"; }

step "移行先"
pdp backend
step "1. 元ファイル (inbox/) を raw に上げる"
pdp push-raw
step "2. raw から取り込み直す"
pdp ingest
step "3. 説明を Iceberg の列の doc に写す"
pdp sync-docs | wc -l | xargs echo "変更:"
step "4. lint"
pdp lint
pdp catalog
step "5. ローカルと答えが同じか"
uv run python scripts/compare_backends.py local "$profile"

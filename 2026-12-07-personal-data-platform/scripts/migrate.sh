#!/usr/bin/env bash
# ローカルの基盤を、profile で指定した backend (emulator / s3tables / basin) に移す。
#
#   ./scripts/migrate.sh emulator      # scripts/emulator/up.sh を先に
#   ./scripts/migrate.sh s3tables      # profiles/s3tables.env を作ってから (DESIGN.md の「S3 Tables に移す」)
#
# Iceberg のテーブルそのものは移さない。元ファイルを移して、取り込みをやり直す。
# パイプラインが冪等なので、何度実行してもよい (2 回目以降は何も入らない)。
#
# 取り込みの台帳 (どのファイルを入れたか、pdp forget で外したか) は移らない。移行先では inbox/ が全部入る。
# そのため、ローカルで forget したファイルが inbox/ に残っていたら、何も書く前に止まる。
set -euo pipefail
cd "$(dirname "$0")/.."
export UV_NO_PROGRESS=1
profile=${1:?profile を指定する (emulator / s3tables / basin)}
step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
pdp() { PDP_PROFILE="$profile" uv run pdp "$@"; }

# profile は「環境変数にない値だけを足す」読み方なので、別の値を export していると移行先がすり替わる。書く前に断る。
# 行は pdp/lake.py の _load_profile と同じに読む (前後の空白を除く、空行と # の行は飛ばす、最後の行に改行がなくても読む)
trim() { local s=$1; s=${s#"${s%%[![:space:]]*}"}; s=${s%"${s##*[![:space:]]}"}; printf '%s' "$s"; }
conflicts=()
while IFS= read -r line || [[ -n "$line" ]]; do
  line=$(trim "$line")
  [[ -z "$line" || "$line" == \#* ]] && continue
  key=$(trim "${line%%=*}") value=$(trim "${line#*=}")
  if [[ "$line" != *=* || ! "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
    echo "profiles/$profile.env の行が読めない: $line" >&2
    exit 1
  fi
  if [[ -n "${!key+x}" && "${!key}" != "$value" ]]; then conflicts+=("$key"); fi
done < "profiles/$profile.env"
if ((${#conflicts[@]})); then
  echo "profiles/$profile.env と違う値が export されている: ${conflicts[*]} (unset してから実行する)" >&2
  exit 1
fi

step "移行先"
pdp backend
step "0. ローカルで forget したファイルが inbox/ に残っていないか"
uv run python scripts/compare_backends.py forgotten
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

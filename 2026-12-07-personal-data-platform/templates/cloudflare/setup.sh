#!/usr/bin/env bash
# pdp を Cloudflare に立てる (R2 + Basin Catalog + Workers + Containers)。何度回してもよい。
#
#   npm install
#   npx cf auth login                          # ブラウザでログイン (CI では CLOUDFLARE_API_TOKEN)
#   ./setup.sh                                 # 入口は https://pdp.<サブドメイン>.workers.dev
#   PDP_DOMAIN=pdp.example.com ./setup.sh      # Cloudflare にある自分のゾーンのドメインで出す
#
# やること:
#   1. R2 バケット (既定 pdp) を作り、Basin Catalog を有効にする
#   2. API トークンを作る (Basin Catalog の読み書き + このバケットの読み書き)。R2 の S3 API の鍵はそこから出す
#   3. カタログの手入れ (compaction、古いスナップショットの削除) をオンにする
#   4. 入口の Bearer トークンを作り、Worker とコンテナをデプロイする (イメージは手元の Docker でビルドする)
#
# 秘密は .secrets/ (このディレクトリの中、git に入らない、自分だけが読める) に置き、画面には出さない。
# API トークンをダッシュボードで作ったときは、.secrets/ に basin_token、r2_access_key、r2_secret_key を
# 先に置いておくと、トークンを作らずにそれを使う。
#
# 変えられるもの (環境変数): CLOUDFLARE_ACCOUNT_ID (アカウントが複数あるとき)、PDP_BUCKET (既定 pdp)、
# PDP_DOMAIN、PDP_SNAPSHOT_MAX_AGE (既定 30d)、PDP_SNAPSHOT_KEEP (既定 10)、PDP_SKIP_DEPLOY=1 (デプロイの前で止める)
# context やパイプラインを直したときも、これを回し直す (イメージに焼き込むので、デプロイし直しになる)。
set -euo pipefail
cd "$(dirname "$0")"
umask 077
CF=${CF:-npx --no-install cf}
cf() { $CF "$@"; }
export CF_SEND_TELEMETRY=${CF_SEND_TELEMETRY:-false}

bucket=${PDP_BUCKET:-pdp}
domain=${PDP_DOMAIN:-}
max_age=${PDP_SNAPSHOT_MAX_AGE:-30d}
keep=${PDP_SNAPSHOT_KEEP:-10}
sec=.secrets
mkdir -p "$sec"

for c in jq openssl; do
  command -v "$c" > /dev/null || { echo "$c がない" >&2; exit 1; }
done
if [ -z "${PDP_SKIP_DEPLOY:-}" ]; then
  docker info > /dev/null 2>&1 || { echo "Docker が動いていない (コンテナのイメージを手元でビルドする)" >&2; exit 1; }
fi

# cf の出力は JSON。結果そのものでも {"result": ...} でも読めるようにする
result() { jq '(.result? // .)'; }

echo "== アカウント"
account=${CLOUDFLARE_ACCOUNT_ID:-}
if [ -z "$account" ]; then
  account=$(cf accounts list -q | result | jq -r '
    if length == 1 then .[0].id
    else error("アカウントが \(length) 個ある。CLOUDFLARE_ACCOUNT_ID=<id> を付けて回す") end')
fi
export CLOUDFLARE_ACCOUNT_ID=$account
echo "  $account"

echo "== R2 バケット $bucket"
if cf r2 buckets get "$bucket" > /dev/null 2>&1; then
  echo "  もうある"
else
  cf r2 buckets create --name "$bucket" > /dev/null
  echo "  作った"
fi

echo "== Basin Catalog"
if catalog=$(cf basin-catalog get "$bucket" 2> /dev/null | result) && [ "$(jq -r '.status // ""' <<< "$catalog")" = "active" ]; then
  echo "  もう有効"
else
  catalog=$(cf basin-catalog enable "$bucket" | result)
  echo "  有効にした"
fi
warehouse=$(jq -r '.name' <<< "$catalog") # <account_id>_<bucket>
catalog_uri="https://catalog.cloudflarestorage.com/${warehouse/_//}"
echo "  warehouse: $warehouse"
echo "  catalog:   $catalog_uri"

echo "== API トークン (Basin Catalog とバケット $bucket の読み書き)"
# トークンはバケットに絞ってあるので、どのアカウントのどのバケットのものかを $sec/scope に残し、違えば使わない
scope="$account/$bucket"
if [ -s "$sec/basin_token" ] && [ -s "$sec/r2_access_key" ] && [ -s "$sec/r2_secret_key" ]; then
  saved=$(cat "$sec/scope" 2> /dev/null || echo "どのバケットのものか分からない")
  if [ "$saved" != "$scope" ]; then
    cat >&2 << EOF
$sec/ のトークンは $saved のもので、$scope には使えない。
別のバケットで立てるなら、テンプレートを別のディレクトリにコピーして回すか、$sec/ のトークンを消してから回し直す。
EOF
    exit 1
  fi
  echo "  $sec/ にあるものを使う ($scope)"
else
  # 書き換える前に、前の scope を消す。scope は 3 つの値を書き終えてから書くので、途中で止まると scope がなく、次は使わない
  rm -f "$sec/scope"
  group() { # 権限グループの名前 -> id
    cf accounts tokens permission-groups list -q | result |
      jq -r --arg n "$1" 'map(select(.name == $n)) | if length == 1 then .[0].id else error("権限グループ \($n) が見つからない") end'
  }
  catalog_write=$(group "Workers R2 Data Catalog Write")
  bucket_write=$(group "Workers R2 Storage Bucket Item Write")
  jq -n --arg a "$account" --arg b "$bucket" --arg cw "$catalog_write" --arg bw "$bucket_write" '[
    {effect: "allow", resources: {("com.cloudflare.api.account." + $a): "*"}, permission_groups: [{id: $cw}]},
    {effect: "allow", resources: {("com.cloudflare.edge.r2.bucket." + $a + "_default_" + $b): "*"}, permission_groups: [{id: $bw}]}
  ]' > "$sec/policies.json"
  if ! created=$(cf accounts tokens create --name "pdp-$bucket" --policies "@$sec/policies.json" | result); then
    cat >&2 << EOF
API トークンを作れなかった (ログインの権限が足りないなど)。ダッシュボードの R2 > Manage API tokens で、
バケット $bucket の Admin Read & Write のトークンを作り、表示される 3 つの値を次のファイルに置いて回し直す:
  $PWD/$sec/basin_token    (Token value)
  $PWD/$sec/r2_access_key  (Access Key ID)
  $PWD/$sec/r2_secret_key  (Secret Access Key)
  $PWD/$sec/scope          ($scope の 1 行)
EOF
    exit 1
  fi
  jq -r '.value' <<< "$created" > "$sec/basin_token"
  # R2 の S3 API の鍵: Access Key ID はトークンの id、Secret Access Key はトークンの値の SHA-256
  jq -r '.id' <<< "$created" > "$sec/r2_access_key"
  tr -d '\n' < "$sec/basin_token" | openssl dgst -sha256 | awk '{print $NF}' > "$sec/r2_secret_key"
  echo "$scope" > "$sec/scope"
  rm -f "$sec/policies.json"
  echo "  作った (pdp-$bucket)。値は $sec/ に置いた"
fi

echo "== カタログの手入れ"
jq -n --rawfile t "$sec/basin_token" '{token: ($t | rtrimstr("\n"))}' > "$sec/credential.json"
cf basin-catalog credentials create "$bucket" --body "@$sec/credential.json" > /dev/null
rm -f "$sec/credential.json"
cf basin-catalog maintenance-configs update "$bucket" \
  --compaction-state enabled --compaction-target-size-mb 128 \
  --snapshot-expiration-state enabled \
  --snapshot-expiration-max-snapshot-age "$max_age" \
  --snapshot-expiration-min-snapshots-to-keep "$keep" > /dev/null
echo "  compaction: オン (128 MB)"
echo "  古いスナップショット: $max_age より古いものを消す (最後の $keep 個は残す)"

echo "== 設定を書く"
jq -n --arg a "$account" --arg b "$bucket" --arg u "$catalog_uri" --arg w "$warehouse" --arg d "$domain" \
  '{accountId: $a, bucket: $b, catalogUri: $u, warehouse: $w} + (if $d == "" then {} else {domain: $d} end)' \
  > settings.json
[ -s "$sec/mcp_token" ] || openssl rand -hex 32 > "$sec/mcp_token"
# 手元から同じデータを読むとき: set -a; . templates/cloudflare/.secrets/env; set +a; PDP_PROFILE=basin uv run pdp ...
cat > ../../profiles/basin.env << EOF
# templates/cloudflare/setup.sh が書いた。秘密は templates/cloudflare/.secrets/env にある
PDP_BACKEND=basin
PDP_BASIN_CATALOG_URI=$catalog_uri
PDP_BASIN_WAREHOUSE=$warehouse
PDP_R2_ACCOUNT_ID=$account
PDP_RAW=r2://$bucket
EOF
{
  echo "PDP_BASIN_TOKEN=$(cat "$sec/basin_token")"
  echo "PDP_R2_ACCESS_KEY=$(cat "$sec/r2_access_key")"
  echo "PDP_R2_SECRET_KEY=$(cat "$sec/r2_secret_key")"
} > "$sec/env"
echo "  settings.json、../../profiles/basin.env、$sec/env"

if [ -n "${PDP_SKIP_DEPLOY:-}" ]; then
  echo "PDP_SKIP_DEPLOY なので、デプロイはしない"
  exit 0
fi

echo "== デプロイ (Worker とコンテナ)"
jq -n --rawfile m "$sec/mcp_token" --rawfile t "$sec/basin_token" --rawfile k "$sec/r2_access_key" --rawfile s "$sec/r2_secret_key" \
  '{MCP_TOKEN: $m, PDP_BASIN_TOKEN: $t, PDP_R2_ACCESS_KEY: $k, PDP_R2_SECRET_KEY: $s} | map_values(rtrimstr("\n"))' \
  > "$sec/deploy-secrets.json"
trap 'rm -f "$sec/deploy-secrets.json"' EXIT
cf deploy --secrets-file "$sec/deploy-secrets.json"

url=${domain:+https://$domain}
cat << EOF

できた。MCP クライアントに足す (URL は上の deploy の出力にある${url:+: $url}):
  claude mcp add --transport http pdp ${url:-https://pdp.<サブドメイン>.workers.dev}/mcp --header "Authorization: Bearer \$(cat $PWD/$sec/mcp_token)"
元ファイルを送る:
  curl -X PUT -H "Authorization: Bearer \$(cat $PWD/$sec/mcp_token)" --data-binary @money_2026-12.csv ${url:-https://pdp.<サブドメイン>.workers.dev}/inbox/money_2026-12.csv
context やパイプラインを直したら、もう一度回す (イメージに焼き込むので、デプロイし直しになる):
  ./setup.sh
EOF

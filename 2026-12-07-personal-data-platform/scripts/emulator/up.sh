#!/usr/bin/env bash
# ローカルに「S3 互換ストレージ (RustFS) + Iceberg REST カタログ」を立てる。Docker は使わない。
# S3 Tables と R2 Data Catalog は、どちらも「Iceberg REST カタログ + S3 互換ストレージ」なので、
# その共通部分をここで試す。認証 (SigV4 / トークン) と、マネージドな機能 (compaction など) はない。
#
#   RustFS        http://127.0.0.1:9000   バケット: warehouse (Iceberg のデータ), raw (元ファイル)
#   REST カタログ  http://127.0.0.1:8181   Iceberg の RESTCatalogServer (apache/iceberg-rest-fixture と同じもの)
#
# 鍵は profiles/emulator.env の固定のダミー。環境変数では変えない (pdp の側が profile の鍵を読むので、食い違うと入れない)。
# 注意: REST カタログは 0.0.0.0:8181 で待ち受ける (RESTCatalogServer に待ち受けるアドレスの設定がない)。
# 認証もないので、外から 8181 番に届くマシン (ファイアウォールのない VM など) では動かさない。
set -euo pipefail
cd "$(dirname "$0")/../.."
E=.emulator
mkdir -p "$E/bin" "$E/rustfs-data" "$E/rest-catalog"

profile_value() { grep "^$1=" profiles/emulator.env | cut -d= -f2-; }
PDP_S3_ACCESS_KEY=$(profile_value PDP_S3_ACCESS_KEY)
PDP_S3_SECRET_KEY=$(profile_value PDP_S3_SECRET_KEY)
export PDP_S3_ACCESS_KEY PDP_S3_SECRET_KEY

if [ ! -x "$E/bin/rustfs" ]; then
  echo "RustFS をダウンロードする"
  mkdir -p "$E/dl"
  curl -sSfL -o "$E/dl/rustfs.zip" https://dl.rustfs.com/artifacts/rustfs/release/rustfs-linux-x86_64-musl-latest.zip
  unzip -o -q "$E/dl/rustfs.zip" -d "$E/dl"
  install -m 755 "$E/dl/rustfs" "$E/bin/rustfs"
fi
if [ ! -d "$E/rest-catalog/lib" ]; then
  echo "REST カタログの依存を Maven で取ってくる"
  mvn -q -B -f scripts/emulator/pom.xml dependency:copy-dependencies -DoutputDirectory="$PWD/$E/rest-catalog/lib"
fi

wait_http() {  # URL が 5xx 以外を返すまで待つ (RustFS は起動の途中 503 を返す)
  for _ in $(seq 60); do
    code=$(curl -s -o /dev/null -w '%{http_code}' "$1" || true)
    [ "$code" != 000 ] && [ "$code" -lt 500 ] && return 0
    sleep 0.5
  done
  echo "起動しない: $1" >&2; return 1
}
catalog_ready() {  # 8181 番が Iceberg の REST カタログか (ほかのサービスの 404 などを「起動した」と取らない)
  curl -sf http://127.0.0.1:8181/v1/config 2>/dev/null | grep -q '"overrides"'
}

if ! curl -s -o /dev/null http://127.0.0.1:9000; then
  RUSTFS_ACCESS_KEY="$PDP_S3_ACCESS_KEY" RUSTFS_SECRET_KEY="$PDP_S3_SECRET_KEY" \
    setsid nohup "$E/bin/rustfs" server --address 127.0.0.1:9000 "$PWD/$E/rustfs-data" \
    > "$E/rustfs.log" 2>&1 < /dev/null &
  echo $! > "$E/rustfs.pid"
  wait_http http://127.0.0.1:9000
fi
echo "RustFS: http://127.0.0.1:9000"

uv run --quiet python - <<'PY'
import os
import boto3
s3 = boto3.client("s3", endpoint_url="http://127.0.0.1:9000", region_name="us-east-1",
                  aws_access_key_id=os.environ["PDP_S3_ACCESS_KEY"],
                  aws_secret_access_key=os.environ["PDP_S3_SECRET_KEY"])
have = {b["Name"] for b in s3.list_buckets()["Buckets"]}
for b in ("warehouse", "raw"):
    if b not in have:
        s3.create_bucket(Bucket=b)
print("バケット:", ", ".join(sorted(have | {"warehouse", "raw"})))
PY

if ! catalog_ready; then
  if curl -s -o /dev/null http://127.0.0.1:8181; then
    echo "8181 番を Iceberg の REST カタログではないものが使っている。止めてから実行する" >&2; exit 1
  fi
  # CATALOG_* の環境変数が、そのままカタログのプロパティになる (CATALOG_S3_ENDPOINT -> s3.endpoint)
  env REST_PORT=8181 \
    CATALOG_URI="jdbc:sqlite:file:$PWD/$E/rest-catalog/catalog.db" \
    CATALOG_JDBC_USER=user CATALOG_JDBC_PASSWORD=password \
    CATALOG_WAREHOUSE=s3://warehouse/ \
    CATALOG_IO__IMPL=org.apache.iceberg.aws.s3.S3FileIO \
    CATALOG_S3_ENDPOINT=http://127.0.0.1:9000 \
    CATALOG_S3_PATH__STYLE__ACCESS=true \
    CATALOG_S3_ACCESS__KEY__ID="$PDP_S3_ACCESS_KEY" \
    CATALOG_S3_SECRET__ACCESS__KEY="$PDP_S3_SECRET_KEY" \
    AWS_REGION=us-east-1 \
    setsid nohup java -cp "$E/rest-catalog/lib/*" org.apache.iceberg.rest.RESTCatalogServer \
    > "$E/rest-catalog.log" 2>&1 < /dev/null &
  echo $! > "$E/rest-catalog.pid"
  for _ in $(seq 60); do catalog_ready && break; sleep 0.5; done
  catalog_ready || { echo "起動しない: REST カタログ (ログは $E/rest-catalog.log)" >&2; exit 1; }
fi
echo "REST カタログ: http://127.0.0.1:8181 ($(curl -s http://127.0.0.1:8181/v1/config))"

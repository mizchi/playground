"""S3 Tables への移行の準備: テーブルバケットと、元ファイル用のふつうの S3 バケットを作り、profile を書き出す。

    uv run python scripts/aws/s3tables_setup.py --region ap-northeast-1 --name pdp
    ./scripts/migrate.sh s3tables

    uv run python scripts/aws/s3tables_setup.py --region ap-northeast-1 --name pdp --teardown   # 全部消す

認証は AWS の通常の認証情報 (AWS_PROFILE、aws sso login、環境変数) を使う。要る権限は MIGRATION.md の「S3 Tables に移す」。
作るもの:
- テーブルバケット <name>                (Iceberg のテーブル。S3 Tables が compaction などを受け持つ)
- S3 バケット <name>-raw-<account>      (元ファイル。パブリックアクセスは全部止める)
"""

import argparse
import pathlib
import sys

import boto3
from botocore.exceptions import ClientError

ROOT = pathlib.Path(__file__).resolve().parent.parent.parent
GENERATED = ("PDP_BACKEND", "PDP_S3TABLES_ARN", "PDP_RAW")  # setup が書く鍵。ほかの行 (手で足した設定) は残す
PUBLIC_ACCESS_BLOCK = {
    "BlockPublicAcls": True,
    "IgnorePublicAcls": True,
    "BlockPublicPolicy": True,
    "RestrictPublicBuckets": True,
}


def _missing(e: ClientError) -> bool:
    """バケットがないという答えか (403 などの権限の誤りは「ない」と取らない)。"""
    return e.response.get("Error", {}).get("Code") in ("404", "NoSuchBucket", "NotFound")


def write_profile(arn: str, raw: str) -> pathlib.Path:
    """profiles/s3tables.env の、setup が書く鍵だけを書き換える (PDP_S3TABLES_SNAPSHOT_MAX_AGE_HOURS などは残す)。"""
    profile = ROOT / "profiles" / "s3tables.env"
    values = {"PDP_BACKEND": "s3tables", "PDP_S3TABLES_ARN": arn, "PDP_RAW": f"s3://{raw}"}
    old = profile.read_text().splitlines() if profile.exists() else []
    keep = [line for line in old if line.split("=", 1)[0].strip() not in GENERATED]
    profile.write_text("\n".join([*(f"{k}={v}" for k, v in values.items()), *keep]) + "\n")
    return profile


def find_table_bucket(s3t, name: str) -> str | None:
    for page in s3t.get_paginator("list_table_buckets").paginate(prefix=name):
        for b in page["tableBuckets"]:
            if b["name"] == name:
                return b["arn"]
    return None


def setup(region: str, name: str, account: str) -> None:
    s3t = boto3.client("s3tables", region_name=region)
    s3 = boto3.client("s3", region_name=region)

    arn = find_table_bucket(s3t, name)
    if arn:
        print(f"テーブルバケットはある: {arn}")
    else:
        arn = s3t.create_table_bucket(name=name)["arn"]
        print(f"テーブルバケットを作った: {arn}")

    raw = f"{name}-raw-{account}"
    try:
        s3.head_bucket(Bucket=raw, ExpectedBucketOwner=account)
        print(f"raw バケットはある: s3://{raw}")
    except ClientError as e:
        if not _missing(e):
            raise SystemExit(f"raw バケット s3://{raw} を確かめられない (権限か、別のアカウントのバケット): {e}") from e
        kwargs = {} if region == "us-east-1" else {"CreateBucketConfiguration": {"LocationConstraint": region}}
        s3.create_bucket(Bucket=raw, **kwargs)
        print(f"raw バケットを作った: s3://{raw}")
    # 作ったときだけでなく毎回かける (前回、作ったあとに失敗していても、やり直せば揃う)。profile はそのあとで書く
    s3.put_public_access_block(
        Bucket=raw, ExpectedBucketOwner=account, PublicAccessBlockConfiguration=PUBLIC_ACCESS_BLOCK
    )
    got = s3.get_public_access_block(Bucket=raw, ExpectedBucketOwner=account)["PublicAccessBlockConfiguration"]
    if got != PUBLIC_ACCESS_BLOCK:
        raise SystemExit(f"s3://{raw} のパブリックアクセスのブロックが揃わない: {got}")

    profile = write_profile(arn, raw)
    print(f"{profile.relative_to(ROOT)} を書いた。次は ./scripts/migrate.sh s3tables")


def empty_raw(s3, raw: str, account: str) -> bool:
    """raw バケットを、古い版と削除マーカーまで空にして消す。バケットがなければ False。"""
    try:
        s3.head_bucket(Bucket=raw, ExpectedBucketOwner=account)
    except ClientError as e:
        if _missing(e):
            return False
        raise
    for page in s3.get_paginator("list_object_versions").paginate(Bucket=raw, ExpectedBucketOwner=account):
        objs = [{"Key": v["Key"], "VersionId": v["VersionId"]} for v in page.get("Versions", [])]
        objs += [{"Key": m["Key"], "VersionId": m["VersionId"]} for m in page.get("DeleteMarkers", [])]
        for i in range(0, len(objs), 1000):
            r = s3.delete_objects(Bucket=raw, ExpectedBucketOwner=account, Delete={"Objects": objs[i : i + 1000]})
            if r.get("Errors"):
                raise SystemExit(f"s3://{raw} を空にできない: {r['Errors'][:3]}")
    s3.delete_bucket(Bucket=raw, ExpectedBucketOwner=account)
    return True


def teardown(region: str, name: str, account: str) -> None:
    s3t = boto3.client("s3tables", region_name=region)
    s3 = boto3.client("s3", region_name=region)
    # 先に raw を消す。消せなければテーブルバケットには触らずに止まる (元ファイルがあれば作り直せるので)
    raw = f"{name}-raw-{account}"
    if empty_raw(s3, raw, account):
        print(f"raw バケットを消した: s3://{raw}")
    arn = find_table_bucket(s3t, name)
    if arn:
        for page in s3t.get_paginator("list_tables").paginate(tableBucketARN=arn):
            for t in page["tables"]:
                ns = t["namespace"][0]
                s3t.delete_table(tableBucketARN=arn, namespace=ns, name=t["name"])
                print(f"テーブルを消した: {ns}.{t['name']}")
        for page in s3t.get_paginator("list_namespaces").paginate(tableBucketARN=arn):
            for n in page["namespaces"]:
                s3t.delete_namespace(tableBucketARN=arn, namespace=n["namespace"][0])
        s3t.delete_table_bucket(tableBucketARN=arn)
        print(f"テーブルバケットを消した: {arn}")


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--region", required=True)
    p.add_argument("--name", default="pdp", help="テーブルバケットの名前 (小文字、数字、ハイフン)")
    p.add_argument("--teardown", action="store_true")
    a = p.parse_args()
    account = boto3.client("sts", region_name=a.region).get_caller_identity()["Account"]
    (teardown if a.teardown else setup)(a.region, a.name, account)
    return 0


if __name__ == "__main__":
    sys.exit(main())

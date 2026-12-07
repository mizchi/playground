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

ROOT = pathlib.Path(__file__).resolve().parent.parent.parent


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
        s3.head_bucket(Bucket=raw)
        print(f"raw バケットはある: s3://{raw}")
    except s3.exceptions.ClientError:
        kwargs = {} if region == "us-east-1" else {"CreateBucketConfiguration": {"LocationConstraint": region}}
        s3.create_bucket(Bucket=raw, **kwargs)
        s3.put_public_access_block(
            Bucket=raw,
            PublicAccessBlockConfiguration={
                "BlockPublicAcls": True,
                "IgnorePublicAcls": True,
                "BlockPublicPolicy": True,
                "RestrictPublicBuckets": True,
            },
        )
        print(f"raw バケットを作った: s3://{raw}")

    profile = ROOT / "profiles" / "s3tables.env"
    profile.write_text(f"PDP_BACKEND=s3tables\nPDP_S3TABLES_ARN={arn}\nPDP_RAW=s3://{raw}\n")
    print(f"{profile.relative_to(ROOT)} を書いた。次は ./scripts/migrate.sh s3tables")


def teardown(region: str, name: str, account: str) -> None:
    s3t = boto3.client("s3tables", region_name=region)
    s3 = boto3.client("s3", region_name=region)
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
    raw = f"{name}-raw-{account}"
    try:
        for page in s3.get_paginator("list_objects_v2").paginate(Bucket=raw):
            for o in page.get("Contents", []):
                s3.delete_object(Bucket=raw, Key=o["Key"])
        s3.delete_bucket(Bucket=raw)
        print(f"raw バケットを消した: s3://{raw}")
    except s3.exceptions.NoSuchBucket:
        pass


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

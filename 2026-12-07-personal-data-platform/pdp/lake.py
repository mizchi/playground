"""State (データとテーブルのメタデータ) への入口。どこに置くか (backend) は、このファイルだけが知っている。

| backend    | カタログ                              | データ                         | 元ファイル (raw)       |
|------------|---------------------------------------|--------------------------------|------------------------|
| `local`    | PyIceberg の SQLite カタログ          | `warehouse/`                   | `inbox/`               |
| `rest`     | Iceberg REST (認証なし)               | S3 互換 (RustFS など)          | `PDP_RAW` (s3://...)   |
| `s3tables` | S3 Tables の Iceberg REST (SigV4)     | テーブルバケット               | `PDP_RAW` (s3://...)   |
| `basin`    | Cloudflare Basin Catalog (旧 R2 Data Catalog、API トークン) | R2 | `PDP_RAW` (r2://...) |

設定は環境変数 `PDP_*`。`PDP_PROFILE=<name>` なら `profiles/<name>.env` を先に読む (既にある環境変数が勝つ)。
profile には秘密を書かない。鍵は環境変数か、AWS なら通常の認証情報 (AWS_PROFILE など) から渡す。
ほかのコードはテーブル名 (`finance.transactions`) しか知らない。
"""

import datetime as dt
import os
import pathlib
from dataclasses import dataclass, field

import duckdb
from pyiceberg.catalog import load_catalog

ROOT = pathlib.Path(__file__).resolve().parent.parent
WAREHOUSE = ROOT / "warehouse"


def _load_profile() -> None:
    name = os.environ.get("PDP_PROFILE")
    if not name:
        return
    for line in (ROOT / "profiles" / f"{name}.env").read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip())


def _env(key: str, default: str | None = None) -> str:
    value = os.environ.get(key, default)
    if value is None:
        raise KeyError(f"環境変数 {key} がない (PDP_BACKEND={os.environ.get('PDP_BACKEND', 'local')})")
    return value


def _q(value: str) -> str:
    """SQL の文字列リテラルにする。"""
    return "'" + value.replace("'", "''") + "'"


@dataclass
class Backend:
    name: str
    catalog_props: dict
    duck_setup: list[str]  # DuckDB で最初に流す文 (拡張、secret、ATTACH)
    raw_root: str  # pipelines の `-- source:` (inbox/...) の前に付ける場所
    attached: bool  # True ならテーブルは lake.<ns>.<table> (ATTACH)、False なら iceberg_scan
    sandbox_allow: list[str] = field(default_factory=list)  # sandbox でも触れてよい場所 (テーブルの場所は自動で足す)
    raw_s3: dict | None = None  # raw_root がオブジェクトストレージのとき、boto3.client("s3", **raw_s3) で書き込む

    def describe(self) -> dict:
        """秘密を伏せた設定。"""
        props = {
            k: ("***" if any(s in k.upper() for s in ("SECRET", "TOKEN")) else v) for k, v in self.catalog_props.items()
        }
        return {"backend": self.name, "catalog": props, "raw_root": self.raw_root}


def _s3_compatible_secret(name: str, endpoint: str, key: str, secret: str, region: str) -> str:
    ssl = "true" if endpoint.startswith("https://") else "false"
    host = endpoint.removeprefix("https://").removeprefix("http://").rstrip("/")
    return (
        f"CREATE OR REPLACE SECRET {name} (TYPE s3, KEY_ID {_q(key)}, SECRET {_q(secret)}, "
        f"ENDPOINT {_q(host)}, URL_STYLE 'path', USE_SSL {ssl}, REGION {_q(region)})"
    )


BASE_EXTENSIONS = ["INSTALL iceberg", "LOAD iceberg", "INSTALL httpfs", "LOAD httpfs"]


def backend() -> Backend:
    _load_profile()
    kind = os.environ.get("PDP_BACKEND", "local")

    if kind == "local":
        return Backend(
            name="local",
            catalog_props={"type": "sql", "uri": f"sqlite:///{WAREHOUSE}/catalog.db", "warehouse": WAREHOUSE.as_uri()},
            duck_setup=["INSTALL iceberg", "LOAD iceberg"],
            raw_root=os.environ.get("PDP_RAW", str(ROOT)),
            attached=False,
        )

    if kind == "rest":
        # 認証なしの Iceberg REST カタログ + S3 互換ストレージ。scripts/emulator/ の RustFS で試す
        uri = _env("PDP_REST_URI")
        endpoint, region = _env("PDP_S3_ENDPOINT"), _env("PDP_S3_REGION", "us-east-1")
        key, secret = _env("PDP_S3_ACCESS_KEY"), _env("PDP_S3_SECRET_KEY")
        warehouse = os.environ.get("PDP_REST_WAREHOUSE", "")
        props = {
            "type": "rest",
            "uri": uri,
            "s3.endpoint": endpoint,
            "s3.access-key-id": key,
            "s3.secret-access-key": secret,
            "s3.path-style-access": "true",
            "s3.region": region,
        }
        if warehouse:
            props["warehouse"] = warehouse
        return Backend(
            name="rest",
            catalog_props=props,
            duck_setup=BASE_EXTENSIONS
            + [
                _s3_compatible_secret("s3", endpoint, key, secret, region),
                f"ATTACH {_q(warehouse)} AS lake (TYPE iceberg, ENDPOINT {_q(uri)}, AUTHORIZATION_TYPE 'none')",
            ],
            raw_root=os.environ.get("PDP_RAW", str(ROOT)),
            attached=True,
            sandbox_allow=[uri.rstrip("/") + "/"],
            raw_s3={
                "endpoint_url": endpoint,
                "aws_access_key_id": key,
                "aws_secret_access_key": secret,
                "region_name": region,
            },
        )

    if kind == "s3tables":
        # 認証は AWS の通常の認証情報 (環境変数、AWS_PROFILE、SSO など)。PyIceberg は SigV4 で、DuckDB は credential_chain で
        arn = _env("PDP_S3TABLES_ARN")  # arn:aws:s3tables:<region>:<account>:bucket/<name>
        region = arn.split(":")[3]
        endpoint = f"https://s3tables.{region}.amazonaws.com/iceberg"
        return Backend(
            name="s3tables",
            catalog_props={
                "type": "rest",
                "uri": endpoint,
                "warehouse": arn,
                "rest.sigv4-enabled": "true",
                "rest.signing-name": "s3tables",
                "rest.signing-region": region,
                "s3.region": region,
            },
            duck_setup=["INSTALL aws", "LOAD aws"]
            + BASE_EXTENSIONS
            + [
                f"CREATE OR REPLACE SECRET s3 (TYPE s3, PROVIDER credential_chain, REGION {_q(region)})",
                f"ATTACH {_q(arn)} AS lake (TYPE iceberg, ENDPOINT_TYPE s3_tables)",
            ],
            raw_root=os.environ.get("PDP_RAW", str(ROOT)),
            attached=True,
            sandbox_allow=[f"https://s3tables.{region}.amazonaws.com/"],
            raw_s3={"region_name": region},  # 元ファイルはふつうの S3 バケット (テーブルバケットには置けない)
        )

    if kind == "basin":
        # Cloudflare Basin Catalog (旧 R2 Data Catalog)。データは R2。
        # カタログは API トークンで認証し、データファイルの読み書きもそのトークンだけで済む (S3 API の鍵は要らない)。
        # URI と warehouse は `wrangler basin catalog enable <bucket>` の出力をそのまま使う
        uri, warehouse = _env("PDP_BASIN_CATALOG_URI"), _env("PDP_BASIN_WAREHOUSE")
        token = _env("PDP_BASIN_TOKEN")
        account = os.environ.get("PDP_R2_ACCOUNT_ID", "")
        setup = BASE_EXTENSIONS + [
            f"CREATE OR REPLACE SECRET basin (TYPE iceberg, TOKEN {_q(token)})",
            f"ATTACH {_q(warehouse)} AS lake (TYPE iceberg, ENDPOINT {_q(uri)})",
        ]
        if os.environ.get("PDP_R2_ACCESS_KEY"):
            # 元ファイル (r2://<bucket>/inbox/...) を読むための R2 の S3 API の鍵。テーブルには要らない
            setup.append(
                f"CREATE OR REPLACE SECRET r2 (TYPE r2, KEY_ID {_q(_env('PDP_R2_ACCESS_KEY'))}, "
                f"SECRET {_q(_env('PDP_R2_SECRET_KEY'))}, ACCOUNT_ID {_q(_env('PDP_R2_ACCOUNT_ID'))})"
            )
        return Backend(
            name="basin",
            catalog_props={"type": "rest", "uri": uri, "warehouse": warehouse, "token": token},
            duck_setup=setup,
            raw_root=os.environ.get("PDP_RAW", str(ROOT)),
            attached=True,
            sandbox_allow=[uri.rstrip("/") + "/"],
            raw_s3={
                "endpoint_url": f"https://{account}.r2.cloudflarestorage.com",
                "aws_access_key_id": os.environ.get("PDP_R2_ACCESS_KEY"),
                "aws_secret_access_key": os.environ.get("PDP_R2_SECRET_KEY"),
                "region_name": "auto",
            }
            if account
            else None,
        )

    raise ValueError(f"PDP_BACKEND は local / rest / s3tables / basin: {kind}")


def catalog(b: Backend | None = None):
    b = b or backend()
    if b.name == "local":
        WAREHOUSE.mkdir(exist_ok=True)
    return load_catalog(b.name, **b.catalog_props)


def table_names(cat) -> list[str]:
    names = []
    for (ns,) in cat.list_namespaces():
        names += [".".join(ident) for ident in cat.list_tables(ns)]
    return sorted(names)


def duck(b: Backend | None = None) -> duckdb.DuckDBPyConnection:
    """拡張と secret (と ATTACH) を済ませた DuckDB 接続。"""
    b = b or backend()
    con = duckdb.connect()
    for stmt in b.duck_setup:
        con.execute(stmt)
    return con


def engine(cat=None, b: Backend | None = None) -> duckdb.DuckDBPyConnection:
    """カタログにあるテーブルを、`namespace.table` の名前で引ける DuckDB 接続を返す。"""
    b = b or backend()
    cat = cat or catalog(b)
    con = duck(b)
    for name in table_names(cat):
        ns, tbl = name.split(".")
        if b.attached:
            src = f'lake."{ns}"."{tbl}"'
        else:
            src = f"iceberg_scan({_q(cat.load_table(name).metadata_location.removeprefix('file://'))})"
        con.execute(f'CREATE SCHEMA IF NOT EXISTS "{ns}"')
        con.execute(f'CREATE VIEW "{ns}"."{tbl}" AS SELECT * FROM {src}')
    return con


def lock_down(con: duckdb.DuckDBPyConnection, cat=None, b: Backend | None = None) -> None:
    """テーブルの置き場所 (とカタログ) 以外のファイルとネットワークに触れず、設定も変えられないようにする。

    エージェントに SQL を書かせる接続は、VIEW を作り終えてからこれを呼ぶ。元ファイル (raw) にも触れない。
    """
    b = b or backend()
    cat = cat or catalog(b)
    allowed = list(b.sandbox_allow)
    if b.name == "local":
        allowed.append(f"{WAREHOUSE}/")
    for name in table_names(cat):
        allowed.append(cat.load_table(name).location().removeprefix("file://").rstrip("/") + "/")
    con.execute(f"SET allowed_directories = [{', '.join(_q(a) for a in sorted(set(allowed)))}]")
    con.execute("SET enable_external_access = false")
    con.execute("SET lock_configuration = true")


def push_raw(b: Backend | None = None, log=print) -> int:
    """ローカルの inbox/ を、backend の raw_root (s3://<bucket> か r2://<bucket>) の inbox/ に上げる。

    中身が同じ (ETag = MD5) ものは上げない。移行のとき、元ファイルを先に移しておけば、取り込みをやり直すだけで済む。
    """
    import hashlib

    import boto3

    b = b or backend()
    if "://" not in b.raw_root or not b.raw_s3:
        raise ValueError(f"raw_root がオブジェクトストレージではない: {b.raw_root} (PDP_RAW=s3://<bucket> を設定する)")
    bucket, _, prefix = b.raw_root.split("://", 1)[1].partition("/")
    s3 = boto3.client("s3", **b.raw_s3)
    pushed = 0
    for f in sorted((ROOT / "inbox").glob("*")):
        key = "/".join(x for x in (prefix.strip("/"), "inbox", f.name) if x)
        body = f.read_bytes()
        try:
            etag = s3.head_object(Bucket=bucket, Key=key)["ETag"].strip('"')
        except s3.exceptions.ClientError:
            etag = None
        if etag == hashlib.md5(body).hexdigest():
            continue
        s3.put_object(Bucket=bucket, Key=key, Body=body)
        log(f"{f.name} -> {b.raw_root.rstrip('/')}/inbox/{f.name}")
        pushed += 1
    return pushed


def run_select(con: duckdb.DuckDBPyConnection, sql: str):
    """SELECT 文を 1 つだけ実行する。それ以外 (COPY, ATTACH, SET, 複数文など) は拒否する。"""
    stmts = con.extract_statements(sql)
    if len(stmts) != 1 or stmts[0].type != duckdb.StatementType.SELECT:
        raise ValueError("SELECT 文を 1 つだけ渡してください")
    return con.sql(sql)


def table_info(cat, name: str) -> dict:
    t = cat.load_table(name)
    snap = t.current_snapshot()
    summary = snap.summary if snap else None
    return {
        "name": name,
        "location": t.location(),
        "snapshots": len(t.snapshots()),
        "rows": int(summary["total-records"]) if summary else 0,
        "last_updated": dt.datetime.fromtimestamp(snap.timestamp_ms / 1000).isoformat(timespec="seconds")
        if snap
        else None,
        "last_source": summary.get("pdp.source_file") if summary else None,
        "columns": [{"name": f.name, "type": str(f.field_type), "doc": f.doc} for f in t.schema().fields],
        "properties": dict(t.properties),
    }

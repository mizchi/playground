"""State (データとテーブルのメタデータ) への入口。

ローカルでは PyIceberg の SQLite カタログと、ファイルの warehouse を使う。
S3 に移すときは、catalog() を REST カタログ (S3 Tables など) に、engine() の VIEW を ATTACH に差し替える
(DESIGN.md の「S3 に移すとき」)。それ以外のコードは、テーブル名 (namespace.table) しか知らない。
"""

import datetime as dt
import pathlib

import duckdb
from pyiceberg.catalog.sql import SqlCatalog

ROOT = pathlib.Path(__file__).resolve().parent.parent
WAREHOUSE = ROOT / "warehouse"


def catalog() -> SqlCatalog:
    WAREHOUSE.mkdir(exist_ok=True)
    return SqlCatalog(
        "local",
        uri=f"sqlite:///{WAREHOUSE}/catalog.db",
        warehouse=WAREHOUSE.as_uri(),
    )


def table_names(cat) -> list[str]:
    names = []
    for (ns,) in cat.list_namespaces():
        names += [".".join(ident) for ident in cat.list_tables(ns)]
    return sorted(names)


def engine(cat=None) -> duckdb.DuckDBPyConnection:
    """カタログにあるテーブルを、`namespace.table` の名前で引ける DuckDB 接続を返す。"""
    cat = cat or catalog()
    con = duckdb.connect()
    con.execute("INSTALL iceberg")
    con.execute("LOAD iceberg")
    for name in table_names(cat):
        ns, tbl = name.split(".")
        location = cat.load_table(name).metadata_location.removeprefix("file://")
        con.execute(f'CREATE SCHEMA IF NOT EXISTS "{ns}"')
        con.execute(f'CREATE VIEW "{ns}"."{tbl}" AS SELECT * FROM iceberg_scan(\'{location}\')')
    return con


def lock_down(con: duckdb.DuckDBPyConnection) -> None:
    """warehouse 以外のファイルとネットワークに触れず、設定も変えられないようにする。

    エージェントに SQL を書かせる接続は、VIEW を作り終えてからこれを呼ぶ。
    """
    con.execute(f"SET allowed_directories = ['{WAREHOUSE}/']")
    con.execute("SET enable_external_access = false")
    con.execute("SET lock_configuration = true")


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

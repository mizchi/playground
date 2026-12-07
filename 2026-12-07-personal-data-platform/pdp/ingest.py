"""inbox/ のエクスポートを、pipelines/<namespace>.<table>.sql で整えて Iceberg に追記する。

元ファイルの場所は backend の raw_root (ローカルの inbox/ か、s3:// / r2:// の inbox/)。
一覧とハッシュも DuckDB で取るので、ローカルでもオブジェクトストレージでも同じコードで動く。

- 1 ファイル = 1 スナップショット。スナップショットの summary に、元ファイルとパイプラインのハッシュを残す
- 行ごとに `_source_file` を付ける。どの行がどのファイルから来たかを、どのエンジンからでも追える
- 同じファイル (同じハッシュ) は二度入れない。同じ名前で中身が変わったファイルは、その分を置き換える
"""

import hashlib

from pyiceberg.expressions import EqualTo

from .lake import ROOT, backend, catalog, duck


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _header(sql: str, key: str) -> str | None:
    for line in sql.splitlines():
        if line.startswith(f"-- {key}:"):
            return line.split(":", 1)[1].strip()
    return None


def ingest(log=print) -> int:
    b = backend()
    cat = catalog(b)
    con = duck(b)
    added = 0
    for pipeline in sorted((ROOT / "pipelines").glob("*.sql")):
        name = pipeline.stem
        ns = name.split(".")[0]
        sql = pipeline.read_text()
        source_glob = _header(sql, "source")
        if not source_glob:
            log(f"skip {pipeline.name}: '-- source:' がない")
            continue
        cat.create_namespace_if_not_exists(ns)
        table = cat.load_table(name) if cat.table_exists(name) else None
        seen = {}
        if table:
            for s in table.snapshots():
                if s.summary and "pdp.source_file" in s.summary:
                    seen[s.summary["pdp.source_file"]] = s.summary["pdp.source_sha256"]

        files = con.sql(
            "SELECT filename, sha256(content) FROM read_blob($pattern) ORDER BY filename",
            params={"pattern": f"{b.raw_root.rstrip('/')}/{source_glob}"},
        ).fetchall()
        for path, sha in files:
            fname = path.rsplit("/", 1)[-1]
            if seen.get(fname) == sha:
                continue
            data = con.sql(
                f"SELECT *, $source_name AS _source_file FROM ({sql.rstrip().rstrip(';')})",
                params={"source_file": path, "source_name": fname},
            ).to_arrow_table()
            if table is None:
                table = cat.create_table(name, schema=data.schema)
            props = {
                "pdp.source_file": fname,
                "pdp.source_sha256": sha,
                "pdp.pipeline": f"pipelines/{pipeline.name}",
                "pdp.pipeline_sha256": _sha256(sql.encode()),
            }
            if fname in seen:
                table.overwrite(data, overwrite_filter=EqualTo("_source_file", fname), snapshot_properties=props)
                log(f"{name}: {fname} を置き換え ({data.num_rows} 行)")
            else:
                table.append(data, snapshot_properties=props)
                log(f"{name}: {fname} を追記 ({data.num_rows} 行)")
            seen[fname] = sha
            added += 1
    return added

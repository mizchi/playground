"""inbox/ のエクスポートを、pipelines/<namespace>.<table>.sql で整えて Iceberg に追記する。

元ファイルの場所は backend の raw_root (ローカルの inbox/ か、s3:// / r2:// の inbox/)。
一覧とハッシュも DuckDB で取るので、ローカルでもオブジェクトストレージでも同じコードで動く。

- 1 ファイル = 1 スナップショット。スナップショットの summary に、元ファイルとパイプラインのハッシュを残す
- 行ごとに `_source_file` を付ける。どの行がどのファイルから来たかを、どのエンジンからでも追える
- 同じファイル (同じハッシュ) は二度入れない。同じ名前で中身が変わったファイルは、その分を置き換える
- 入れる前に検査する (check)。主キーの重複、ほかのファイルとの主キーの重なり、列がまるごと NULL になった、は止める
- 間違えて入れたファイルは forget で外す。外したことも summary に残り、同じ中身なら二度と入らない
- パイプラインを直したら、古いパイプラインで入った分を `--reprocess` で入れ直す
- 1 つのファイルが失敗しても、ほかのファイルは進める
"""

import fnmatch
import hashlib
import pathlib
import tempfile
from dataclasses import dataclass, field

import duckdb
import pyarrow as pa
from pyiceberg.expressions import EqualTo

from . import context
from .lake import ROOT, backend, catalog, duck, lineage, put_raw


@dataclass
class Pipeline:
    table: str
    path: pathlib.Path
    sql: str
    sha: str
    source: str  # inbox/money_*.csv
    dataset: dict | None  # context/model.yaml のデータセット (主キー、値の説明、時刻の列)


@dataclass
class Check:
    """1 ファイルを取り込む前の検査の結果。errors があれば入れない。"""

    file: str
    table: str | None = None
    rows: int = 0
    period: tuple | None = None
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def as_dict(self) -> dict:
        p = [str(x) for x in self.period] if self.period else None
        return {
            "file": self.file,
            "table": self.table,
            "rows": self.rows,
            "period": p,
            "errors": self.errors,
            "warnings": self.warnings,
        }


@dataclass
class Result:
    ingested: list[str] = field(default_factory=list)
    failed: list[tuple[str, str]] = field(default_factory=list)
    stale: dict[str, list[str]] = field(default_factory=dict)  # 古いパイプラインで入ったファイル

    def as_dict(self) -> dict:
        return {
            "ingested": self.ingested,
            "failed": [{"file": f, "error": e} for f, e in self.failed],
            "stale": self.stale,
        }


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _header(sql: str, key: str) -> str | None:
    for line in sql.splitlines():
        if line.startswith(f"-- {key}:"):
            return line.split(":", 1)[1].strip()
    return None


def pipelines(ctx: context.Context | None = None) -> list[Pipeline]:
    ctx = ctx or context.load()
    by_source = {ds["source"]: ds for ds in ctx.datasets}
    out = []
    for path in sorted((ROOT / "pipelines").glob("*.sql")):
        sql = path.read_text()
        source = _header(sql, "source")
        if source:
            out.append(Pipeline(path.stem, path, sql, _sha256(sql.encode()), source, by_source.get(path.stem)))
    return out


def file_state(t) -> tuple[dict, dict]:
    """テーブルのスナップショットから、いま入っている元ファイルと、外した元ファイルを読む。

    files: {ファイル名: {"sha": 元ファイルのハッシュ, "pipeline_sha": 入れたときのパイプラインのハッシュ}}
    forgotten: {ファイル名: 外したときの元ファイルのハッシュ}
    """
    files, forgotten = {}, {}
    if t is None:
        return files, forgotten
    for s in lineage(t):
        sm = s.summary
        if not sm:
            continue
        if sm.get("pdp.forget_file"):
            name = sm["pdp.forget_file"]
            forgotten[name] = sm.get("pdp.source_sha256")
            files.pop(name, None)
        elif sm.get("pdp.source_file"):
            name = sm["pdp.source_file"]
            files[name] = {"sha": sm.get("pdp.source_sha256"), "pipeline_sha": sm.get("pdp.pipeline_sha256")}
            forgotten.pop(name, None)
    return files, forgotten


def transform(con, p: Pipeline, path: str, fname: str) -> pa.Table:
    body = p.sql.rstrip().rstrip(";")
    return con.sql(
        f"SELECT *, $source_name AS _source_file FROM (\n{body}\n)",  # 末尾が -- コメントでも閉じ括弧を食わない
        params={"source_file": path, "source_name": fname},
    ).to_arrow_table()


def check(p: Pipeline, data: pa.Table, existing: pa.Table | None, fname: str) -> Check:
    """取り込む前の検査。existing はいまのテーブルの中身 (なければ None)。"""
    c = Check(file=fname, table=p.table, rows=data.num_rows)
    con = duckdb.connect()
    con.register("new", data)
    ds = p.dataset
    if ds is None:
        c.warnings.append(f"context/model.yaml に {p.table} のデータセットがない (pdp lint で確かめる)")
    if data.num_rows == 0:
        c.errors.append("行が 0 件")
        return c

    if ds:
        tf = next((f["name"] for f in ds["fields"] if f.get("dimension", {}).get("is_time")), None)
        if tf and tf in data.column_names:
            c.period = tuple(con.sql(f'SELECT MIN("{tf}"), MAX("{tf}") FROM new').fetchall()[0])
            if data.column(tf).null_count:
                c.errors.append(
                    f"時刻の列 {tf} が NULL の行が {data.column(tf).null_count} 行ある (日付の形式が変わっていないか)"
                )
        pk = ds.get("primary_key") or []
        if pk and all(k in data.column_names for k in pk):
            keys = ", ".join(f'"{k}"' for k in pk)
            dup = con.sql(f"SELECT COUNT(*) FROM (SELECT {keys} FROM new GROUP BY ALL HAVING COUNT(*) > 1)").fetchall()
            if dup[0][0]:
                c.errors.append(f"主キー ({', '.join(pk)}) がファイルの中で重なっている: {dup[0][0]} 件")
            if existing is not None and existing.num_rows:
                con.register("cur", existing.select(pk + ["_source_file"]))
                clash = con.sql(
                    f"SELECT cur._source_file, COUNT(*) FROM cur JOIN new USING ({keys}) "
                    f"WHERE cur._source_file <> $f GROUP BY 1 ORDER BY 1",
                    params={"f": fname},
                ).fetchall()
                for other, n in clash:
                    c.errors.append(
                        f"主キー ({', '.join(pk)}) の {n} 件が、入っている {other} の行と重なる。"
                        f"{other} の取り直しなら `pdp forget {other}` で前のファイルを外してから入れる"
                    )
        for f in ds["fields"]:
            if "values" in f and f["name"] in data.column_names:
                documented = {str(v) for v in f["values"]}
                actual = {
                    str(r[0])
                    for r in con.sql(
                        f'SELECT DISTINCT "{f["name"]}" FROM new WHERE "{f["name"]}" IS NOT NULL'
                    ).fetchall()
                }
                if actual - documented:
                    c.warnings.append(
                        f"{f['name']}: context にない値 {', '.join(sorted(actual - documented))} (context/model.yaml に説明を足す)"
                    )

    # 列ごとの NULL の割合を、これまでのデータと比べる。形式が変わって変換が黙って NULL を返すのを見つける
    for col in data.column_names:
        if col.startswith("_"):
            continue
        new_null = data.column(col).null_count / data.num_rows
        if existing is None or col not in existing.column_names or not existing.num_rows:
            if new_null == 1:
                c.errors.append(f"{col}: 全部 NULL")
            continue
        old_null = existing.column(col).null_count / existing.num_rows
        if new_null == 1 and old_null < 1:
            c.errors.append(
                f"{col}: 全部 NULL になった (これまでは {old_null:.0%})。元ファイルの形式が変わっていないか"
            )
        elif old_null == 0 and new_null > 0:
            c.warnings.append(f"{col}: NULL が {data.column(col).null_count} 行ある (これまでは 0 行)")
        elif data.num_rows >= 10 and new_null - old_null >= 0.3:
            c.warnings.append(f"{col}: NULL が {new_null:.0%} (これまでは {old_null:.0%})")
    return c


def _pipeline_for(name: str, ps: list[Pipeline]) -> Pipeline | None:
    for p in ps:
        if fnmatch.fnmatch(f"inbox/{name}", p.source):
            return p
    return None


def _first_line(e: Exception) -> str:
    return str(e).strip().splitlines()[0] if str(e).strip() else type(e).__name__


def check_upload(name: str, body: bytes, store: bool = False) -> dict:
    """アップロードされた元ファイルを、raw に置く前に検査する。store なら、エラーがなければ raw に置く。

    置くかどうかを決めるのはここ。取り込み (ingest) は cron が後でやる。
    """
    b = backend()
    ps = pipelines()
    p = _pipeline_for(name, ps)
    if p is None:
        return {
            "file": name,
            "errors": [f"どのパイプラインの '-- source:' にも当たらない ({', '.join(x.source for x in ps)})"],
            "stored": None,
        }
    cat = catalog(b)
    t = cat.load_table(p.table) if cat.table_exists(p.table) else None
    files, _ = file_state(t)
    with tempfile.TemporaryDirectory() as d:
        path = pathlib.Path(d) / name
        path.write_bytes(body)
        try:
            data = transform(duckdb.connect(), p, str(path), name)
        except duckdb.Error as e:
            c = Check(file=name, table=p.table, errors=[f"{p.path.name} で変換できない: {_first_line(e)}"])
            return {**c.as_dict(), "stored": None}
    c = check(p, data, t.scan().to_arrow() if t else None, name)
    if name in files and files[name]["sha"] == _sha256(body):
        c.warnings.append("同じ中身のファイルがもう入っている (取り込んでも何も変わらない)")
    elif name in files:
        c.warnings.append(f"同じ名前のファイルが入っている。取り込むと {name} の行を置き換える")
    out = {**c.as_dict(), "stored": None}
    if store and not c.errors:
        out["stored"] = put_raw(name, body, b)
    return out


def ingest(log=print, reprocess: bool = False) -> Result:
    b = backend()
    cat = catalog(b)
    con = duck(b)
    result = Result()
    for p in pipelines():
        ns = p.table.split(".")[0]
        cat.create_namespace_if_not_exists(ns)
        t = cat.load_table(p.table) if cat.table_exists(p.table) else None
        files, forgotten = file_state(t)
        existing = t.scan().to_arrow() if t else None

        raw = con.sql(
            "SELECT filename, sha256(content) FROM read_blob($pattern) ORDER BY filename",
            params={"pattern": f"{b.raw_root.rstrip('/')}/{p.source}"},
        ).fetchall()
        for path, sha in raw:
            fname = path.rsplit("/", 1)[-1]
            st = files.get(fname)
            if st and st["sha"] == sha and (st["pipeline_sha"] == p.sha or not reprocess):
                continue
            if not st and forgotten.get(fname) == sha:
                continue  # forget で外したファイル。中身が変われば入れる
            try:
                data = transform(con, p, path, fname)
                c = check(p, data, existing, fname)
            except duckdb.Error as e:
                result.failed.append((fname, f"{p.path.name} で変換できない: {_first_line(e)}"))
                log(f"{p.table}: {fname} を入れなかった: {result.failed[-1][1]}")
                continue
            if c.errors:
                result.failed.append((fname, " / ".join(c.errors)))
                log(f"{p.table}: {fname} を入れなかった: {result.failed[-1][1]}")
                continue
            for w in c.warnings:
                log(f"{p.table}: {fname}: 注意: {w}")

            props = {
                "pdp.source_file": fname,
                "pdp.source_sha256": sha,
                "pdp.pipeline": f"pipelines/{p.path.name}",
                "pdp.pipeline_sha256": p.sha,
            }
            if t is None:
                t = cat.create_table(p.table, schema=data.schema)
                if b.on_create_table:
                    b.on_create_table(p.table)
            if st:
                props["pdp.reason"] = "reprocess" if st["sha"] == sha else "replace"
                t.overwrite(data, overwrite_filter=EqualTo("_source_file", fname), snapshot_properties=props)
                how = "入れ直し (パイプラインが変わった)" if st["sha"] == sha else "置き換え"
                log(f"{p.table}: {fname} を{how} ({data.num_rows} 行)")
            else:
                t.append(data, snapshot_properties=props)
                log(f"{p.table}: {fname} を追記 ({data.num_rows} 行)")
            files[fname] = {"sha": sha, "pipeline_sha": p.sha}
            existing = t.scan().to_arrow()
            result.ingested.append(fname)

        stale = sorted(f for f, s in files.items() if s["pipeline_sha"] != p.sha)
        if stale:
            result.stale[p.table] = stale
            log(
                f"{p.table}: {len(stale)} ファイルが、いまの {p.path.name} と違う版で入っている (直したのなら --reprocess で入れ直す)"
            )
    return result


def forget(fname: str, log=print) -> int:
    """入れた元ファイルの行を、テーブルから外す。外したことはスナップショットに残る (同じ中身なら二度と入らない)。"""
    b = backend()
    cat = catalog(b)
    for p in pipelines():
        if not cat.table_exists(p.table):
            continue
        t = cat.load_table(p.table)
        files, _ = file_state(t)
        if fname not in files:
            continue
        n = t.scan(row_filter=EqualTo("_source_file", fname)).to_arrow().num_rows
        t.delete(
            EqualTo("_source_file", fname),
            snapshot_properties={"pdp.forget_file": fname, "pdp.source_sha256": files[fname]["sha"]},
        )
        log(f"{p.table}: {fname} の {n} 行を外した")
        return n
    raise KeyError(f"{fname} はどのテーブルにも入っていない")

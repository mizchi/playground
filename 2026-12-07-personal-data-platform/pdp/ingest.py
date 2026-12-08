"""inbox/ のエクスポートを、pipelines/<namespace>.<table>.sql で整えて Iceberg に追記する。

元ファイルの場所は backend の raw_root (ローカルの inbox/ か、s3:// / r2:// の inbox/)。
一覧とハッシュも DuckDB で取るので、ローカルでもオブジェクトストレージでも同じコードで動く。

- 1 ファイル = 1 スナップショット。スナップショットの summary に、元ファイルとパイプラインのハッシュを残す
- 入っている元ファイルと外した元ファイルの台帳は、テーブルのプロパティ (pdp.files、pdp.forgotten) にも、
  書き込みと同じコミットで残す。古いスナップショットが消されても (S3 Tables は既定で 5 日) 台帳は残るので、
  同じファイルを二度入れたり、外したファイルを入れ直したりしない
- 行ごとに `_source_file` を付ける。どの行がどのファイルから来たかを、どのエンジンからでも追える
- 同じファイル (同じハッシュ) は二度入れない。同じ名前で中身が変わったファイルは、その分を置き換える
- 入れる前に検査する (check)。主キーの重複、ほかのファイルとの主キーの重なり、列がまるごと NULL になった、は止める
- 間違えて入れたファイルは forget で外す。外したことも台帳に残り、同じ中身なら二度と入らない
- パイプラインを直したら、古いパイプラインで入った分を `--reprocess` で入れ直す
- 1 つのファイルが失敗しても、ほかのファイルは進める
- 書き込みが同時に走ったら、後の方は失敗にして、次の取り込みで確かめ直す。PyIceberg の自動のやり直しは切る
  (commit.retry.num-retries=0)。やり直しはスナップショットだけを作り直し、台帳は前に計算した値のまま書くので、
  先に入ったファイルを台帳から消してしまう。検査も、ぶつかった相手の行を見ないまま通ってしまう
"""

import fnmatch
import hashlib
import json
import pathlib
import tempfile
from dataclasses import dataclass, field

import duckdb
import pyarrow as pa
from pyiceberg.exceptions import CommitFailedException
from pyiceberg.expressions import EqualTo
from pyiceberg.table.update import AssertRefSnapshotId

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


LEDGER, FORGOTTEN = "pdp.files", "pdp.forgotten"  # テーブルのプロパティ (台帳)
NO_RETRY = {"commit.retry.num-retries": "0"}  # ぶつかったら自動でやり直さない (モジュールの説明)


def _prepare(cat, name: str):
    """テーブルを読み、書く前の設定を揃える: NO_RETRY (モジュールの説明) と台帳。

    台帳より前に作ったテーブルは、ここでスナップショットの系譜から台帳を作って書く。入れるファイルがない回が続いても、
    古いスナップショットが手入れで消える前に台帳ができるように。系譜から作った台帳は、系譜を読んだときの main の上で
    だけ書く (あいだに入った書き込みの台帳を、古い系譜で上書きしない)。ぶつかったら読み直してやり直し、
    3 回ぶつかったら CommitFailedException を投げる。プロパティだけの書き込みは、PyIceberg もやり直さない。
    """
    for attempt in range(3):
        t = cat.load_table(name)
        has_ledger = LEDGER in t.properties
        if has_ledger and all(t.properties.get(k) == v for k, v in NO_RETRY.items()):
            return t
        snap = t.current_snapshot()
        try:
            with t.transaction() as tx:
                tx.set_properties(NO_RETRY if has_ledger else _ledger(*file_state(t)))
                if not has_ledger:
                    # PyIceberg 0.12 には条件だけを足す公開の書き方がないので、内部の _stage で足す
                    tx._stage((), (AssertRefSnapshotId(snapshot_id=snap.snapshot_id if snap else None, ref="main"),))
            return t
        except CommitFailedException:
            if attempt == 2:
                raise
    raise AssertionError("ここには来ない")


def file_state(t) -> tuple[dict, dict]:
    """いま入っている元ファイルと、外した元ファイルを読む。

    files: {ファイル名: {"sha": 元ファイルのハッシュ, "pipeline_sha": 入れたときのパイプラインのハッシュ}}
    forgotten: {ファイル名: 外したときの元ファイルのハッシュ}

    台帳 (テーブルのプロパティ) があればそれを読む。台帳より前に作ったテーブルは、スナップショットの系譜から読む
    (pdp ingest と forget が、書く前に _prepare で系譜から台帳を作る)。
    """
    files, forgotten = {}, {}
    if t is None:
        return files, forgotten
    if LEDGER in t.properties:
        files = {k: {"sha": v[0], "pipeline_sha": v[1]} for k, v in json.loads(t.properties[LEDGER]).items()}
        return files, json.loads(t.properties.get(FORGOTTEN, "{}"))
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
        if missing := [k for k in pk if k not in data.column_names]:
            c.errors.append(f"主キーの列 {', '.join(missing)} がない")
        elif pk:
            keys = ", ".join(f'"{k}"' for k in pk)
            null_keys = con.sql(f"SELECT COUNT(*) FROM new WHERE {' OR '.join(f'"{k}" IS NULL' for k in pk)}")
            if n := null_keys.fetchall()[0][0]:
                c.errors.append(f"主キー ({', '.join(pk)}) が NULL の行が {n} 行ある")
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


def _skip(st: dict | None, forgotten_sha: str | None, sha: str, pipeline_sha: str, reprocess: bool) -> bool:
    """取り込まなくてよいファイルか。st は台帳の記録、forgotten_sha は forget で外したときの中身のハッシュ。"""
    if st and st["sha"] == sha and (st["pipeline_sha"] == pipeline_sha or not reprocess):
        return True  # 入っている。パイプラインが変わっていても、--reprocess でなければそのまま
    return not st and forgotten_sha == sha  # forget で外したファイル。中身が変われば入れる


def ingest(log=print, reprocess: bool = False) -> Result:
    b = backend()
    cat = catalog(b)
    con = duck(b)
    result = Result()
    for p in pipelines():
        ns = p.table.split(".")[0]
        cat.create_namespace_if_not_exists(ns)
        try:
            t = _prepare(cat, p.table) if cat.table_exists(p.table) else None
        except CommitFailedException as e:  # 設定を書くたびに、ほかの書き込みが先に入った。このテーブルは次の回に
            result.failed.append(
                (p.table, f"ほかの書き込みとぶつかり続けた (次の pdp ingest で確かめ直す): {_first_line(e)}")
            )
            log(f"{p.table}: 取り込まなかった: {result.failed[-1][1]}")
            continue
        files, forgotten = file_state(t)
        existing = t.scan().to_arrow() if t else None

        raw = con.sql(
            "SELECT filename, sha256(content) FROM read_blob($pattern) ORDER BY filename",
            params={"pattern": f"{b.raw_root.rstrip('/')}/{p.source}"},
        ).fetchall()

        for path, listed_sha in raw:
            fname = path.rsplit("/", 1)[-1]
            st = files.get(fname)
            if _skip(st, forgotten.get(fname), listed_sha, p.sha, reprocess):
                continue
            # 入れるファイルは中身を 1 回だけ読み、そのハッシュと、その中身の写しから作った行を使う
            # (一覧を取ってから変換するまでに push-raw で置き換わっても、ハッシュと行が食い違わない)
            try:
                rows = con.sql(
                    "SELECT content FROM read_blob($path) WHERE filename = $path", params={"path": path}
                ).fetchall()
            except duckdb.Error as e:  # 一覧を取ったあとで読めなくなった。ほかのファイルは進める
                result.failed.append((fname, f"読めない: {_first_line(e)}"))
                log(f"{p.table}: {fname} を入れなかった: {result.failed[-1][1]}")
                continue
            if not rows:
                continue  # 一覧を取ったあとで消えた
            body = rows[0][0]
            sha = _sha256(body)
            if sha != listed_sha and _skip(st, forgotten.get(fname), sha, p.sha, reprocess):
                continue
            try:
                with tempfile.TemporaryDirectory() as d:
                    local = pathlib.Path(d) / fname
                    local.write_bytes(body)
                    data = transform(con, p, str(local), fname)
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
                t = cat.create_table(p.table, schema=data.schema, properties=NO_RETRY)
            if b.on_create_table and t.current_snapshot() is None:
                # まだ何も書いていないテーブル。作った直後に設定が失敗していても、最初の書き込みの前にやり直す
                b.on_create_table(p.table)
            if st:
                props["pdp.reason"] = "reprocess" if st["sha"] == sha else "replace"
            new_files = {**files, fname: {"sha": sha, "pipeline_sha": p.sha}}
            new_forgotten = {k: v for k, v in forgotten.items() if k != fname}
            try:
                with t.transaction() as tx:
                    if st:
                        tx.overwrite(data, overwrite_filter=EqualTo("_source_file", fname), snapshot_properties=props)
                    else:
                        tx.append(data, snapshot_properties=props)
                    tx.set_properties(_ledger(new_files, new_forgotten))
            except ValueError as e:  # 書く前に断られた (スキーマが合わないなど)。テーブルは変わっていない
                result.failed.append((fname, f"書けない: {_first_line(e)}"))
                log(f"{p.table}: {fname} を入れなかった: {result.failed[-1][1]}")
                continue
            except CommitFailedException as e:  # ほかの書き込みが先に入った。書いていないので、読み直して次のファイルへ
                result.failed.append(
                    (fname, f"ほかの書き込みとぶつかった (次の pdp ingest で確かめ直す): {_first_line(e)}")
                )
                log(f"{p.table}: {fname} を入れなかった: {result.failed[-1][1]}")
                t = cat.load_table(p.table)
                files, forgotten = file_state(t)
                existing = t.scan().to_arrow()
                continue
            if st:
                how = "入れ直し (パイプラインが変わった)" if st["sha"] == sha else "置き換え"
                log(f"{p.table}: {fname} を{how} ({data.num_rows} 行)")
            else:
                log(f"{p.table}: {fname} を追記 ({data.num_rows} 行)")
            files, forgotten = new_files, new_forgotten
            existing = t.scan().to_arrow()
            result.ingested.append(fname)

        stale = sorted(f for f, s in files.items() if s["pipeline_sha"] != p.sha)
        if stale:
            result.stale[p.table] = stale
            log(
                f"{p.table}: {len(stale)} ファイルが、いまの {p.path.name} と違う版で入っている (直したのなら --reprocess で入れ直す)"
            )
    return result


def _ledger(files: dict, forgotten: dict) -> dict[str, str]:
    """台帳をテーブルのプロパティの形にする。"""
    return {
        **NO_RETRY,
        LEDGER: json.dumps({k: [v["sha"], v["pipeline_sha"]] for k, v in sorted(files.items())}, separators=(",", ":")),
        FORGOTTEN: json.dumps(dict(sorted(forgotten.items())), separators=(",", ":")),
    }


def forget(fname: str, log=print) -> int:
    """入れた元ファイルの行を、テーブルから外す。外したことは台帳とスナップショットに残る (同じ中身なら二度と入らない)。"""
    b = backend()
    cat = catalog(b)
    for p in pipelines():
        if not cat.table_exists(p.table):
            continue
        t = _prepare(cat, p.table)
        files, forgotten = file_state(t)
        if fname not in files:
            continue
        n = t.scan(row_filter=EqualTo("_source_file", fname)).to_arrow().num_rows
        sha = files.pop(fname)["sha"]
        with t.transaction() as tx:
            tx.delete(
                EqualTo("_source_file", fname),
                snapshot_properties={"pdp.forget_file": fname, "pdp.source_sha256": sha},
            )
            tx.set_properties(_ledger(files, {**forgotten, fname: sha}))
        log(f"{p.table}: {fname} の {n} 行を外した")
        return n
    raise KeyError(f"{fname} はどのテーブルにも入っていない")

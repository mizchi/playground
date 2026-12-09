"""コンテキストと実データの食い違いを探す。

コンテキストは書いた瞬間から古くなり始める。新しいカテゴリが増える、列が消える、caveat が何も当たらなくなる。
それをデータの側から見つけるのがこの検査。CI やエージェントの作業の最後に回す前提。
"""

import re
from dataclasses import dataclass

from . import dashboard, ingest
from .context import Context, compile_metric, period, view_sql
from .lake import run_select, table_info, table_names

SENSITIVITY = ("personal", "private", "secret")


@dataclass
class Finding:
    level: str  # error | warn | info
    where: str
    message: str

    def __str__(self):
        return f"{self.level:5} {self.where}: {self.message}"


def lint(ctx: Context, con, cat) -> list[Finding]:
    out: list[Finding] = []
    err = lambda w, m: out.append(Finding("error", w, m))
    warn = lambda w, m: out.append(Finding("warn", w, m))
    info = lambda w, m: out.append(Finding("info", w, m))

    physical = {n: table_info(cat, n) for n in table_names(cat)}
    known_names = set()

    for ds in ctx.datasets:
        w = f"datasets.{ds['name']}"
        known_names |= {ds["name"], ds["source"], f"model.{ds['name']}"}
        if ds["source"] not in physical:
            err(w, f"テーブル {ds['source']} がカタログにない")
            continue
        for key in ("description", "grain", "sensitivity", "pipeline"):
            if not ds.get(key):
                warn(w, f"{key} がない")
        cols = {c["name"]: c for c in physical[ds["source"]]["columns"]}
        fields = {f["name"]: f for f in ds["fields"]}
        known_names |= set(fields)
        if sum(1 for f in ds["fields"] if f.get("dimension", {}).get("is_time")) != 1:
            err(w, "dimension.is_time の列がちょうど 1 つ必要")

        for name, f in fields.items():
            fw = f"{w}.fields.{name}"
            if name not in cols:
                err(fw, f"{ds['source']} にこの列がない")
                continue
            if not f.get("description"):
                warn(fw, "description がない")
            elif cols[name]["doc"] != f["description"].strip():
                info(fw, "Iceberg の列の doc と違う (pdp sync-docs で揃う)")
            if "values" in f:
                documented = {str(v) for v in f["values"]}
                actual = {
                    str(r[0])
                    for r in con.sql(f"SELECT DISTINCT {name} FROM {ds['source']} WHERE {name} IS NOT NULL").fetchall()
                }
                if actual - documented:
                    warn(fw, f"説明のない値がある: {', '.join(sorted(actual - documented))}")
                if documented - actual:
                    info(fw, f"データに出てこない値: {', '.join(sorted(documented - actual))}")
                known_names |= documented
        for name in cols:
            if name not in fields and not name.startswith("_"):
                warn(w, f"列 {name} に説明がない")

        pk = ds.get("primary_key") or []
        if pk and all(k in cols for k in pk):
            keys = ", ".join(pk)
            dup = con.sql(
                f"SELECT COUNT(*) FROM (SELECT {keys} FROM {ds['source']} GROUP BY ALL HAVING COUNT(*) > 1)"
            ).fetchall()[0][0]
            if dup:
                err(w, f"主キー ({keys}) が重なっている行が {dup} 組ある (同じ明細を 2 つのファイルから入れていないか)")
        elif pk:
            err(w, f"primary_key の列がテーブルにない: {', '.join(k for k in pk if k not in cols)}")
        for f in [ds, *ds["fields"]]:
            if f.get("sensitivity") and f["sensitivity"] not in SENSITIVITY:
                err(
                    w if f is ds else f"{w}.fields.{f['name']}",
                    f"sensitivity は {' / '.join(SENSITIVITY)}: {f['sensitivity']}",
                )

        try:
            con.sql(f"SELECT * FROM ({view_sql(ctx, ds)}) LIMIT 0").fetchall()
        except Exception as e:  # noqa: BLE001
            err(w, f"model.{ds['name']} の VIEW が作れない: {e}")

        for m in ds.get("metrics", []):
            mw = f"{w}.metrics.{m['name']}"
            known_names.add(m["name"])
            if not m.get("description"):
                warn(mw, "description がない")
            try:
                con.sql(compile_metric(ctx, m["name"]).sql).fetchall()
            except Exception as e:  # noqa: BLE001
                err(mw, f"実行できない: {e}")

    described = {ds["source"] for ds in ctx.datasets}
    for name in sorted(set(physical) - described):
        warn("catalog", f"テーブル {name} が context にない。エージェントには見せない (context/model.yaml に足す)")

    for p in ingest.pipelines(ctx):
        if p.dataset is None:
            err(f"pipelines/{p.path.name}", f"context/model.yaml に {p.table} のデータセットがない")
        if p.table not in physical:
            continue
        files, _ = ingest.file_state(cat.load_table(p.table))
        stale = sorted(f for f, s in files.items() if s["pipeline_sha"] != p.sha)
        if stale:
            warn(
                f"pipelines/{p.path.name}",
                f"{len(stale)} ファイルが、いまのパイプラインと違う版で入っている ({', '.join(stale[:3])}{' など' if len(stale) > 3 else ''})。"
                "パイプラインを直したのなら pdp ingest --reprocess で入れ直す。動いているもの (コンテナ) が古いなら、先にデプロイする",
            )

    ds_names = {ds["name"] for ds in ctx.datasets}
    for c in ctx.caveats:
        cw = f"caveats.{c['id']}"
        if c["dataset"] not in ds_names:
            err(cw, f"データセット {c['dataset']} がない")
            continue
        ds = ctx.dataset(c["dataset"])
        if ds["source"] not in physical:
            continue
        if c["action"] not in ("exclude", "warn"):
            err(cw, f"action は exclude か warn: {c['action']}")
        for f in c.get("fields", []):
            if f not in {x["name"] for x in ds["fields"]}:
                err(cw, f"列 {f} がない")
        for m in c.get("metrics", []):
            if m not in {x["name"] for x in ds.get("metrics", [])}:
                err(cw, f"{ds['name']} に metric {m} がない")
        if c.get("metrics") and c["action"] == "exclude":
            err(cw, "metrics で絞れるのは warn だけ (exclude は model の VIEW に当たる)")
        start, end = period(c)
        if end and end < start:
            err(cw, "period の to が from より前")
        if c["action"] == "exclude":
            try:
                tf = ctx.time_field(ds)
            except ValueError:
                continue  # 時刻の列がないことは、データセットの検査で知らせている
            cond = f"{tf} >= DATE '{start}'" + (f" AND {tf} <= DATE '{end}'" if end else "")
            try:
                n = con.sql(f"SELECT COUNT(*) FROM {ds['source']} WHERE {cond} AND ({c['exclude_where']})").fetchall()[
                    0
                ][0]
            except Exception as e:  # noqa: BLE001
                err(cw, f"exclude_where が実行できない: {e}")
                continue
            if n == 0:
                warn(cw, "除外の対象が 0 行 (もう要らないか、条件が間違っている)")
            else:
                info(cw, f"{n} 行を model.{ds['name']} から除いている")

    for r in ctx.model.get("relationships", []):
        rw = f"relationships.{r['name']}"
        try:
            a, b = ctx.dataset(r["from"]), ctx.dataset(r["to"])
        except KeyError as e:
            err(rw, str(e))
            continue
        if a["source"] not in physical or b["source"] not in physical:
            continue
        on = " AND ".join(f"a.{x} = b.{y}" for x, y in zip(r["from_columns"], r["to_columns"]))
        try:
            total, matched = con.sql(
                f"SELECT COUNT(*), COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM model.{b['name']} b WHERE {on})) "
                f"FROM model.{a['name']} a"
            ).fetchall()[0]
        except Exception as e:  # noqa: BLE001  model の VIEW が作れなかった (データセットの検査で知らせている) など
            err(rw, f"確かめられない: {e}")
            continue
        info(rw, f"{a['name']} の {matched}/{total} 行に相手がいる")

    for q in ctx.queries:
        qw = q["path"]
        if not q.get("question"):
            warn(qw, "'-- question:' がない")
        try:
            run_select(con, q["sql"]).fetchall()
        except Exception as e:  # noqa: BLE001
            err(qw, f"実行できない: {e}")

    for ref in sorted(set(re.findall(r"`([^`]+)`", ctx.glossary))):
        if ref not in known_names and not re.search(r"[ =<>]", ref):
            warn("glossary.md", f"`{ref}` は metric にも列にも値にもない")

    if dashboard.SPEC.exists():
        try:
            spec = dashboard.load_spec()
        except Exception as e:  # noqa: BLE001
            err("dashboard.yaml", f"読めない: {e}")
        else:
            try:
                found = dashboard.problems(ctx, spec)
            except Exception as e:  # noqa: BLE001  確かめる途中で落ちても、ほかの指摘は返す
                found = [("", f"確かめられない: {type(e).__name__}: {e}")]
            for w, m in found:
                err(f"dashboard.yaml {w}".rstrip(), m)

    return out

"""コンテキスト層: context/ の YAML と Markdown を読み、エンジンで使える形 (VIEW と SQL) にする。

context/ が正 (source of truth) で、git で管理する。ここから作るものはすべて使い捨て:
- model.<dataset> の VIEW (caveats の exclude を当てたもの)
- metric の SQL
- Iceberg の列の doc (sync_docs)
- LLM に渡す Markdown (bundle.py)
"""

import datetime as dt
import pathlib
import re
from dataclasses import dataclass, field

import yaml

from .lake import ROOT, backend, catalog, engine, lock_down

CONTEXT = ROOT / "context"
GRAINS = ("day", "week", "month", "quarter", "year")


@dataclass
class Context:
    model: dict
    caveats: list[dict]
    glossary: str
    queries: list[dict]

    @property
    def datasets(self) -> list[dict]:
        return self.model["datasets"]

    def dataset(self, name: str) -> dict:
        for ds in self.datasets:
            if name in (ds["name"], ds["source"]):
                return ds
        raise KeyError(f"データセットがない: {name}")

    def metrics(self):
        for ds in self.datasets:
            for m in ds.get("metrics", []):
                yield ds, m

    def metric(self, name: str) -> tuple[dict, dict]:
        for ds, m in self.metrics():
            if m["name"] == name:
                return ds, m
        raise KeyError(f"metric がない: {name} (あるのは {', '.join(m['name'] for _, m in self.metrics())})")

    def time_field(self, ds: dict) -> str:
        return next(f["name"] for f in ds["fields"] if f.get("dimension", {}).get("is_time"))

    def caveats_for(self, ds_name: str) -> list[dict]:
        return [c for c in self.caveats if c["dataset"] == ds_name]


def _parse_query(path: pathlib.Path) -> dict:
    sql = path.read_text()
    meta = {}
    for line in sql.splitlines():
        m = re.match(r"--\s*(\w+):\s*(.*)", line)
        if not m:
            break
        meta[m.group(1)] = m.group(2).strip()
    return {"path": str(path.relative_to(ROOT)), "sql": sql.strip(), **meta}


def load(path: pathlib.Path = CONTEXT) -> Context:
    return Context(
        model=yaml.safe_load((path / "model.yaml").read_text()),
        caveats=yaml.safe_load((path / "caveats.yaml").read_text())["caveats"],
        glossary=(path / "glossary.md").read_text(),
        queries=[_parse_query(p) for p in sorted((path / "queries").glob("*.sql"))],
    )


def oneline(text: str) -> str:
    """YAML の折り返しで入った空白を詰める (日本語の句読点のあとの空白も消す)。"""
    return re.sub(r"(?<=[。、])\s+", "", " ".join(text.split()))


def period(c: dict) -> tuple[dt.date, dt.date | None]:
    p = c["period"]
    return p["from"], p.get("to")


def _period_sql(time_field: str, c: dict) -> str:
    start, end = period(c)
    if end:
        return f"{time_field} BETWEEN DATE '{start}' AND DATE '{end}'"
    return f"{time_field} >= DATE '{start}'"


def view_sql(ctx: Context, ds: dict) -> str:
    tf = ctx.time_field(ds)
    conds = [
        # 条件が NULL になる行 (列が NULL など) まで落とさないよう COALESCE する
        f"NOT COALESCE({_period_sql(tf, c)} AND ({c['exclude_where']}), false)"
        for c in ctx.caveats_for(ds["name"])
        if c["action"] == "exclude"
    ]
    where = "\nWHERE " + "\n  AND ".join(conds) if conds else ""
    return f"SELECT * FROM {ds['source']}{where}"


def install_views(con, ctx: Context) -> None:
    con.execute("CREATE SCHEMA IF NOT EXISTS model")
    for ds in ctx.datasets:
        con.execute(f"CREATE OR REPLACE VIEW model.{ds['name']} AS {view_sql(ctx, ds)}")


def open_session(sandbox: bool = False):
    """(context, DuckDB 接続, カタログ) を返す。接続には生テーブルと model.* の VIEW がある。"""
    ctx = load()
    b = backend()
    cat = catalog(b)
    con = engine(cat, b)
    install_views(con, ctx)
    if sandbox:
        lock_down(con, cat, b)
    return ctx, con, cat


@dataclass
class Compiled:
    metric: str
    sql: str
    excluded: list[dict] = field(default_factory=list)  # 集計から除いた caveats
    warnings: list[dict] = field(default_factory=list)  # 結果に添える caveats


def _date(s) -> dt.date | None:
    if s is None or isinstance(s, dt.date):
        return s
    return dt.date.fromisoformat(s)


def _overlaps(c: dict, start: dt.date | None, end: dt.date | None) -> bool:
    c_start, c_end = period(c)
    if end and c_start > end:
        return False
    if start and c_end and c_end < start:
        return False
    return True


def _uses(m: dict, column: str) -> bool:
    text = m["expression"]["sql"] + " " + m.get("filter", "")
    return re.search(rf"\b{re.escape(column)}\b", text) is not None


def compile_metric(ctx: Context, name: str, by=(), start=None, end=None, where: str | None = None) -> Compiled:
    ds, m = ctx.metric(name)
    tf = ctx.time_field(ds)
    columns = {f["name"] for f in ds["fields"]}
    dims = []
    for b in by:
        if b in GRAINS:
            dims.append(f"date_trunc('{b}', {tf})::DATE AS {b}")
        elif b in columns:
            dims.append(b)
        else:
            raise ValueError(f"by に使えるのは {', '.join(GRAINS)} か {ds['name']} の列: {b}")
    start, end = _date(start), _date(end)
    conds = []
    if m.get("filter"):
        conds.append(f"({m['filter']})")
    if start:
        conds.append(f"{tf} >= DATE '{start}'")
    if end:
        conds.append(f"{tf} <= DATE '{end}'")
    if where:
        conds.append(f"({where})")

    sql = f"SELECT {', '.join(dims + [f'{m["expression"]["sql"]} AS {name}'])}\nFROM model.{ds['name']}"
    if conds:
        sql += "\nWHERE " + "\n  AND ".join(conds)
    if dims:
        sql += "\nGROUP BY ALL\nORDER BY ALL"

    out = Compiled(metric=name, sql=sql)
    for c in ctx.caveats_for(ds["name"]):
        if not _overlaps(c, start, end):
            continue
        if c["action"] == "exclude":
            out.excluded.append(c)
        elif not c.get("fields") or any(_uses(m, f) for f in c["fields"]):
            out.warnings.append(c)
    return out


def sync_docs(ctx: Context, cat) -> list[str]:
    """context の説明を Iceberg の列の doc とテーブルのプロパティに書き写す。

    正は context/ のまま。カタログにも写しておくと、ほかのエンジンやカタログの UI からも説明が見える。
    """
    changed = []
    for ds in ctx.datasets:
        t = cat.load_table(ds["source"])
        current = {f.name: f.doc for f in t.schema().fields}
        updates = {
            f["name"]: f["description"].strip()
            for f in ds["fields"]
            if f["name"] in current and current[f["name"]] != f["description"].strip()
        }
        if updates:
            with t.update_schema() as u:
                for col, doc in updates.items():
                    u.update_column(col, doc=doc)
            changed += [f"{ds['source']}.{c}" for c in updates]
        props = {"comment": ds["description"].strip(), "pdp.grain": ds["grain"]}
        if any(t.properties.get(k) != v for k, v in props.items()):
            with t.transaction() as tx:
                tx.set_properties(props)
            changed.append(f"{ds['source']} (properties)")
    return changed

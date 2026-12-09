"""ダッシュボード: context/dashboard.yaml に並べた metric を DuckDB で集計し、1 枚の HTML にする。

数字はすべて model.yaml の metric (compile_metric) か、検証済みのクエリから出す。ここでは SQL を書かない。
caveats の exclude は model.* の VIEW で除いてあり、warn は各カードに添える (折れ線には期間も描く)。
カードごとに、実行した SQL と表を開ける。
HTML はファイルになってどこに置かれるかわからないので、bundle と同じく secret を除いた context から作る。

    pdp dashboard -o dashboard.html          # ファイルに書く (外のものを読まない 1 枚の HTML)
    pdp dashboard --serve 8000               # 手元 (127.0.0.1) で開く。期間を選ぶたびに DuckDB で集計し直す
"""

import datetime as dt
import decimal
import html
import json
import pathlib
import sys
import urllib.parse

import yaml

from .context import (
    CONTEXT,
    GRAINS,
    Context,
    _secret_columns,
    _uses,
    agent_relations,
    compile_metric,
    for_agent,
    oneline,
    open_session,
    period,
)
from .lake import run_select

SPEC = CONTEXT / "dashboard.yaml"
TEMPLATE = pathlib.Path(__file__).with_name("dashboard.html")
UNITS = {"円": 0, "%": 1, "歩": 0, "時間": 2, "kg": 1}  # 表示する小数の桁 (% は 100 倍してから)
CHARTS = {"column": 3, "bar": 1, "line": 1}  # 1 枚のグラフに並べられる metric の数
PRESETS = (3, 6, 12)  # --serve で選べる期間 (か月)。ほかに「全部」


def load_spec(path: pathlib.Path = SPEC) -> dict:
    return yaml.safe_load(path.read_text())


def problems(ctx: Context, spec: dict) -> list[tuple[str, str]]:
    """dashboard.yaml の誤り: (場所, 理由)。ctx は secret を除く前の context (pdp lint が渡す)。"""
    out = []
    agent = for_agent(ctx)
    visible = {m["name"] for _, m in agent.metrics()}

    def metric_ok(where: str, name: str) -> bool:
        try:
            ds, m = ctx.metric(name)
        except KeyError:
            out.append((where, f"metric {name} がない"))
            return False
        if name not in visible:
            out.append((where, f"metric {name} は secret のデータセットのものなので出せない"))
            return False
        if used := [c for c in _secret_columns(ds) if _uses(m, c)]:
            out.append((where, f"metric {name} は secret の列 ({', '.join(used)}) を使うので出せない"))
            return False
        try:
            tf = ctx.time_field(ds)
        except ValueError as e:
            out.append((where, str(e)))
            return False
        if tf in _secret_columns(ds):
            out.append((where, f"{ds['name']} の時刻の列 {tf} は secret なので、期間で切れない"))
            return False
        return True

    for name, d in (spec.get("metrics") or {}).items():
        w = f"metrics.{name}"
        metric_ok(w, name)
        if d.get("unit") and d["unit"] not in UNITS:
            out.append((w, f"unit は {' / '.join(UNITS)} のどれか: {d['unit']}"))
        if d.get("better") not in (None, "up", "down"):
            out.append((w, f"better は up か down: {d['better']}"))
    for i, name in enumerate(spec.get("tiles") or []):
        metric_ok(f"tiles[{i}]", name)

    stems = {pathlib.Path(q["path"]).stem for q in ctx.queries}
    shown = {pathlib.Path(q["path"]).stem for q in agent.queries}
    for i, p in enumerate(spec.get("panels") or []):
        w = f"panels[{i}]"
        if "query" in p:
            if p["query"] not in stems:
                out.append((w, f"検証済みのクエリ queries/{p['query']}.sql がない"))
            elif p["query"] not in shown:
                out.append((w, f"queries/{p['query']}.sql は secret のものに触れるので出せない"))
            continue
        chart, names, by = p.get("chart"), p.get("metrics") or [], p.get("by")
        if chart not in CHARTS:
            out.append((w, f"chart は {' / '.join(CHARTS)} のどれか: {chart}"))
            continue
        if not names or not by:
            out.append((w, "metrics と by が要る"))
            continue
        if len(names) > CHARTS[chart]:
            out.append((w, f"{chart} に並べられる metric は {CHARTS[chart]} つまで"))
        if chart == "line" and by not in GRAINS:
            out.append((w, f"line の by は {' / '.join(GRAINS)} のどれか: {by}"))
        for name in names:
            if not metric_ok(w, name):
                continue
            ds, _ = ctx.metric(name)
            if by in _secret_columns(ds):
                out.append((w, f"by の列 {by} は secret"))
                continue
            try:
                compile_metric(ctx, name, by=[by])
            except ValueError as e:
                out.append((w, str(e)))
    return out


def _value(v):
    if isinstance(v, decimal.Decimal):
        return float(v)
    if isinstance(v, (dt.date, dt.datetime)):
        return v.isoformat()
    return v


def _caveat(c: dict) -> dict:
    start, end = period(c)
    return {
        "id": c["id"],
        "action": c["action"],
        "from": str(start),
        "to": str(end) if end else None,
        "note": oneline(c["note"]),
    }


def _month(d: dt.date, back: int = 0) -> dt.date:
    """d の月の 1 日から back か月前の 1 日。"""
    n = d.year * 12 + d.month - 1 - back
    return dt.date(n // 12, n % 12 + 1, 1)


def _month_end(d: dt.date) -> dt.date:
    return _month(d, -1) - dt.timedelta(days=1)


def _bucket(d: dt.date, by: str) -> tuple[dt.date, dt.date]:
    """d を含む区切り (週は月曜から) の最初と最後の日。DuckDB の date_trunc と同じ区切り。"""
    if by == "week":
        a = d - dt.timedelta(days=d.weekday())
        return a, a + dt.timedelta(days=6)
    if by in ("month", "quarter", "year"):
        a = _month(d, (d.month - 1) % {"month": 1, "quarter": 3, "year": 12}[by])
        return a, _month(a, -{"month": 1, "quarter": 3, "year": 12}[by]) - dt.timedelta(days=1)
    return d, d


def _whole(start: dt.date, end: dt.date, by: str) -> tuple[dt.date, dt.date]:
    """期間を、まるごと入る区切りだけに縮める (端の欠けた週や月は、少ない日数の値になって目立つので描かない)。

    縮めると何も残らないときは、そのまま返す。
    """
    a, b = start, end
    first, last = _bucket(start, by), _bucket(end, by)
    if first[0] != start:
        a = first[1] + dt.timedelta(days=1)
    if last[1] != end:
        b = last[0] - dt.timedelta(days=1)
    return (a, b) if a <= b else (start, end)


class Dashboard:
    """1 回分の集計。セッション (DuckDB の接続) は呼ぶ側が開いて閉じる。"""

    def __init__(self, ctx: Context, con, cat, spec: dict):
        self.ctx, self.con, self.spec = ctx, con, spec
        self.allowed = agent_relations(ctx, cat)
        self.errors: list[str] = []
        # 取り込む前のデータセットや、VIEW が作れないデータセットは model.* にない (pdp lint が知らせる)
        self.views = {
            v for (v,) in con.sql("SELECT view_name FROM duckdb_views() WHERE schema_name = 'model'").fetchall()
        }

    def dataset(self, name: str) -> dict:
        """metric のデータセット。model.<dataset> の VIEW がなければ、わかる言葉で止める。"""
        ds, _ = self.ctx.metric(name)
        if ds["name"] not in self.views:
            raise ValueError(
                f"model.{ds['name']} がない (まだ取り込んでいないか、VIEW が作れない。pdp lint で確かめる)"
            )
        tf = self.ctx.time_field(ds)
        if tf in _secret_columns(ds):
            raise ValueError(f"{ds['name']} の時刻の列 {tf} は secret なので、期間で切れない")
        return ds

    def display(self, name: str) -> dict:
        d = (self.spec.get("metrics") or {}).get(name, {})
        unit = d.get("unit", "")
        _, m = self.ctx.metric(name)
        return {
            "metric": name,
            "label": d.get("label", name),
            "unit": unit,
            "digits": d.get("digits", UNITS.get(unit, 0)),
            "better": d.get("better"),
            "description": m.get("description", ""),
        }

    def rows(self, sql: str) -> list[dict]:
        return [{"x": _value(x), "v": _value(v)} for x, v in run_select(self.con, sql, allowed=self.allowed).fetchall()]

    def bounds(self) -> tuple[dt.date, dt.date] | None:
        """ダッシュボードが使うデータセットの、最初と最後の日。"""
        names = list(self.spec.get("tiles") or [])
        for p in self.spec.get("panels") or []:
            names += p.get("metrics") or []
        lo = hi = None
        datasets = {}
        for n in names:
            try:
                ds = self.dataset(n)
            except (KeyError, ValueError):
                continue  # カードの方で、作れない理由を出す
            datasets[ds["name"]] = ds
        for ds in datasets.values():
            tf = self.ctx.time_field(ds)
            a, b = self.con.sql(f"SELECT MIN({tf}), MAX({tf}) FROM model.{ds['name']}").fetchall()[0]
            if a is not None:
                lo, hi = min(lo or a, a), max(hi or b, b)
        return (lo, hi) if lo else None

    def _guard(self, title: str, f):
        try:
            return f()
        except Exception as e:  # noqa: BLE001  1 枚のカードが作れなくても、ほかは出す
            self.errors.append(f"{title}: {e}")
            return {"kind": "error", "title": title, "error": str(e)}

    def tile(self, name: str, start: dt.date, end: dt.date) -> dict:
        self.dataset(name)
        c = compile_metric(self.ctx, name, by=["month"], start=start, end=end)
        series = self.rows(c.sql)
        by_month = {p["x"]: p["v"] for p in series}
        last, prev = _month(end), _month(end, 1)
        # 添える注意は、比べる 2 か月に重なるものだけ
        cav = compile_metric(self.ctx, name, start=max(prev, start), end=end)
        return {
            "kind": "tile",
            **self.display(name),
            "month": last.isoformat()[:7],
            "value": by_month.get(last.isoformat()),
            "previous_month": prev.isoformat()[:7],
            "previous": by_month.get(prev.isoformat()),
            "series": series,
            "sql": [{"metric": name, "sql": c.sql}],
            "excluded": [_caveat(x) for x in cav.excluded],
            "warnings": [_caveat(x) for x in cav.warnings],
        }

    def panel(self, p: dict, start: dt.date, end: dt.date) -> dict:
        if "query" in p:
            return self.query(p["query"])
        series, sql, excluded, warnings = [], [], {}, {}
        if p["by"] in GRAINS:
            start, end = _whole(start, end, p["by"])
        for name in p["metrics"]:
            self.dataset(name)
            c = compile_metric(self.ctx, name, by=[p["by"]], start=start, end=end)
            series.append({**self.display(name), "points": self.rows(c.sql)})
            sql.append({"metric": name, "sql": c.sql})
            excluded |= {x["id"]: _caveat(x) for x in c.excluded}
            warnings |= {x["id"]: _caveat(x) for x in c.warnings}
        if p["chart"] == "bar":
            series[0]["points"].sort(key=lambda r: (r["v"] is None, -(r["v"] or 0)))
        return {
            "kind": p["chart"],
            "title": p.get("title") or "、".join(s["label"] for s in series),
            "by": p["by"],
            "range": {"from": start.isoformat(), "to": end.isoformat()},
            "series": series,
            "sql": sql,
            "excluded": list(excluded.values()),
            "warnings": list(warnings.values()),
        }

    def query(self, stem: str) -> dict:
        q = next((q for q in self.ctx.queries if pathlib.Path(q["path"]).stem == stem), None)
        if q is None:
            raise ValueError(f"検証済みのクエリ queries/{stem}.sql がない (secret のものに触れるクエリは出さない)")
        rel = run_select(self.con, q["sql"], allowed=self.allowed)
        return {
            "kind": "table",
            "title": q.get("question", stem),
            "note": q.get("note"),
            "verified": q.get("verified"),
            "path": q["path"],
            "columns": rel.columns,
            "rows": [[_value(v) for v in r] for r in rel.fetchall()],
            "sql": [{"metric": None, "sql": q["sql"]}],
        }

    def build(self, start=None, end=None, months=None, presets: bool = False) -> dict:
        """集計して、HTML に埋める dict を返す。months が None なら dashboard.yaml の months、0 なら全部。

        presets なら、期間を選ぶリンク (--serve 用) も入れる。
        """
        span = self.bounds()
        if span is None:
            raise ValueError("データがない (pdp ingest のあとで回す)")
        lo, hi = span
        end = min(_date(end) or hi, hi)
        if start:
            start = max(_date(start), lo)
        else:
            months = self.spec.get("months", 12) if months is None else months
            if months < 0:
                raise ValueError(f"months は 0 以上: {months}")
            start = max(_month(end, months - 1), lo) if months else lo
        if start > end:
            raise ValueError(f"期間が空: {start} 〜 {end} (データは {lo} 〜 {hi})")
        out = {
            "title": self.spec.get("title", "dashboard"),
            "generated": dt.datetime.now().astimezone().date().isoformat(),
            "period": {"from": start.isoformat(), "to": end.isoformat()},
            "data": {"from": lo.isoformat(), "to": hi.isoformat()},
            "partial": end < _month_end(end),
            "presets": None,
            "tiles": [self._guard(n, lambda n=n: self.tile(n, start, end)) for n in self.spec.get("tiles") or []],
            "panels": [
                self._guard(p.get("title") or p.get("query", "?"), lambda p=p: self.panel(p, start, end))
                for p in self.spec.get("panels") or []
            ],
        }
        if presets:
            out["presets"] = [
                {"label": f"{n} か月" if n else "全部", "href": f"?months={n}", "selected": months == n}
                for n in (*PRESETS, 0)
            ]
        return out


def _date(s) -> dt.date | None:
    if s is None or isinstance(s, dt.date):
        return s
    return dt.date.fromisoformat(s)


def to_html(data: dict) -> str:
    # <script> の中に置くので、< > & をエスケープする (</script> や <!-- で閉じられないように)
    payload = (
        json.dumps(data, ensure_ascii=False).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    )
    page = TEMPLATE.read_text()
    return page.replace("__PDP_TITLE__", html.escape(data["title"])).replace("__PDP_DATA__", payload)


def render(start=None, end=None, months=None, presets: bool = False) -> tuple[str, list[str]]:
    """(HTML, 作れなかったカード) を返す。secret を除いたセッションで集計する。"""
    ctx, con, cat = open_session(agent=True)
    try:
        d = Dashboard(ctx, con, cat, load_spec())
        return to_html(d.build(start=start, end=end, months=months, presets=presets)), d.errors
    finally:
        con.close()


def serve(port: int) -> None:
    """手元だけで待ち受ける。開くたび (期間を選ぶたび) に、DuckDB で集計し直す。認証はないので外には出さない。"""
    from http.server import BaseHTTPRequestHandler, HTTPServer

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            u = urllib.parse.urlsplit(self.path)
            if u.path != "/":
                self.send_error(404)
                return
            q = urllib.parse.parse_qs(u.query)
            months = q.get("months", [None])[0]
            try:
                n = int(months) if months is not None else None
                if n is not None and n < 0:
                    raise ValueError("months は 0 以上")
                body, errors = render(months=n, presets=True)
                status = 200
            except Exception as e:  # noqa: BLE001
                body, errors, status = f"作れなかった: {html.escape(str(e))}", [], 500
            for e in errors:
                print(f"作れなかったカード: {e}", file=sys.stderr)
            data = body.encode()
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

    server = HTTPServer(("127.0.0.1", port), Handler)
    print(f"http://127.0.0.1:{port}/ (Ctrl-C で止める)", file=sys.stderr)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()

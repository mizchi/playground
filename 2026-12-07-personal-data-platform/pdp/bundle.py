"""LLM に渡すコンテキストを 1 枚の Markdown にする。

意味 (context/) と、いまの実データの状態 (行数、期間、最終取り込み) を合わせて書く。
Claude Code なら、出力を CLAUDE.md から読ませるか、MCP の get_context で取らせる。
"""

import datetime as dt

from .context import Context, oneline, period
from .lake import table_info


def _values(f: dict) -> str:
    v = f.get("values")
    if not v:
        return ""
    if isinstance(v, dict):
        return " 値: " + "; ".join(f"`{k}`: {d}" for k, d in v.items())
    return " 値: " + "、".join(f"`{x}`" for x in v)


def render(ctx: Context, con, cat) -> str:
    m = ctx.model
    lines = [
        f"# データの文脈: {m['name']}",
        "",
        f"`pdp bundle` が {dt.date.today()} に context/ と実データから生成した。手で直さず context/ を直す。",
        "",
        m["description"].strip(),
        "",
        "## 決まり",
        "",
        m["ai_context"]["instructions"].strip(),
        "- テーブルは `model.<dataset>` を使う。caveats の exclude を当て済み。生テーブル (`finance.*` など) は調査のときだけ。",
        "",
        "## データセット",
    ]
    for ds in ctx.datasets:
        if not cat.table_exists(ds["source"]):
            lines += ["", f"### `model.{ds['name']}`", "", f"(まだ取り込んでいない。`{ds['source']}` がない)"]
            continue
        t = table_info(cat, ds["source"])
        tf = ctx.time_field(ds)
        lo, hi, n = con.sql(f"SELECT MIN({tf}), MAX({tf}), COUNT(*) FROM model.{ds['name']}").fetchall()[0]
        types = {c["name"]: c["type"] for c in t["columns"]}
        lines += [
            "",
            f"### `model.{ds['name']}`",
            "",
            ds["description"].strip(),
            "",
            f"- 粒度: {ds['grain']}",
            f"- 期間: {lo} 〜 {hi} ({n} 行)",
            (
                f"- 元: `{ds['source']}` (Iceberg、{t['snapshots']} スナップショット、"
                f"最終取り込み {t['last_updated']} `{t['last_source']}`)、変換は `{ds['pipeline']}`"
            ),
            f"- 機微度: {ds['sensitivity']}",
            "",
            "| 列 | 型 | 説明 |",
            "|---|---|---|",
        ]
        for f in ds["fields"]:
            lines.append(f"| `{f['name']}` | {types.get(f['name'], '?')} | {f['description'].strip()}{_values(f)} |")
        lines.append("| `_source_file` | string | 取り込んだ元のファイル名 |")
        if ds.get("metrics"):
            lines += ["", "metrics:", ""]
            for mt in ds["metrics"]:
                flt = f" (条件: `{mt['filter']}`)" if mt.get("filter") else ""
                syn = mt.get("ai_context", {}).get("synonyms")
                syn = f" 別名: {'、'.join(syn)}。" if syn else ""
                lines.append(
                    f"- `{mt['name']}` = `{' '.join(mt['expression']['sql'].split())}`{flt}: {mt['description']}{syn}"
                )

    if m.get("relationships"):
        lines += ["", "## 関係", ""]
        for r in m["relationships"]:
            on = ", ".join(f"{r['from']}.{a} = {r['to']}.{b}" for a, b in zip(r["from_columns"], r["to_columns"]))
            lines.append(f"- `{on}`: {oneline(r['description'])}")

    lines += ["", "## 注意 (caveats)", ""]
    for c in ctx.caveats:
        start, end = period(c)
        span = f"{start} 〜 {end or ''}"
        how = "model の VIEW で除外済み" if c["action"] == "exclude" else "答えに添える"
        cols = f"、列 {', '.join(c['fields'])}" if c.get("fields") else ""
        cols += f"、metric {', '.join(c['metrics'])}" if c.get("metrics") else ""
        lines.append(f"- **{c['id']}** ({c['dataset']}{cols}、{span}、{how}): {oneline(c['note'])}")

    lines += ["", ctx.glossary.strip().replace("# 用語", "## 用語", 1), "", "## 検証済みのクエリ"]
    for q in ctx.queries:
        lines += ["", f"### {q.get('question', q['path'])}", "", "```sql", q["sql"], "```"]
    return "\n".join(lines) + "\n"

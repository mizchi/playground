"""pdp: 自分用データ基盤の CLI。`uv run python -m pdp <command>`。"""

import argparse
import json
import sys

from . import bundle, context, ingest, lake, lint


def _print_caveats(c: context.Compiled) -> None:
    for x in c.excluded:
        print(f"除外済み [{x['id']}] {context.oneline(x['note'])}")
    for x in c.warnings:
        print(f"注意 [{x['id']}] {context.oneline(x['note'])}")


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="pdp")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("backend", help="いまの backend の設定 (秘密は伏せる)")
    sub.add_parser("push-raw", help="ローカルの inbox/ を backend の raw_root (s3:// / r2://) に上げる")
    sub.add_parser("ingest", help="raw_root の inbox/ の新しいファイルを Iceberg に取り込む")
    sub.add_parser("catalog", help="テーブルの一覧 (行数、スナップショット、最終取り込み)")
    pm = sub.add_parser("metric", help="metric を集計する")
    pm.add_argument("name")
    pm.add_argument("--by", action="append", default=[], help="day/week/month/quarter/year か列名。複数可")
    pm.add_argument("--from", dest="start")
    pm.add_argument("--to", dest="end")
    pm.add_argument("--where")
    pm.add_argument("--sql", action="store_true", help="生成した SQL も表示する")
    ps = sub.add_parser("sql", help="SELECT を 1 つ実行する (読み取り専用)")
    ps.add_argument("query")
    sub.add_parser("lint", help="コンテキストと実データの食い違いを探す")
    sub.add_parser("sync-docs", help="context の説明を Iceberg の列の doc に書き写す")
    pb = sub.add_parser("bundle", help="LLM に渡すコンテキストを Markdown で出す")
    pb.add_argument("-o", "--output")
    pmcp = sub.add_parser("mcp", help="MCP サーバを起動する (既定は stdio)")
    pmcp.add_argument("--http", metavar="HOST:PORT", help="streamable HTTP で出す (例: 0.0.0.0:8080)")
    pmcp.add_argument("--allow-ingest", action="store_true", help="--http のとき POST /ingest を有効にする")
    a = p.parse_args(argv)

    if a.cmd == "backend":
        print(json.dumps(lake.backend().describe(), ensure_ascii=False, indent=2))
        return 0
    if a.cmd == "push-raw":
        n = lake.push_raw()
        print(f"{n} ファイルを上げた" if n else "上げるものはない")
        return 0
    if a.cmd == "ingest":
        n = ingest.ingest()
        print(f"{n} ファイルを取り込んだ" if n else "新しいファイルはない")
        return 0
    if a.cmd == "mcp":
        from . import mcp_server

        if a.http:
            host, port = a.http.rsplit(":", 1)
            mcp_server.serve_http(host, int(port), allow_ingest=a.allow_ingest)
        else:
            mcp_server.server.run("stdio")
        return 0

    ctx, con, cat = context.open_session(sandbox=a.cmd == "sql")
    if a.cmd == "catalog":
        for name in lake.table_names(cat):
            t = lake.table_info(cat, name)
            print(
                f"{name:22} {t['rows']:6} 行  {t['snapshots']:3} スナップショット  "
                f"最終取り込み {t['last_updated']} ({t['last_source']})"
            )
    elif a.cmd == "metric":
        c = context.compile_metric(ctx, a.name, by=a.by, start=a.start, end=a.end, where=a.where)
        if a.sql:
            print(c.sql, end="\n\n")
        lake.run_select(con, c.sql).show(max_rows=100)
        _print_caveats(c)
    elif a.cmd == "sql":
        lake.run_select(con, a.query).show(max_rows=100)
    elif a.cmd == "lint":
        findings = lint.lint(ctx, con, cat)
        for f in findings:
            print(f)
        errors = sum(f.level == "error" for f in findings)
        warns = sum(f.level == "warn" for f in findings)
        print(f"\nerror {errors}, warn {warns}")
        return 1 if errors else 0
    elif a.cmd == "sync-docs":
        changed = context.sync_docs(ctx, cat)
        print("\n".join(changed) if changed else "変更なし")
    elif a.cmd == "bundle":
        text = bundle.render(ctx, con, cat)
        if a.output:
            with open(a.output, "w") as f:
                f.write(text)
        else:
            sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())

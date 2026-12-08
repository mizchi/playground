"""コンテキスト層を MCP で出す。エージェントは get_context で文脈を読み、query_metric か run_sql で集計する。

どのツールも読み取り専用。SQL は SELECT 1 文だけで、読めるのは model.<dataset> と secret でないテーブルの VIEW だけ。
sensitivity: secret のデータセットと列は、VIEW にも get_context にも出さない。
コンテキストを直すのは、このサーバではなく context/ のファイル編集と `pdp lint` (git で差分が残る)。
"""

import datetime as dt
import decimal
import functools
import hashlib
import hmac
import os
import re
from typing import Any

import duckdb
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations

from . import bundle, context, lake

_ctx = context.load()
server = MCPServer(
    name="pdp",
    instructions=(
        "自分用データ基盤。最初に get_context を読み、集計はできるだけ query_metric を使う。\n"
        + _ctx.model["ai_context"]["instructions"]
    ),
)
READ_ONLY = ToolAnnotations(readOnlyHint=True, openWorldHint=False)
INBOX_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*\.(csv|json|jsonl)")
MAX_UPLOAD = 20 * 1024 * 1024


def _expected_errors(fn):
    """SQL の誤りや知らない metric 名は、モデルが読んで直せるようにメッセージを返す。"""

    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except (ValueError, KeyError, duckdb.Error) as e:
            raise ToolError(str(e)) from e

    return wrapper


def _json(v):
    if isinstance(v, (dt.date, dt.datetime)):
        return v.isoformat()
    if isinstance(v, decimal.Decimal):
        return float(v)
    return v


def _rows(rel, max_rows: int) -> dict:
    rows = rel.limit(max_rows + 1).fetchall()
    return {
        "columns": rel.columns,
        "rows": [[_json(v) for v in r] for r in rows[:max_rows]],
        "truncated": len(rows) > max_rows,
    }


def _caveat(c: dict) -> dict:
    start, end = context.period(c)
    return {"id": c["id"], "period": f"{start}..{end or ''}", "note": context.oneline(c["note"])}


@server.tool(annotations=READ_ONLY)
def get_context() -> str:
    """データセット、列の意味、metrics、注意 (caveats)、用語、検証済みのクエリを Markdown で返す。"""
    ctx, con, cat = context.open_session(agent=True)
    return bundle.render(ctx, con, cat)


@server.tool(annotations=READ_ONLY, structured_output=True)
@_expected_errors
def query_metric(
    name: str,
    by: list[str] | None = None,
    start: str | None = None,
    end: str | None = None,
    where: str | None = None,
) -> dict[str, Any]:
    """metric を集計する。by は day/week/month/quarter/year か列名。start/end は YYYY-MM-DD (両端を含む)。

    結果の caveats は答えに必ず添えること。excluded_caveats は集計から除いた分。
    """
    ctx, con, cat = context.open_session(agent=True)
    c = context.compile_metric(ctx, name, by=by or [], start=start, end=end, where=where)
    return {
        "sql": c.sql,
        **_rows(lake.run_select(con, c.sql, allowed=context.agent_relations(ctx, cat)), 1000),
        "caveats": [_caveat(x) for x in c.warnings],
        "excluded_caveats": [_caveat(x) for x in c.excluded],
    }


@server.tool(annotations=READ_ONLY, structured_output=True)
@_expected_errors
def run_sql(sql: str, max_rows: int = 200) -> dict[str, Any]:
    """SELECT を 1 文だけ実行する。テーブルは model.<dataset> を使う (caveats の除外が当たっている)。"""
    ctx, con, cat = context.open_session(agent=True)
    return _rows(lake.run_select(con, sql, allowed=context.agent_relations(ctx, cat)), max_rows)


def serve_http(host: str, port: int, allow_ingest: bool = False) -> None:
    """MCP を streamable HTTP で出す。Cloudflare Containers (Worker の後ろ) や AWS Lambda で動かすとき用。

    環境変数 PDP_MCP_TOKEN があれば、/healthz 以外は Authorization: Bearer <PDP_MCP_TOKEN> を確かめる
    (前に Worker を置かない AWS Lambda の Function URL など)。なければ認証はせず、前に立つもの
    (Worker + Cloudflare Access など) が受け持つ前提で、直接インターネットに出さない。
    allow_ingest なら、書き込みの 2 つを有効にする。どちらも MCP のツールにはしない (エージェントには書かせない)。
      PUT /inbox/<name>  元ファイルを検査して、通れば raw に置く。通らなければ 422 で理由を返し、置かない
      POST /ingest       取り込み (Worker の cron から呼ぶ)。?reprocess=1 で古いパイプラインの分も入れ直す
    """
    import anyio
    from mcp.server.transport_security import TransportSecuritySettings
    from starlette.responses import JSONResponse

    from . import ingest

    async def healthz(_request):
        return JSONResponse({"ok": True, "backend": lake.backend().name})

    server.custom_route("/healthz", methods=["GET"])(healthz)

    if allow_ingest:
        lock = anyio.Lock()  # 取り込みとアップロードを同時に走らせない (Iceberg のコミットがぶつかる)

        async def run_ingest(request):
            reprocess = request.query_params.get("reprocess") in ("1", "true")
            log: list[str] = []
            async with lock:
                r = await anyio.to_thread.run_sync(lambda: ingest.ingest(log=log.append, reprocess=reprocess))
            return JSONResponse({**r.as_dict(), "log": log}, status_code=207 if r.failed else 200)

        async def upload(request):
            name = request.path_params["name"]
            if not INBOX_NAME.fullmatch(name):
                return JSONResponse({"error": "file name must look like money_2026-12.csv"}, status_code=400)
            body = await request.body()
            if not body or len(body) > MAX_UPLOAD:
                return JSONResponse({"error": f"empty or larger than {MAX_UPLOAD} bytes"}, status_code=400)
            async with lock:
                r = await anyio.to_thread.run_sync(lambda: ingest.check_upload(name, body, store=True))
            return JSONResponse(r, status_code=422 if r["errors"] else 200)

        server.custom_route("/ingest", methods=["POST"])(run_ingest)
        server.custom_route("/inbox/{name}", methods=["PUT"])(upload)

    import uvicorn

    app = server.streamable_http_app(
        stateless_http=True,  # コンテナは止まったり入れ替わったりするので、セッションを持たない
        json_response=True,
        transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
        host=host,
    )
    token = os.environ.get("PDP_MCP_TOKEN", "")
    uvicorn.run(_require_bearer(app, token) if token else app, host=host, port=port, log_level="info")


def _require_bearer(app, token: str):
    """/healthz 以外に Authorization: Bearer <token> を求める ASGI のラッパー。比べる時間は中身によらない。"""
    from starlette.responses import JSONResponse

    want = hashlib.sha256(token.encode()).digest()

    async def wrapped(scope, receive, send):
        if scope["type"] == "http" and scope["path"] != "/healthz":
            got = dict(scope["headers"]).get(b"authorization", b"")
            if not (got.startswith(b"Bearer ") and hmac.compare_digest(hashlib.sha256(got[7:]).digest(), want)):
                await JSONResponse({"error": "unauthorized"}, status_code=401)(scope, receive, send)
                return
        await app(scope, receive, send)

    return wrapped

"""エージェントと同じ経路で MCP のツールを呼んでみる。

uv run python scripts/mcp_smoke.py                          # MCP サーバを stdio で起動して呼ぶ
uv run python scripts/mcp_smoke.py http://127.0.0.1:8787/mcp # HTTP の MCP サーバ (Worker の後ろなど) を呼ぶ
                                                            # MCP_TOKEN があれば Authorization: Bearer で送る
"""

import asyncio
import json
import os
import pathlib
import sys

from mcp import Client
from mcp.client.stdio import StdioServerParameters
from mcp.client.streamable_http import streamable_http_client
from mcp.shared._httpx_utils import create_mcp_http_client

ROOT = pathlib.Path(__file__).resolve().parent.parent


def text(result) -> str:
    return "".join(c.text for c in result.content if getattr(c, "type", "") == "text")


async def main():
    if len(sys.argv) > 1:
        token = os.environ.get("MCP_TOKEN")
        headers = {"Authorization": f"Bearer {token}"} if token else None
        target = streamable_http_client(sys.argv[1], http_client=create_mcp_http_client(headers=headers))
    else:
        target = StdioServerParameters(command=sys.executable, args=["-m", "pdp", "mcp"], cwd=str(ROOT))
    async with Client(target) as client:
        tools = await client.list_tools()
        print("tools:", ", ".join(t.name for t in tools.tools))

        ctx = text(await client.call_tool("get_context", {}))
        print(f"get_context: {len(ctx)} 文字 / 先頭: {ctx.splitlines()[0]}")

        r = await client.call_tool(
            "query_metric", {"name": "spending_jpy", "by": ["month"], "start": "2026-05-01", "end": "2026-07-31"}
        )
        sc = r.structured_content
        print("query_metric(spending_jpy, by=month, 2026-05..07):", json.dumps(sc["rows"]))
        print(
            "  excluded_caveats:",
            [c["id"] for c in sc["excluded_caveats"]],
            "caveats:",
            [c["id"] for c in sc["caveats"]],
        )
        r = await client.call_tool("query_metric", {"name": "avg_steps", "start": "2026-05-01", "end": "2026-06-30"})
        sc = r.structured_content
        print(
            "query_metric(avg_steps, 2026-05..06):",
            json.dumps(sc["rows"]),
            "caveats:",
            [c["id"] for c in sc["caveats"]],
        )

        r = await client.call_tool("run_sql", {"sql": "COPY (SELECT * FROM model.transactions) TO '/tmp/leak.csv'"})
        print("run_sql (COPY):", "error" if r.is_error else "ok", text(r)[:120])
        r = await client.call_tool("run_sql", {"sql": "SELECT * FROM read_csv('/etc/hostname')"})
        print("run_sql (外部ファイル):", "error" if r.is_error else "ok", text(r)[:120])


asyncio.run(main())

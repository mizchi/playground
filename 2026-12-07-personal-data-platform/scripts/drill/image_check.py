"""運用の練習のあとで、context を焼き込んだイメージをそのまま動かして確かめる (マウントなし、本番と同じ形)。

    uv run python scripts/drill/run.py --pdp docker      # 先に練習を回す (エミュレータに 12 月とカレンダーが入る)
    ./scripts/drill/build_image.sh                       # 練習の最後の context を焼き込んだ pdp:drill を作る
    ./scripts/emulator/up.sh
    uv run python scripts/drill/image_check.py pdp:dev     # リポジトリの context (11 月まで) のイメージ = デプロイし忘れ
    uv run python scripts/drill/image_check.py pdp:drill   # 練習の最後の context を焼き込んだイメージ = デプロイ済み

コンテナは Dockerfile の CMD のまま (`pdp mcp --http 0.0.0.0:8080 --allow-ingest`) で、環境変数は PDP_PROFILE だけ渡す。
"""

import asyncio
import pathlib
import subprocess
import sys
import time

import httpx2 as httpx
from mcp import Client
from mcp.client.streamable_http import streamable_http_client

ROOT = pathlib.Path(__file__).resolve().parent.parent.parent
PHONE = ROOT / ".drill" / "phone"
URL = "http://127.0.0.1:8080"
NAME = "pdp-image-check"


async def tools(calls):
    async with Client(streamable_http_client(f"{URL}/mcp")) as c:
        return [await c.call_tool(n, a) for n, a in calls]


def text(r) -> str:
    return "".join(getattr(c, "text", "") for c in r.content)


def main() -> int:
    image = sys.argv[1]
    subprocess.run(["docker", "rm", "-f", NAME], capture_output=True, check=False)
    subprocess.run(
        ["docker", "run", "-d", "--name", NAME, "--network", "host", "-e", "PDP_PROFILE=emulator", image],
        check=True,
        capture_output=True,
    )
    try:
        t0 = time.time()
        for _ in range(120):
            try:
                health = httpx.get(f"{URL}/healthz", timeout=2).json()
                break
            except httpx.HTTPError:
                time.sleep(0.5)
        else:
            logs = subprocess.run(["docker", "logs", "--tail", "30", NAME], capture_output=True, text=True, check=False)
            raise SystemExit(
                f"{image} が 60 秒で起きなかった ({URL}/healthz)。コンテナのログ:\n{logs.stdout}{logs.stderr}"
            )
        print(f"# {image}\n\n起動まで {time.time() - t0:.1f} 秒、/healthz: {health}")

        ctx, n_dec, n_cal, title = asyncio.run(
            tools(
                [
                    ("get_context", {}),
                    ("run_sql", {"sql": "SELECT COUNT(*) FROM model.transactions WHERE txn_date >= DATE '2026-12-01'"}),
                    ("run_sql", {"sql": "SELECT COUNT(*) FROM calendar.events"}),
                    ("run_sql", {"sql": "SELECT title FROM calendar.events LIMIT 1"}),
                ]
            )
        )
        datasets = [line[5:-1] for line in text(ctx).splitlines() if line.startswith("### `model.")]
        print(f"get_context のデータセット: {', '.join(datasets)}")
        print(f"12 月の明細の件数: {n_dec.structured_content['rows'] if not n_dec.is_error else text(n_dec)}")
        print(
            f"calendar.events の件数: {n_cal.structured_content['rows'] if not n_cal.is_error else 'error: ' + text(n_cal)[:120]}"
        )
        print(
            f"calendar.events の件名: {'error: ' + text(title)[:120] if title.is_error else title.structured_content['rows']}"
        )

        for name in ("health_2026-12.csv", "calendar_2026.csv"):
            r = httpx.put(f"{URL}/inbox/{name}", content=(PHONE / name).read_bytes(), timeout=120)
            d = r.json()
            print(f"PUT /inbox/{name} -> {r.status_code}: {(d.get('errors') or d.get('warnings') or [''])[0][:110]}")
        r = httpx.post(f"{URL}/ingest", timeout=600).json()
        print(
            f"POST /ingest: 入れた {r['ingested']}、止めた {[f['file'] for f in r['failed']]}、版の違い {sorted(r['stale'])}"
        )

        lint = subprocess.run(
            ["docker", "exec", NAME, ".venv/bin/python", "-m", "pdp", "lint"],
            capture_output=True,
            text=True,
            check=False,
        )
        print(f"pdp lint (コンテナの中) -> 終了コード {lint.returncode}")
        for line in lint.stdout.splitlines():
            if line.startswith(("error", "warn")):
                print(f"  {line[:150]}")
    finally:
        subprocess.run(["docker", "rm", "-f", NAME], capture_output=True, check=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""運用の練習: 12 月の 1 か月を、ダミーデータで通しで動かす。結果は OPERATIONS.md に書いた。

    ./scripts/emulator/up.sh        # 初回 (RustFS と REST カタログを落とす)
    uv run python scripts/drill/run.py

    docker build -t pdp:dev .       # コンテナで試すとき (Cloudflare Containers と同じイメージ)
    uv run python scripts/drill/run.py --pdp docker

エミュレータのデータは消して作り直す。使うもの:
- エミュレータ (RustFS + Iceberg REST カタログ) を State の置き場所に (S3 Tables / Basin Catalog の代わり)
- `pdp mcp --http --allow-ingest` を手元のプロセスか (既定)、Docker のコンテナで (--pdp docker)。Cloudflare Containers の代わり。
  コンテナのときは、.drill/home/ (patch を当てていくコンテキスト) を読み取り専用でマウントする
- `wrangler dev` の Worker を入口に (スマホからのアップロード、cron、MCP の中継)
- コンテキストとパイプラインは .drill/home/ のコピーを使い、scripts/drill/changes/*.patch を順に当てる (PR の代わり)

各ステップに期待する結果を書いてあり、違えば最後に一覧を出して終了コード 1 で終わる。
"""

import argparse
import asyncio
import json
import os
import pathlib
import secrets
import shutil
import subprocess
import sys
import time

import httpx2 as httpx
from mcp import Client
from mcp.client.streamable_http import streamable_http_client
from mcp.shared._httpx_utils import create_mcp_http_client

ROOT = pathlib.Path(__file__).resolve().parent.parent.parent
WORK = ROOT / ".drill"
HOME = WORK / "home"
PHONE = WORK / "phone"
CHANGES = ROOT / "scripts" / "drill" / "changes"
PDP_PORT, WORKER_PORT = 8765, 8787
IMAGE, CONTAINER = "pdp:dev", "pdp-drill"
WORKER = f"http://127.0.0.1:{WORKER_PORT}"
TOKEN = secrets.token_urlsafe(24)
# 親の PDP_* (backend の設定) は引き継がない。profile は環境変数にない値だけを足すので、残すと演習がほかの置き場所に書く
ENV = {k: v for k, v in os.environ.items() if not k.startswith("PDP_")}
ENV |= {"PDP_PROFILE": "emulator", "PDP_HOME": str(HOME), "UV_NO_PROGRESS": "1"}
surprises: list[str] = []


def scene(title: str) -> None:
    print(f"\n\033[1m## {title}\033[0m")


def say(text: str) -> None:
    print(f"\n{text}")


def expect(ok: bool, what: str) -> None:
    print(f"  {'✓' if ok else '✗ 想定と違う:'} {what}")
    if not ok:
        surprises.append(what)


def pdp(*args: str, show: bool = True) -> subprocess.CompletedProcess:
    r = subprocess.run(
        [sys.executable, "-m", "pdp", *args], env=ENV, cwd=ROOT, capture_output=True, text=True, check=False
    )
    if show:
        print(f"$ pdp {' '.join(args)}")
        out = (r.stdout + r.stderr).rstrip()
        print("\n".join("  " + line for line in out.splitlines()))
    return r


def put(name: str) -> httpx.Response:
    body = (PHONE / name).read_bytes()
    r = httpx.put(f"{WORKER}/inbox/{name}", content=body, headers={"authorization": f"Bearer {TOKEN}"}, timeout=120)
    print(f"$ PUT /inbox/{name} ({len(body)} バイト) -> {r.status_code}")
    data = r.json()
    for key in ("table", "rows", "period", "stored"):
        if data.get(key):
            print(f"  {key}: {data[key]}")
    for e in data.get("errors", []):
        print(f"  error: {e}")
    for w in data.get("warnings", []):
        print(f"  warn:  {w}")
    return r


def post_ingest(reprocess: bool = False) -> dict:
    url = f"{WORKER}/ingest" + ("?reprocess=1" if reprocess else "")
    r = httpx.post(url, headers={"authorization": f"Bearer {TOKEN}"}, timeout=600)
    data = r.json()
    print(f"$ POST /ingest{'?reprocess=1' if reprocess else ''} -> {r.status_code}")
    for line in data["log"]:
        print(f"  {line}")
    return data


def apply_patch(name: str) -> None:
    patch = CHANGES / name
    print(f"$ patch -p1 < scripts/drill/changes/{name}")
    files = [line[6:] for line in patch.read_text().splitlines() if line.startswith("+++ b/")]
    subprocess.run(["patch", "-s", "-p1", "-d", str(HOME)], stdin=patch.open(), check=True)
    print(f"  変えたファイル: {', '.join(files)}")


async def _mcp(calls: list[tuple[str, dict]]) -> list:
    http = create_mcp_http_client(headers={"authorization": f"Bearer {TOKEN}"})
    async with Client(streamable_http_client(f"{WORKER}/mcp", http_client=http)) as client:
        return [await client.call_tool(name, args) for name, args in calls]


def mcp(name: str, args: dict, show_args: bool = True):
    r = asyncio.run(_mcp([(name, args)]))[0]
    print(f"$ MCP {name}({json.dumps(args, ensure_ascii=False) if show_args else '...'})")
    if r.is_error:
        print(f"  error: {''.join(c.text for c in r.content)}")
    elif r.structured_content:
        sc = r.structured_content
        print(f"  columns: {sc['columns']}")
        for row in sc["rows"][:12]:
            print(f"  {row}")
        for key in ("caveats", "excluded_caveats"):
            for c in sc.get(key, []):
                print(f"  {key[:-1]}: [{c['id']}] {c['note'][:60]}…")
    return r


def wait_http(url: str, seconds: int = 90) -> None:
    for _ in range(seconds * 2):
        try:
            httpx.get(url, timeout=2)
            return
        except httpx.HTTPError:
            time.sleep(0.5)
    raise RuntimeError(f"起動しない: {url}")


def start_pdp(mode: str, log) -> subprocess.Popen:
    if mode == "local":
        cmd = [sys.executable, "-m", "pdp", "mcp", "--http", f"127.0.0.1:{PDP_PORT}", "--allow-ingest"]
        return subprocess.Popen(cmd, env=ENV, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
    subprocess.run(["docker", "rm", "-f", CONTAINER], capture_output=True, check=False)
    image = subprocess.run(
        ["docker", "image", "inspect", IMAGE, "--format", "{{.Id}} {{.Size}}"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split()
    print(f"コンテナ {CONTAINER}: イメージ {IMAGE} ({image[0][7:19]}、{int(image[1]) / 1e9:.2f} GB)")
    cmd = [
        "docker", "run", "--rm", "--name", CONTAINER, "--network", "host",
        "-e", "PDP_PROFILE=emulator", "-e", "PDP_HOME=/drill", "-v", f"{HOME}:/drill:ro",
        IMAGE, ".venv/bin/python", "-m", "pdp", "mcp", "--http", f"127.0.0.1:{PDP_PORT}", "--allow-ingest",
    ]  # fmt: skip
    return subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT)


def setup(mode: str, procs: list[subprocess.Popen]) -> None:
    """起動したプロセスは、すぐ procs に足す (途中で失敗しても main の finally が止められるように)。"""
    scene("準備: エミュレータを空にして、11 月までのデータを入れる")
    shutil.rmtree(WORK, ignore_errors=True)
    HOME.mkdir(parents=True)
    for d in ("context", "pipelines"):
        shutil.copytree(ROOT / d, HOME / d)
    # 11 月までの分は .drill の中に作り直す (リポジトリの inbox/ は書き換えず、そこに足したファイルにも左右されない)
    inbox = HOME / "inbox"
    subprocess.run([sys.executable, "scripts/gen_synthetic.py", str(inbox)], cwd=ROOT, check=True, capture_output=True)
    subprocess.run(
        [sys.executable, "scripts/drill/gen_dummy.py", str(PHONE), "--base", str(inbox)], cwd=ROOT, check=True
    )

    subprocess.run(["scripts/emulator/down.sh"], cwd=ROOT, env=ENV, check=True, capture_output=True)
    for p in (".emulator/rustfs-data", ".emulator/rest-catalog/catalog.db"):
        shutil.rmtree(ROOT / p, ignore_errors=True) if (ROOT / p).is_dir() else (ROOT / p).unlink(missing_ok=True)
    subprocess.run(["scripts/emulator/up.sh"], cwd=ROOT, env=ENV, check=True, capture_output=True)
    pdp("push-raw", show=False)
    pdp("ingest", show=False)
    pdp("sync-docs", show=False)
    pdp("catalog")

    log = (WORK / "pdp-http.log").open("w")
    procs.append(start_pdp(mode, log))
    wait_http(f"http://127.0.0.1:{PDP_PORT}/healthz")
    wlog = (WORK / "wrangler.log").open("w")
    procs.append(subprocess.Popen(
        [
            "npx", "wrangler", "dev", "--port", str(WORKER_PORT), "--test-scheduled",
            "--var", f"MCP_TOKEN:{TOKEN}", "--var", f"PDP_ORIGIN:http://127.0.0.1:{PDP_PORT}",
        ],
        cwd=ROOT / "cloudflare",
        stdout=wlog,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    ))  # fmt: skip
    wait_http(f"{WORKER}/healthz")
    where = "Docker のコンテナの pdp mcp --http" if mode == "docker" else "手元の pdp mcp --http"
    say(f"Worker (wrangler dev) → {where} → エミュレータ、とつないだ。")


def drill() -> None:
    scene("12/10 夜: スマホから、家計簿の途中のエクスポートを送る")
    r = httpx.put(f"{WORKER}/inbox/money_2026-12.csv", content=b"x", headers={"authorization": "Bearer wrong"})
    expect(r.status_code == 401, f"違うトークンは断られる ({r.status_code})")
    r = put("money_2026-12.csv")
    expect(r.status_code == 200 and r.json()["rows"] == 27, "検査を通って raw に置かれる (27 行)")

    say("夜の cron (Worker の scheduled) が取り込みを走らせる。")
    r = httpx.get(f"{WORKER}/cdn-cgi/handler/scheduled", timeout=120)
    print(f"$ GET /cdn-cgi/handler/scheduled -> {r.status_code}")
    for _ in range(60):  # scheduled は waitUntil で、取り込みの終わりを待たずに返る
        out = pdp("history", "finance.transactions", show=False).stdout.splitlines()
        if "money_2026-12.csv" in out[-1]:
            break
        time.sleep(1)
    print(f"  pdp history finance.transactions の最後: {out[-1].strip()}")
    expect("money_2026-12.csv" in out[-1], "cron で 12 月の途中の分が入った")

    say("エージェントに「今月ここまでの支出は、先月の同じ時期と比べてどうか」と聞かれた想定で、MCP を呼ぶ。")
    mcp("query_metric", {"name": "spending_jpy", "start": "2026-12-01", "end": "2026-12-10"})
    mcp("query_metric", {"name": "spending_jpy", "start": "2026-11-01", "end": "2026-11-10"})

    scene("12/31: ヘルスケアの 12 月分を送る (アプリが更新されていた)")
    r = put("health_2026-12.csv")
    expect(r.status_code == 422, "体重が全部 NULL になるので、検査で止まり、raw には置かれない")
    say("元ファイルを見ると、体重が 66.2kg のように単位つきになっていた。パイプラインを直す。")
    apply_patch("01-health-weight-unit.patch")
    r = put("health_2026-12.csv")
    expect(r.status_code == 200, "直したパイプラインで検査を通る")

    scene("12/31: 家計簿の 12 月分を取り直して送る (これもアプリが更新されていた)")
    r = put("money_2026-12_full.csv")
    expect(r.status_code == 422, "日付の形式が変わっていて、変換できない")
    apply_patch("02-money-date-format.patch")
    r = put("money_2026-12_full.csv")
    expect(
        r.status_code == 422 and any("money_2026-12.csv" in e for e in r.json()["errors"]),
        "途中のエクスポートと ID が重なるので止まる (ファイル名が違うので置き換えにならない)",
    )
    say("途中のエクスポートは、12 月分の取り直しに含まれている。PC で前のファイルを外してから送り直す。")
    pdp("forget", "money_2026-12.csv")
    r = put("money_2026-12_full.csv")
    expect(
        r.status_code == 200 and any("医療" in w for w in r.json()["warnings"]),
        "通る。新しいカテゴリ「医療」の注意つき",
    )

    scene("1/1 朝: 取り込み")
    d = post_ingest()
    expect(sorted(d["ingested"]) == ["health_2026-12.csv", "money_2026-12_full.csv"], "12 月分の 2 ファイルが入る")
    expect(
        set(d["stale"]) == {"finance.transactions", "health.daily"}, "直す前のパイプラインで入った 1〜11 月分を知らせる"
    )
    pdp("lint")

    say("lint の指摘を直す: 医療の説明を足し、古いパイプラインの分を入れ直す。")
    apply_patch("03-category-medical.patch")
    d = post_ingest(reprocess=True)
    expect(len(d["ingested"]) == 22 and not d["stale"], "1〜11 月の 22 ファイルを入れ直す")
    r = pdp("lint")
    expect(r.returncode == 0 and "warn 0" in r.stdout, "lint がきれいになる")
    r = pdp("metric", "spending_jpy", "--by", "month", "--from", "2026-10-01")
    expect("2026-12-01" in r.stdout, "12 月の支出が月別に出る")

    scene("1/2: 新しいデータソース (カレンダー) を足す")
    r = put("calendar_2026.csv")
    expect(r.status_code == 422, "まだパイプラインがないので受け付けない")
    say("パイプライン、データセット (件名は secret)、関係、検証済みのクエリ、用語を足す。")
    apply_patch("04-add-calendar.patch")
    r = pdp("lint")
    expect(r.returncode == 1, "取り込む前なので、テーブルがないと lint が言う")
    r = put("calendar_2026.csv")
    expect(r.status_code == 200, "受け付ける")
    d = post_ingest()
    expect(d["ingested"] == ["calendar_2026.csv"], "カレンダーが入る")
    pdp("sync-docs")
    r = pdp("lint")
    expect(r.returncode == 0 and "warn 0" in r.stdout, "lint がきれいになる")

    scene("1/2: エージェントに分析させる (Worker 経由の MCP)")
    r = asyncio.run(_mcp([("get_context", {})]))[0]
    ctx = "".join(c.text for c in r.content)
    print(f"$ MCP get_context -> {len(ctx)} 文字")
    for line in ctx.splitlines():
        if line.startswith("- 期間:") or "`title`" in line:
            print(f"  {line}")
    expect("secret: エージェントには見せない" in ctx, "件名は secret とだけ書かれ、値の例は出ない")
    mcp("query_metric", {"name": "spending_jpy", "by": ["month"], "start": "2026-10-01"})
    r = mcp("query_metric", {"name": "avg_weight_kg", "by": ["month"], "start": "2026-10-01"})
    expect(r.structured_content["rows"][-1][1] is not None, "12 月の体重も読めている (単位つきの形式を直した分)")
    r = mcp("query_metric", {"name": "savings_rate", "by": ["month"], "start": "2026-10-01"})
    jump = r.structured_content["rows"][-1][1]
    expect(jump > 0.5, f"12 月の貯蓄率が跳ねている ({jump})")

    say("貯蓄率が跳ねた理由を、エージェントが調べる。")
    mcp(
        "run_sql",
        {
            "sql": "SELECT date_trunc('month', txn_date)::DATE AS month, merchant, SUM(amount_jpy) AS jpy "
            "FROM model.transactions WHERE category = '収入' AND txn_date >= DATE '2026-10-01' "
            "GROUP BY ALL ORDER BY ALL"
        },
    )
    say(
        "12 月は賞与が入っていた。context は「収入 = 給与」と書いていたので、直して caveat を足す (エージェントが PR を出す想定)。"
    )
    apply_patch("05-bonus-caveat.patch")
    r = pdp("lint")
    expect(r.returncode == 0 and "warn 0" in r.stdout, "lint は通る")
    r = mcp("query_metric", {"name": "savings_rate", "by": ["month"], "start": "2026-10-01"})
    expect([c["id"] for c in r.structured_content["caveats"]] == ["bonus-december"], "貯蓄率に、賞与の注意が添えられる")
    r = mcp("query_metric", {"name": "spending_jpy", "start": "2026-12-01"})
    expect(not r.structured_content["caveats"], "支出には添えない (metrics で絞った)")

    mcp("query_metric", {"name": "work_hours_in_meetings", "by": ["month"], "start": "2026-10-01"})
    say("検証済みのクエリ「仕事の予定が多い日は、外食が増えるか」(gen_dummy.py がわざと入れた傾向を見つけられるか)。")
    q = (HOME / "context" / "queries" / "busy_days_eating_out.sql").read_text()
    print(f"  ({len(q.splitlines())} 行の SQL)")
    mcp("run_sql", {"sql": q}, show_args=False)

    say("件名を読もうとすると断られる。")
    tries = [
        ("run_sql", {"sql": "SELECT title FROM model.events LIMIT 3"}),
        ("run_sql", {"sql": "SELECT * FROM lake.calendar.events LIMIT 3"}),
        ("run_sql", {"sql": "SELECT * FROM read_csv('s3://raw/inbox/calendar_2026.csv')"}),
        ("query_metric", {"name": "event_count", "where": "title LIKE '%佐藤%'"}),
    ]
    for name, args in tries:
        expect(mcp(name, args).is_error, f"{name} で件名に触れない")

    say("自分 (CLI) からは件名も読める。")
    pdp("sql", "SELECT title, COUNT(*) AS n FROM calendar.events GROUP BY ALL ORDER BY n DESC LIMIT 3")

    scene("振り返り: 何が起きたかは Iceberg のスナップショットに残っている")
    r = pdp("history", "finance.transactions", show=False)
    lines = r.stdout.splitlines()
    print("$ pdp history finance.transactions (12 月の分)")
    for line in lines:
        if "2026-12" in line.split()[-1] or "外した" in line:
            print(f"  {line}")
    print(f"  ほか、入れ直し (reprocess) が {sum('(reprocess)' in x for x in lines)} スナップショット")
    pdp("catalog")
    d = post_ingest()
    expect(not d["ingested"] and not d["failed"], "もう一度取り込んでも何も変わらない (忘れたファイルも入らない)")


def main() -> int:
    a = argparse.ArgumentParser()
    a.add_argument("--pdp", choices=["local", "docker"], default="local", help="pdp mcp --http をどこで動かすか")
    mode = a.parse_args().pdp
    procs: list[subprocess.Popen] = []
    try:
        setup(mode, procs)
        drill()
    finally:
        for p in procs:
            try:
                os.killpg(p.pid, 15) if p.args[0] == "npx" else p.terminate()
            except ProcessLookupError:
                pass
        if mode == "docker":
            subprocess.run(["docker", "rm", "-f", CONTAINER], capture_output=True, check=False)
        subprocess.run(["scripts/emulator/down.sh"], cwd=ROOT, capture_output=True, check=False)
    print(f"\n想定と違ったこと: {len(surprises)} 件")
    for s in surprises:
        print(f"  - {s}")
    return 1 if surprises else 0


if __name__ == "__main__":
    sys.exit(main())

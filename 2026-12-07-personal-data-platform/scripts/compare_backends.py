"""2 つの backend で、同じ metric と検証済みのクエリが同じ答えになるかを比べる。移行の確認に使う。

    uv run python scripts/compare_backends.py <profile A> <profile B>     # "local" は profile なし (ローカル)
    uv run python scripts/compare_backends.py forgotten                   # ローカルで forget したファイルが inbox/ にあるか

各 backend は別プロセスで開く (設定は環境変数なので、1 プロセスで切り替えない)。
"""

import datetime as dt
import decimal
import json
import os
import subprocess
import sys
import time


def dump() -> None:
    from pdp import context, lake

    t0 = time.time()
    ctx, con, _cat = context.open_session(sandbox=True)
    opened = time.time() - t0

    def rows(sql):
        out = []
        for r in lake.run_select(con, sql).fetchall():
            out.append(
                [
                    v.isoformat()
                    if isinstance(v, dt.date)
                    else round(float(v), 6)
                    if isinstance(v, (float, decimal.Decimal))
                    else v
                    for v in r
                ]
            )
        return out

    result = {"backend": lake.backend().name, "results": {}}
    t0 = time.time()
    for ds in ctx.datasets:
        result["results"][f"rows:{ds['source']}"] = rows(f"SELECT COUNT(*) FROM {ds['source']}")
    for _, m in ctx.metrics():
        for by in ([], ["month"]):
            c = context.compile_metric(ctx, m["name"], by=by)
            result["results"][f"metric:{m['name']}:{','.join(by) or 'all'}"] = rows(c.sql)
    for q in ctx.queries:
        result["results"][f"query:{q['path']}"] = rows(q["sql"])
    result["seconds"] = {"open": round(opened, 2), "queries": round(time.time() - t0, 2)}
    print(json.dumps(result, ensure_ascii=False))


def _local_env() -> dict:
    """ローカルを開く環境変数。親の PDP_* (backend の設定) は引き継がず、置き場所 (PDP_HOME) だけ残す。

    移行先の鍵は profile にない値を環境変数で渡すことがあるので、移行先の側 (profile を指定したとき) はそのまま渡す。
    """
    return {k: v for k, v in os.environ.items() if not k.startswith("PDP_") or k == "PDP_HOME"}


def forgotten() -> None:
    """ローカルで pdp forget したファイルが、同じ中身のまま inbox/ に残っていたら止める (移行先では台帳がないので入ってしまう)。"""
    import hashlib

    env = _local_env()
    os.environ.clear()
    os.environ.update(env)
    from pdp import ingest, lake

    cat = lake.catalog(lake.backend())
    left = []
    for name in lake.table_names(cat):
        _files, gone = ingest.file_state(cat.load_table(name))
        for fname, sha in gone.items():
            f = lake.ROOT / "inbox" / fname
            if f.is_file() and hashlib.sha256(f.read_bytes()).hexdigest() == sha:
                left.append(f"{name}: inbox/{fname}")
    if left:
        sys.exit(
            "ローカルで forget したファイルが inbox/ に残っている。inbox/ の外に移してから実行する:\n  "
            + "\n  ".join(left)
        )
    print("なし")


def run(profile: str) -> dict:
    env = _local_env() if profile == "local" else {**os.environ, "PDP_PROFILE": profile}
    out = subprocess.run([sys.executable, __file__, "dump"], env=env, capture_output=True, text=True, check=True)
    return json.loads(out.stdout.strip().splitlines()[-1])


def main() -> int:
    a_name, b_name = sys.argv[1:3]
    a, b = run(a_name), run(b_name)
    keys = sorted(set(a["results"]) | set(b["results"]))
    diff = [k for k in keys if a["results"].get(k) != b["results"].get(k)]
    for k in diff:
        print(f"違う: {k}\n  {a_name}: {a['results'].get(k)}\n  {b_name}: {b['results'].get(k)}")
    print(f"{len(keys) - len(diff)}/{len(keys)} 件が一致 ({a_name}: {a['backend']} vs {b_name}: {b['backend']})")
    for name, r in ((a_name, a), (b_name, b)):
        print(f"  {name}: 接続 {r['seconds']['open']} 秒、{len(keys)} 件の集計 {r['seconds']['queries']} 秒")
    return 1 if diff else 0


if __name__ == "__main__":
    if sys.argv[1:] == ["dump"]:
        dump()
    elif sys.argv[1:] == ["forgotten"]:
        forgotten()
    else:
        sys.exit(main())

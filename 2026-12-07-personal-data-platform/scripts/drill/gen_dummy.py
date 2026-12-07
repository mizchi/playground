"""運用の練習 (12 月) で、スマホから送るダミーのファイルを作る。1 月〜11 月は scripts/gen_synthetic.py の inbox/ を使う。

    uv run python scripts/drill/gen_dummy.py <出力先> [--base inbox]

作るもの (どれも、わざと運用で起きそうな癖を入れてある):
- money_2026-12.csv       12/1〜12/10 の途中のエクスポート (いつもの形式)
- money_2026-12_full.csv  12 月分の取り直し。アプリの更新で日付が 2026-12-01 の形になった。
                          ファイル名も変わったので、途中のエクスポートと ID が重なる。新しいカテゴリ「医療」がある
- health_2026-12.csv      アプリの更新で、体重が "66.2kg" のように単位つきになった
- calendar_2026.csv       新しく足すデータソース (カレンダーのエクスポート、1 月〜12 月)。件名に人の名前が入る。
                          わざと「外食した日は予定が多い」傾向を入れてある (予定が多い日に外食が増えるか、を後で聞く)
"""

import argparse
import csv
import datetime as dt
import pathlib
import random

rng = random.Random(20261231)
MONEY_FIELDS = ["ID", "日付", "内容", "金額", "口座", "カテゴリ", "振替"]
PEOPLE = ["佐藤", "鈴木", "高橋", "田中", "伊藤", "渡辺"]


def read_csv(path: pathlib.Path) -> list[dict]:
    with path.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def write_csv(path: pathlib.Path, fields: list[str], rows: list[dict]) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(rows)


def december(base: pathlib.Path):
    nov = read_csv(base / "money_2026-11.csv")
    card_nov = -sum(int(r["金額"]) for r in nov if r["口座"] in ("旧カード", "新カード"))
    seq = max(int(r["ID"][1:]) for r in nov)
    money, health = [], []

    def add(d, merchant, amount, account, category, transfer=False):
        nonlocal seq
        seq += 1
        money.append(
            {
                "ID": f"T{seq:06d}",
                "日付": d,
                "内容": merchant,
                "金額": amount,
                "口座": account,
                "カテゴリ": category,
                "振替": 1 if transfer else 0,
            }
        )

    for day in range(1, 32):
        d = dt.date(2026, 12, day)
        weekend = d.weekday() >= 5
        sleep = int(rng.gauss(400, 45) + (35 if weekend else 0))
        steps = int(max(500, rng.gauss(7200, 2300) - (1500 if weekend else 0)) * 1.1)
        weight = f"{66.0 - 0.006 * day + rng.gauss(0, 0.35):.1f}kg" if rng.random() < 0.45 else ""
        health.append(
            {"date": d.isoformat(), "steps": steps, "sleep_min": sleep, "weight_kg": weight, "source": "watch_v2"}
        )

        if day == 3:
            add(d, "音楽配信", -1_080, "新カード", "サブスク")
        if day == 10:
            add(d, "カード引き落とし", -card_nov, "普通預金", "カード引き落とし", transfer=True)
        if day == 15:
            add(d, "動画配信", -1_490, "新カード", "サブスク")
        if day == 20:
            add(d, "AI アシスタント", -3_000, "新カード", "サブスク")
        if day == 25:
            add(d, "給与 サンプル株式会社", 352_000, "普通預金", "収入")
            add(d, "賞与 サンプル株式会社", 520_000, "普通預金", "収入")
        if day == 26:
            add(d, "貯蓄預金へ", -50_000, "普通預金", "振替", transfer=True)
            add(d, "普通預金から", 50_000, "貯蓄預金", "振替", transfer=True)
        if day == 27:
            add(d, "家賃", -98_000, "普通預金", "住居")
        if day in (8, 22):
            add(d, "歯科医院", -rng.choice([3_200, 4_100]), "新カード", "医療")
        for _ in range(rng.choice([0, 1, 1, 2, 2, 3])):
            add(d, rng.choice(["スーパー", "コンビニ", "八百屋"]), -rng.randrange(300, 4000, 10), "新カード", "食費")
        if rng.random() < (0.65 if sleep < 360 else 0.3) + (0.15 if day >= 18 else 0):  # 年末は忘年会が増える
            add(
                d,
                rng.choice(["定食屋", "ラーメン", "カフェ", "居酒屋"]),
                -rng.randrange(900, 6000, 10),
                "新カード",
                "外食",
            )
        if rng.random() < 0.35:
            add(d, "交通 IC チャージ", -rng.choice([1000, 2000, 3000]), "新カード", "交通")
        if rng.random() < 0.12:
            add(d, "書店", -rng.randrange(800, 4500, 10), "新カード", "書籍")
    return money, health


def calendar(base: pathlib.Path, money: list[dict]) -> list[dict]:
    eat_out = set()
    for path in sorted(base.glob("money_2026-*.csv")):
        for r in read_csv(path):
            if r["カテゴリ"] == "外食":
                eat_out.add(r["日付"].replace("/", "-"))
    for r in money:
        if r["カテゴリ"] == "外食":
            eat_out.add(r["日付"])

    rows, uid = [], 0
    d = dt.date(2026, 1, 1)
    while d <= dt.date(2026, 12, 31):
        holiday = (d.month, d.day) in {(1, 1), (1, 2), (1, 3), (12, 29), (12, 30), (12, 31)}
        weekday = d.weekday() < 5 and not holiday
        n = rng.choice([0, 1, 1, 2, 2, 3] if weekday else [0, 0, 0, 1])
        if d.isoformat() in eat_out and rng.random() < 0.6:
            n += rng.choice([1, 2])  # わざと入れた傾向
        hour = 9
        for _ in range(n):
            uid += 1
            hour = min(hour + rng.choice([0, 1, 2]), 19)
            minutes = rng.choice([30, 30, 60, 60, 90])
            start = dt.datetime.combine(d, dt.time(hour, rng.choice([0, 30])))
            end = start + dt.timedelta(minutes=minutes)
            if weekday:
                title, cal = rng.choice(
                    [
                        (f"{rng.choice(PEOPLE)}さんと 1on1", "仕事"),
                        ("定例", "仕事"),
                        (f"{rng.choice(PEOPLE)}さんと打ち合わせ", "仕事"),
                        ("レビュー", "仕事"),
                        (f"{rng.choice(PEOPLE)}さんと会食", "仕事"),
                    ]
                )
            else:
                title, cal = rng.choice(
                    [("歯医者", "私用"), (f"{rng.choice(PEOPLE)}さんとランチ", "私用"), ("ジム", "私用")]
                )
            rows.append(
                {
                    "UID": f"evt-{uid:05d}@calendar.example",
                    "日付": d.isoformat(),
                    "開始": start.strftime("%H:%M"),
                    "終了": end.strftime("%H:%M"),
                    "件名": title,
                    "カレンダー": cal,
                }
            )
            hour = end.hour + 1
        d += dt.timedelta(days=1)
    return rows


def main() -> None:
    a = argparse.ArgumentParser()
    a.add_argument("out")
    a.add_argument("--base", default="inbox", help="1 月〜11 月の元ファイル (gen_synthetic.py の出力)")
    args = a.parse_args()
    out, base = pathlib.Path(args.out), pathlib.Path(args.base)
    out.mkdir(parents=True, exist_ok=True)

    money, health = december(base)
    partial = [dict(r, 日付=r["日付"].strftime("%Y/%m/%d")) for r in money if r["日付"].day <= 10]
    write_csv(out / "money_2026-12.csv", MONEY_FIELDS, partial)
    full = [dict(r, 日付=r["日付"].isoformat()) for r in money]
    write_csv(out / "money_2026-12_full.csv", MONEY_FIELDS, full)
    write_csv(out / "health_2026-12.csv", ["date", "steps", "sleep_min", "weight_kg", "source"], health)
    cal = calendar(base, full)
    write_csv(out / "calendar_2026.csv", ["UID", "日付", "開始", "終了", "件名", "カレンダー"], cal)
    print(f"{out}/: 家計簿 途中 {len(partial)} 行 / 12 月分 {len(full)} 行、健康 {len(health)} 行、予定 {len(cal)} 件")


if __name__ == "__main__":
    main()

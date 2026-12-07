"""実データの代わりに、家計簿アプリとヘルスケアアプリの月次エクスポート (CSV) を inbox/ に書き出す。

わざと「文脈を知らないと集計を誤る」癖を入れてある。癖の説明は context/ 側にだけ書く。

- 金額は符号つき (出金がマイナス)。給与と返品はプラス
- 銀行からのカード引き落としと、普通預金から貯蓄預金への移動は振替
- 2026-06-01〜06-14 はカード切替で、新カードの取引が旧カードにも重複して取り込まれている
- 2026-06-01 に歩数計を band_v1 から watch_v2 に替えた (watch_v2 は 1 割ほど多く出る)
- 2026-08-10〜08-16 は歩数計を着けておらず、行がない
- 体重は測った日だけ値がある
- 睡眠はその日の朝に目覚めた分 (前の晩の睡眠)。前の晩が 6 時間未満だと、その日に外食しやすい
"""

import csv
import datetime as dt
import pathlib
import random
import sys
from collections import defaultdict

START = dt.date(2026, 1, 1)
END = dt.date(2026, 11, 30)
CARD_SWITCH = dt.date(2026, 6, 1)
DUP_END = dt.date(2026, 6, 14)
NOT_WORN = (dt.date(2026, 8, 10), dt.date(2026, 8, 16))

rng = random.Random(20261207)


def days():
    d = START
    while d <= END:
        yield d
        d += dt.timedelta(days=1)


def gen_health():
    rows = {}
    for i, d in enumerate(days()):
        weekend = d.weekday() >= 5
        sleep = int(rng.gauss(400, 45) + (35 if weekend else 0))
        if NOT_WORN[0] <= d <= NOT_WORN[1]:
            rows[d] = {"_sleep": sleep}  # CSV には出さない。翌日の外食の確率にだけ使う
            continue
        device = "band_v1" if d < CARD_SWITCH else "watch_v2"
        steps = max(500, rng.gauss(7200, 2300) - (1500 if weekend else 0))
        if device == "watch_v2":
            steps *= 1.1
        weight = ""
        if rng.random() < 0.45:
            weight = f"{68.6 - 0.006 * i + rng.gauss(0, 0.35):.1f}"
        rows[d] = {
            "date": d.isoformat(),
            "steps": int(steps),
            "sleep_min": sleep,
            "weight_kg": weight,
            "source": device,
            "_sleep": sleep,
        }
    return rows


def gen_money(health):
    rows = []
    card_total = defaultdict(int)  # 利用月 -> 金額 (引き落とし額)
    card_total[(2025, 12)] = 92_340
    seq = 0

    def add(d, merchant, amount, account, category, transfer=False):
        nonlocal seq
        seq += 1
        rows.append(
            {
                "ID": f"T{seq:06d}",
                "日付": d.strftime("%Y/%m/%d"),
                "内容": merchant,
                "金額": amount,
                "口座": account,
                "カテゴリ": category,
                "振替": 1 if transfer else 0,
            }
        )
        if account in ("旧カード", "新カード"):
            card_total[(d.year, d.month)] += -amount

    def card(d, merchant, amount, category):
        account = "旧カード" if d < CARD_SWITCH else "新カード"
        add(d, merchant, amount, account, category)
        if CARD_SWITCH <= d <= DUP_END:
            # 家計簿アプリで旧カードを連携し直したとき、新カードの明細が旧カードにも入った
            nonlocal seq
            seq += 1
            rows.append({**rows[-1], "ID": f"T{seq:06d}", "口座": "旧カード"})

    for d in days():
        if d.day == 10:
            prev = (d.year, d.month - 1) if d.month > 1 else (d.year - 1, 12)
            add(d, "カード引き落とし", -card_total[prev], "普通預金", "カード引き落とし", transfer=True)
        if d.day == 25:
            add(d, "給与 サンプル株式会社", 352_000, "普通預金", "収入")
        if d.day == 26:
            add(d, "貯蓄預金へ", -50_000, "普通預金", "振替", transfer=True)
            add(d, "普通預金から", 50_000, "貯蓄預金", "振替", transfer=True)
        if d.day == 27:
            add(d, "家賃", -98_000, "普通預金", "住居")
        if d.day == 3:
            card(d, "音楽配信", -1_080, "サブスク")
        if d.day == 15:
            card(d, "動画配信", -1_490, "サブスク")
        if d.day == 20:
            card(d, "AI アシスタント", -3_000, "サブスク")

        for _ in range(rng.choice([0, 1, 1, 2, 2, 3])):
            card(d, rng.choice(["スーパー", "コンビニ", "八百屋"]), -rng.randrange(300, 4000, 10), "食費")
        # health[d] の睡眠は、d の朝に目覚めた分 (= 前の晩の睡眠)
        p_eat_out = 0.65 if health[d]["_sleep"] < 360 else 0.3
        if rng.random() < p_eat_out:
            card(d, rng.choice(["定食屋", "ラーメン", "カフェ", "居酒屋"]), -rng.randrange(900, 6000, 10), "外食")
        if rng.random() < 0.35:
            card(d, "交通 IC チャージ", -rng.choice([1000, 2000, 3000]), "交通")
        if rng.random() < 0.12:
            card(d, "書店", -rng.randrange(800, 4500, 10), "書籍")
        if rng.random() < 0.15:
            card(d, "ドラッグストア", -rng.randrange(300, 3000, 10), "日用品")
        if rng.random() < 0.012:
            card(d, "家電量販店", -rng.randrange(20_000, 120_000, 100), "家電")
        if rng.random() < 0.02:
            card(d, "書店 (返品)", rng.randrange(800, 3000, 10), "書籍")
    return rows


def write_monthly(rows, key, prefix, fields, out):
    by_month = defaultdict(list)
    for r in rows:
        by_month[key(r)].append(r)
    for month, rs in sorted(by_month.items()):
        path = out / f"{prefix}_{month}.csv"
        with path.open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
            w.writeheader()
            w.writerows(rs)


def main():
    out = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "inbox")
    out.mkdir(parents=True, exist_ok=True)
    health = gen_health()
    money = gen_money(health)
    health_rows = [r for r in health.values() if "date" in r]
    write_monthly(
        health_rows, lambda r: r["date"][:7], "health", ["date", "steps", "sleep_min", "weight_kg", "source"], out
    )
    write_monthly(
        money,
        lambda r: r["日付"][:7].replace("/", "-"),
        "money",
        ["ID", "日付", "内容", "金額", "口座", "カテゴリ", "振替"],
        out,
    )
    print(f"wrote {len(money)} money rows, {len(health_rows)} health rows to {out}/")


if __name__ == "__main__":
    main()

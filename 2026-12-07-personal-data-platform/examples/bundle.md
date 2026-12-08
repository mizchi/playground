# データの文脈: personal

`pdp bundle` が 2026-12-08 に context/ と実データから生成した。手で直さず context/ を直す。

自分の家計と健康の記録。家計簿アプリとヘルスケアアプリの月次エクスポートから取り込む。

## 決まり

- 集計は、まず metrics を使う。metrics で表せないときだけ SQL を書く。
- 金額は円で、符号つき (出金がマイナス、入金がプラス)。「支出」は spending_jpy の定義に従う。
- is_transfer = true の行 (カード引き落とし、貯蓄への移動) は、支出にも収入にも数えない。
- 答えには、期間が重なる caveats を必ず添える。
- 「先月」「今年」などは、今日の日付ではなく、データの最終日を基準に解釈し、その日付を答えに書く。
- テーブルは `model.<dataset>` を使う。caveats の exclude を当て済み。生テーブル (`finance.*` など) は調査のときだけ。

## データセット

### `model.transactions`

銀行口座とクレジットカードの入出金の明細。

- 粒度: 1 行 = 1 件の入出金
- 期間: 2026-01-01 〜 2026-11-30 (923 行)
- 元: `finance.transactions` (Iceberg、11 スナップショット、最終取り込み 2026-12-08T07:22:34 `money_2026-11.csv`)、変換は `pipelines/finance.transactions.sql`
- 機微度: private

| 列 | 型 | 説明 |
|---|---|---|
| `txn_id` | string | 家計簿アプリが振った明細の ID。 |
| `txn_date` | date | 取引日。カードは利用日で、引き落とし日ではない。 |
| `account` | string | 口座。 値: `bank`: 普通預金 (給与の受け取り、家賃、カードの引き落とし); `savings`: 貯蓄預金; `card_old`: 旧カード (2026-05-31 まで); `card_new`: 新カード (2026-06-01 から) |
| `merchant` | string | 明細の内容 (店名など)。家計簿アプリの表記のまま。 |
| `category` | string | 家計簿アプリのカテゴリ。 値: `食費`: スーパー、コンビニなど; `外食`: 外食; `交通`: 交通系 IC のチャージ; `書籍`: 本。返品はプラスの金額で同じカテゴリに入る; `日用品`: 日用品; `家電`: 家電; `サブスク`: 毎月の定額サービス; `住居`: 家賃; `収入`: 給与; `振替`: 自分の口座間の移動 (is_transfer = true); `カード引き落とし`: 銀行からのカード代金の支払い (is_transfer = true)。中身はカード側の明細と同じ |
| `amount_jpy` | long | 金額 (円、符号つき)。出金はマイナス、入金 (給与、返品) はプラス。 |
| `is_transfer` | boolean | 自分の口座間の移動なら true。カード引き落としと貯蓄への移動。支出にも収入にも数えない。 |
| `_source_file` | string | 取り込んだ元のファイル名 |

metrics:

- `spending_jpy` = `-SUM(amount_jpy)` (条件: `NOT is_transfer AND category <> '収入'`): 支出 (円)。返品を差し引いた純額。振替と収入は除く。 別名: 支出、出費、使った金額、生活費。
- `income_jpy` = `SUM(amount_jpy)` (条件: `category = '収入' AND NOT is_transfer`): 収入 (円)。給与のみ。
- `savings_rate` = `ROUND(1 - (-SUM(amount_jpy) FILTER (WHERE NOT is_transfer AND category <> '収入')) / NULLIF(SUM(amount_jpy) FILTER (WHERE category = '収入' AND NOT is_transfer), 0), 3)`: 貯蓄率。1 - 支出 / 収入。給与日 (25 日) の前後で期間を切ると大きく振れるので、月単位以上で見る。
- `transaction_count` = `COUNT(*)` (条件: `NOT is_transfer`): 明細の件数 (振替を除く)。

### `model.daily`

1 日ごとの歩数、睡眠、体重。

- 粒度: 1 行 = 1 日。記録がない日は行がない
- 期間: 2026-01-01 〜 2026-11-30 (327 行)
- 元: `health.daily` (Iceberg、11 スナップショット、最終取り込み 2026-12-08T07:22:34 `health_2026-11.csv`)、変換は `pipelines/health.daily.sql`
- 機微度: private

| 列 | 型 | 説明 |
|---|---|---|
| `day` | date | 日付。睡眠はその日の朝に目覚めた分 (前の晩の睡眠)。 |
| `steps` | int | 歩数。 |
| `sleep_minutes` | int | 睡眠時間 (分)。前の晩に寝た分。 |
| `weight_kg` | double | 体重 (kg)。測った日だけ値があり、測らなかった日は NULL (0 ではない)。 |
| `device` | string | 記録した機器。 値: `band_v1`: 2026-05-31 まで; `watch_v2`: 2026-06-01 から |
| `_source_file` | string | 取り込んだ元のファイル名 |

metrics:

- `avg_steps` = `ROUND(AVG(steps))`: 1 日あたりの平均歩数 (記録がある日だけで平均)。
- `avg_sleep_hours` = `ROUND(AVG(sleep_minutes) / 60.0, 2)`: 1 日あたりの平均睡眠時間 (時間)。
- `avg_weight_kg` = `ROUND(AVG(weight_kg), 1)`: 平均体重 (kg)。測った日だけで平均。
- `days_recorded` = `COUNT(*)`: 記録がある日数。

## 関係

- `transactions.txn_date = daily.day`: 取引の日の健康記録。記録がない日があるので LEFT JOIN にする。「前の晩の睡眠」と「その日の支出」は同じ日付で結べる (day の睡眠は前の晩の分)。

## 注意 (caveats)

- **card-switch-duplicates** (transactions、2026-06-01 〜 2026-06-14、model の VIEW で除外済み): カードを切り替えたとき、家計簿アプリで旧カードを連携し直したら、新カードの明細が旧カードにも入った。この期間の旧カードの行は重複なので除く。
- **steps-device-change** (daily、列 steps、2026-06-01 〜 、答えに添える): 歩数計を band_v1 から watch_v2 に替えた。watch_v2 は同じ歩き方でも 1 割ほど多く出る。2026-06-01 をまたいで歩数を比べるときは割り引いて読む。
- **not-worn-trip** (daily、2026-08-10 〜 2026-08-16、答えに添える): 旅行中で歩数計を着けておらず、この期間は行がない (0 歩ではない)。平均は記録がある日だけで取っているので、期間の合計を日数で割った値とは違う。

## 用語

- **支出**: 生活のために出ていったお金。返品は差し引く。カード引き落としと貯蓄への移動は含めない (二重に数えないため)。metric は `spending_jpy`。
- **収入**: 給与。貯蓄預金からの移動は含めない。metric は `income_jpy`。
- **貯蓄率**: 1 - 支出 / 収入。metric は `savings_rate`。月単位以上で見る。
- **振替**: 自分の口座の間でお金を動かしただけのもの。`is_transfer = true`。
- **固定費**: 家賃 (`住居`) とサブスク (`サブスク`)。
- **変動費**: 支出のうち固定費以外。
- **前の晩の睡眠**: `model.daily` の `sleep_minutes`。その日の朝に目覚めた分なので、日付はずらさずに使う。

## 検証済みのクエリ

### 前の晩の睡眠が 6 時間未満の日は、外食が増えるか

```sql
-- question: 前の晩の睡眠が 6 時間未満の日は、外食が増えるか
-- verified: 2026-12-07
-- note: 睡眠の記録がない日は除く。1 日あたりの外食の回数と金額で比べる
WITH eat_out AS (
    SELECT txn_date AS day, COUNT(*) AS n, -SUM(amount_jpy) AS jpy
    FROM model.transactions
    WHERE category = '外食'
    GROUP BY ALL
)
SELECT
    d.sleep_minutes < 360 AS short_sleep,
    COUNT(*) AS days,
    ROUND(AVG(COALESCE(e.n, 0)), 2) AS eat_out_per_day,
    ROUND(AVG(COALESCE(e.jpy, 0))) AS eat_out_jpy_per_day
FROM model.daily AS d
LEFT JOIN eat_out AS e USING (day)
WHERE d.sleep_minutes IS NOT NULL
GROUP BY ALL
ORDER BY ALL
```

### 月別・カテゴリ別の支出はいくらか

```sql
-- question: 月別・カテゴリ別の支出はいくらか
-- verified: 2026-12-07
SELECT
    date_trunc('month', txn_date)::DATE AS month,
    category,
    -SUM(amount_jpy) AS spending_jpy
FROM model.transactions
WHERE NOT is_transfer
  AND category <> '収入'
GROUP BY ALL
ORDER BY month, spending_jpy DESC
```

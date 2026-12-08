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

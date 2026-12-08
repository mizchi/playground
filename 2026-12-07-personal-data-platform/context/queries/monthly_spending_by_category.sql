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

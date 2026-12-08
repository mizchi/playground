-- source: inbox/money_*.csv
-- 家計簿アプリの月次エクスポートを、列名と型を揃えて取り込む。意味づけ (振替の扱いなど) は context/ に書く。
SELECT
    "ID"                                 AS txn_id,
    strptime("日付", '%Y/%m/%d')::DATE   AS txn_date,
    CASE "口座"
        WHEN '普通預金' THEN 'bank'
        WHEN '貯蓄預金' THEN 'savings'
        WHEN '旧カード' THEN 'card_old'
        WHEN '新カード' THEN 'card_new'
        ELSE "口座"  -- 知らない口座は名前のまま残す (取り込みと lint が「context にない値」として知らせる)
    END                                  AS account,
    "内容"                               AS merchant,
    "カテゴリ"                           AS category,
    "金額"::BIGINT                       AS amount_jpy,
    "振替" = '1'                         AS is_transfer
FROM read_csv($source_file, header = true, all_varchar = true)

-- source: inbox/health_*.csv
-- ヘルスケアアプリの日次エクスポート。体重は測らなかった日は空文字なので NULL にする。
SELECT
    "date"::DATE                                AS day,
    "steps"::INTEGER                            AS steps,
    "sleep_min"::INTEGER                        AS sleep_minutes,
    TRY_CAST(NULLIF("weight_kg", '') AS DOUBLE) AS weight_kg,
    "source"                                    AS device
FROM read_csv($source_file, header = true, all_varchar = true)

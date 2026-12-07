"""同じ Iceberg テーブルを、DuckDB と PyIceberg (pyarrow) の 2 つのエンジンで読み、同じ答えになるかを見る。

State (データとスナップショット) は Iceberg 側にあり、エンジンは差し替えられる、の確認。
ついでに、どちらのエンジンからも過去のスナップショット (タイムトラベル) を読む。
"""

import pyarrow.compute as pc
from pyiceberg.expressions import And, EqualTo, GreaterThanOrEqual, LessThanOrEqual, Not

from pdp.lake import catalog, engine

cat = catalog()
t = cat.load_table("finance.transactions")
first = t.snapshots()[0]

# 2026-06 の支出。ただし caveat の除外は当てない (生テーブルで、エンジンの違いだけを見る)
where_sql = "NOT is_transfer AND category <> '収入' AND txn_date BETWEEN DATE '2026-06-01' AND DATE '2026-06-30'"
row_filter = And(
    Not(EqualTo("is_transfer", True)),
    Not(EqualTo("category", "収入")),
    GreaterThanOrEqual("txn_date", "2026-06-01"),
    LessThanOrEqual("txn_date", "2026-06-30"),
)

con = engine(cat)
duck = con.sql(f"SELECT COUNT(*), -SUM(amount_jpy) FROM finance.transactions WHERE {where_sql}").fetchall()[0]
arrow = t.scan(row_filter=row_filter, selected_fields=("amount_jpy",)).to_arrow()
py = (arrow.num_rows, -pc.sum(arrow["amount_jpy"]).as_py())
print(f"DuckDB (iceberg_scan)     : {duck[0]} 行, {duck[1]:,} 円")
print(f"PyIceberg + pyarrow       : {py[0]} 行, {py[1]:,} 円")
assert tuple(duck) == py

# タイムトラベル: 最初のスナップショット (money_2026-01.csv だけを取り込んだ時点)
metadata = t.metadata_location.removeprefix("file://")
duck_v1 = con.sql(
    f"SELECT COUNT(*) FROM iceberg_scan('{metadata}', snapshot_from_id => {first.snapshot_id})"
).fetchall()[0][0]
py_v1 = t.scan(snapshot_id=first.snapshot_id).to_arrow().num_rows
print(f"最初のスナップショット ({first.summary['pdp.source_file']}): DuckDB {duck_v1} 行 / PyIceberg {py_v1} 行")
assert duck_v1 == py_v1

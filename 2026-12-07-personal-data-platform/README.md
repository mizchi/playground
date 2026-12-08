# personal-data-platform

自分用のデータ分析基盤の設計と、ローカルで動く最小の試作。

「足回りは DuckDB、S3、Iceberg でよい。主戦場はその上のコンテキスト層」「データ基盤の競争は Engine から State へ移る」という議論を、自分用の基盤に当てはめるとどうなるかを考えた。設計の理由と、これから決めることは [DESIGN.md](DESIGN.md) に書いた。S3 Tables に移す手順は [MIGRATION.md](MIGRATION.md)、Cloudflare (R2 と Basin Catalog) で組むパターンは [CLOUDFLARE.md](CLOUDFLARE.md)、ダミーデータで 1 か月回してみた記録は [OPERATIONS.md](OPERATIONS.md)。

## まとめ

- **State は全部自分で持ち、エンジンは使い捨てにする。** データとスナップショットは Iceberg に、意味・注意・用語・検証済みのクエリは git のテキスト (`context/`) に置く。エンジン (いまは DuckDB) は、テーブル名しか知らない
- **コンテキスト層は、書いたことが集計に効く形にする。** caveat の除外は VIEW になり、metric は SQL になり、注意は結果に添えて返る。同じものが LLM 向けの Markdown (`pdp bundle`) と MCP のツールになる
- **lint で、コンテキストが古くなったのを実データから見つける。** 新しいカテゴリが出てきた、列が消えた、caveat が何にも当たらなくなった、を検出する
- 合成データで試すと、コンテキストなしの素朴な SQL は 2026-06 の支出を **2.4 倍** に数えた (624,630 円。正しくは 259,700 円)。睡眠の日付の意味を 1 日取り違えると、「睡眠が短い日は外食が倍になる」という傾向が見えなくなった
- **ダミーデータで 12 月の 1 か月を回してみた。** アプリの更新による形式の変更、ファイル名の違う取り直し、新しいデータソース (件名に人の名前が入るカレンダー) を、送った場の検査、`pdp forget`、`--reprocess`、secret の列で扱えた。賞与で貯蓄率が跳ねたのは、lint ではなく分析で見つかった context の誤りで、caveat を足して直した
- **移すときは、テーブルではなく元ファイルを移して取り込み直す。** 手元のエミュレータ (S3 互換の RustFS + Iceberg の REST カタログ) に移し、metric と検証済みのクエリ 20 件がローカルとすべて一致した。S3 Tables と Cloudflare の本物では試していない

## 構成

```
context/            コンテキスト層 (正。git で管理する)
  model.yaml          データセット、列、値の意味、metric、関係 (Apache Ossie 風)
  caveats.yaml        期間つきの注意 (exclude: 集計から除く / warn: 答えに添える)
  glossary.md         用語
  queries/*.sql       検証済みのクエリ (問いと SQL)
pipelines/*.sql     元ファイル → テーブルの変換 (<namespace>.<table>.sql)
pdp/                CLI と MCP サーバ
  lake.py             backend (local / rest / s3tables / basin) ごとのカタログ、DuckDB、sandbox、raw の場所。移すときはここだけ替わる
  ingest.py           取り込み (1 ファイル = 1 スナップショット、冪等、置き換え可)
  context.py          context の読み込み、model.* の VIEW、metric のコンパイル、doc の書き写し
  lint.py             context と実データの食い違いの検査
  bundle.py           LLM に渡す Markdown
  mcp_server.py       get_context / query_metric / run_sql (読み取り専用)。stdio と HTTP
profiles/           backend の設定 (PDP_PROFILE=<name> で読む。秘密は入れない)
  emulator.env        手元のエミュレータ
  s3tables.env.example, basin.env.example
scripts/
  gen_synthetic.py    合成データ (家計簿アプリとヘルスケアアプリの月次 CSV)
  demo.sh             通しのデモ
  drift_demo.sh       コンテキストが古くなるのを lint が見つけるデモ
  engine_swap.py      DuckDB と PyIceberg で同じ答えになるかの確認
  mcp_smoke.py        MCP サーバを stdio (または HTTP) でつないでツールを呼ぶ
  migrate.sh          移行: 元ファイルを上げる → 取り込み直す → doc → lint → 答えを比べる
  drill/              運用の練習 (12 月の 1 か月)。run.py、gen_dummy.py (ダミーデータ)、changes/*.patch (context の変更)、
                      build_image.sh (練習の最後の context を焼き込んだ pdp:drill を作る)、
                      image_check.py (context を焼き込んだイメージを確かめる)
  compare_backends.py metric と検証済みのクエリを 2 つの backend で実行して比べる
  emulator/           RustFS と Iceberg の REST カタログを手元で起動する (up.sh / down.sh)
  aws/s3tables_setup.py  S3 Tables のテーブルバケットと raw のバケットを作る (未実行)
Dockerfile          pdp mcp --http のイメージ (Cloudflare Containers 用)
cloudflare/         Worker (認証、cron、コンテナへの中継)
examples/
  bundle.md           pdp bundle の出力例
  drill-log.txt       scripts/drill/run.py --pdp docker の出力
  image-check.txt     scripts/drill/image_check.py の出力
```

`inbox/` (元ファイル)、`warehouse/` (Iceberg のデータとカタログ)、`.emulator/` (エミュレータのバイナリとデータ)、`.drill/` (運用の練習の作業場所) は生成物なので git に入れていない。

## 動かし方

Python 3.13 と [uv](https://docs.astral.sh/uv/) が要る。初回は DuckDB の iceberg 拡張をダウンロードする。

```bash
cd 2026-12-07-personal-data-platform
```

```bash
./scripts/demo.sh
```

```bash
./scripts/drift_demo.sh
```

`drift_demo.sh` は warehouse にデータを足すので、戻すときは `demo.sh` をもう一度実行する。

個別のコマンド:

```bash
uv run pdp ingest                                   # inbox/ の新しいファイルを取り込む (検査で止まったら終了コード 1)
uv run pdp check ~/Downloads/money_2026-12.csv      # 取り込まずに検査だけする
uv run pdp forget money_2026-12.csv                 # 入れたファイルの行を外す
uv run pdp ingest --reprocess                       # パイプラインを直したあと、違う版で入った分を入れ直す
uv run pdp history finance.transactions             # 取り込みの履歴 (スナップショット)
uv run pdp catalog                                  # テーブルの一覧
uv run pdp metric spending_jpy --by month --sql     # metric を集計 (生成した SQL も出す)
uv run pdp metric avg_steps --from 2026-05-01 --to 2026-06-30
uv run pdp sql "SELECT category, COUNT(*) FROM model.transactions GROUP BY ALL"
uv run pdp lint                                     # error があれば終了コード 1
uv run pdp sync-docs                                # context の説明を Iceberg の列の doc に写す
uv run pdp bundle -o CONTEXT.md                     # LLM 向けの Markdown
```

Claude Code から MCP サーバとして使う:

```bash
claude mcp add pdp -- uv run --directory "$PWD" pdp mcp
```

### backend を替える (エミュレータに移す)

Java (17 以上。試したのは 21) と Maven も要る。RustFS のバイナリと Iceberg の jar を `.emulator/` に落として起動する (Docker は使わない)。

```bash
./scripts/emulator/up.sh
```

```bash
./scripts/migrate.sh emulator
```

以降は `PDP_PROFILE=emulator` を付けると、どのコマンドもエミュレータを読む。

```bash
PDP_PROFILE=emulator uv run pdp metric spending_jpy --by month
```

```bash
./scripts/emulator/down.sh
```

データは `.emulator/` に残る。消すときは `rm -rf .emulator/rustfs-data .emulator/rest-catalog/catalog.db`。S3 Tables と Cloudflare に移すときは、同じ `migrate.sh` に `s3tables` か `basin` を渡す ([MIGRATION.md](MIGRATION.md)、[CLOUDFLARE.md](CLOUDFLARE.md))。

## 結果

合成データは 2026-01〜11 の 11 か月分 (明細 955 行、日次の健康記録 327 行)。文脈を知らないと集計を誤る癖を、わざと入れてある (`scripts/gen_synthetic.py` の冒頭)。

### 素朴な SQL と metric (2026-06 の支出)

| | 金額 |
|---|---|
| 素朴な SQL (出金の合計) | 624,630 円 |
| `pdp metric spending_jpy` | 259,700 円 |

差の内訳 (2026-06 の明細):

| 種類 | 出金 | 素朴な SQL | metric |
|---|---|---|---|
| 本来の支出 | 260,820 円 | 数える | 数える |
| 返品 (入金) | 1,120 円 | 数えない | 差し引く |
| カード引き落とし (5 月分のカード代金) | 253,990 円 | 数える | 振替なので除く |
| 貯蓄預金への移動 | 50,000 円 | 数える | 振替なので除く |
| カード切替で重複した旧カードの行 (32 行) | 59,820 円 | 数える | caveat で除く |

カード引き落としを数えると、カードで払った分を二重に数えることになる。どれも「データを見ればわかる」ことではなく、家計簿の付け方を知っていればわかること。`context/` に書いておけば、人もエージェントも同じ定義で集計する。

### 列の意味 (睡眠の日付)

`health.daily` の `sleep_minutes` は、その日の朝に目覚めた分 (前の晩の睡眠)。この意味どおりに同じ日付で結ぶと、睡眠が 6 時間未満の日は外食が多い。「前の晩」だからと 1 日ずらして結ぶと、差が消える。

| 前の晩の睡眠 | 日数 | 外食 (回/日)、同じ日付で結ぶ (正しい) | 外食 (回/日)、1 日ずらして結ぶ |
|---|---|---|---|
| 6 時間以上 | 284 | 0.30 | 0.34 |
| 6 時間未満 | 43 | 0.58 | 0.33 |

### caveats が答えに添えられる

`pdp metric avg_steps --by quarter` は、期間が重なる注意を結果に添える。

```
注意 [steps-device-change] 歩数計を band_v1 から watch_v2 に替えた。watch_v2 は同じ歩き方でも 1 割ほど多く出る。...
注意 [not-worn-trip] 旅行中で歩数計を着けておらず、この期間は行がない (0 歩ではない)。...
```

`--from 2026-01-01 --to 2026-03-31` のように期間が重ならなければ添えない。`fields: [steps]` の注意は、歩数を使わない metric (`avg_sleep_hours` など) には添えない。

### lint がコンテキストの古さを見つける

`drift_demo.sh` で、12 月の CSV に context にないカテゴリ (医療、ポイント) を入れて取り込むと:

```
warn  datasets.transactions.fields.category: 説明のない値がある: ポイント, 医療
```

同じ名前で中身が変わったファイル (11 月を取り直して 1 行増えた) は、そのファイルの分だけ置き換わる (81 行 → 82 行、重複しない)。

### エンジンの差し替え

同じ Iceberg テーブルを DuckDB (`iceberg_scan`) と PyIceberg + pyarrow で読み、2026-06 の (caveat を当てない) 支出を比べた。どちらも 110 行、319,520 円。最初のスナップショット (`money_2026-01.csv` だけの時点) も、どちらも 96 行で一致した。

### MCP

`scripts/mcp_smoke.py` で、MCP サーバを stdio で起動し、エージェントと同じ経路でツールを呼んだ。`query_metric` は SQL、結果、添えるべき caveats、除外した caveats を返す。`run_sql` は COPY と、warehouse の外のファイルを読む SQL を拒否した。

### 移行 (ローカル → エミュレータ)

`./scripts/migrate.sh emulator` で、元ファイル 22 個を RustFS の raw (`s3://raw/inbox/`) に上げ、REST カタログのテーブルに取り込み直した。2 回目は何も上がらず、何も入らなかった。

| 確かめたこと | 結果 |
|---|---|
| テーブルの行数 2 件、metric 8 個 × (全期間、月別)、検証済みのクエリ 2 個、計 20 件 | ローカルとすべて一致 |
| 集計 20 件にかかった時間 | ローカル 0.10 秒、エミュレータ 0.34 秒 |
| lint | エラーも警告もなし |
| `engine_swap.py` (DuckDB と PyIceberg) | エミュレータ上でも一致 |
| MCP (stdio と HTTP) | 同じ答え。raw のバケットと手元のファイルを読む SQL は拒否 |

### 運用の練習 (12 月の 1 か月)

`uv run python scripts/drill/run.py` で、`wrangler dev` の Worker → 手元の `pdp mcp --http` → エミュレータ、とつなぎ、12 月分をダミーデータで回した。各ステップに書いた期待どおりになった (食い違い 0 件)。

| 起きたこと | 基盤がしたこと |
|---|---|
| ヘルスケアアプリの更新で、体重が `66.2kg` になった | 送った場で 422「weight_kg: 全部 NULL になった (これまでは 53%)」。パイプラインを直して送り直し |
| 家計簿アプリの更新で、日付が `2026-12-01` になった | 送った場で 422「変換できない」。両方の形式を読むように直した |
| 途中のエクスポートと、名前の違う取り直しを両方送った | 422「主キーの 27 件が money_2026-12.csv と重なる」。`pdp forget` で前のファイルを外した |
| パイプラインを直した | 取り込みと lint が「11 ファイルが、いまのパイプラインと違う版で入っている」。`--reprocess` で 22 ファイルを入れ直した |
| 新しいカテゴリ「医療」 | 送った場と lint で注意。context に説明を足した |
| カレンダーを足した (件名に人の名前) | 件名を secret にした。エージェントは VIEW でもカタログ直接でも元ファイルでも読めない |
| 12 月の貯蓄率が 0.666 に跳ねた | 内訳を見ると賞与。context の「収入 = 給与」を直し、貯蓄率と収入にだけ添える caveat を足した |

同じことを、`pdp` を Docker のコンテナ (Cloudflare Containers に載せるイメージ) で動かしてもやった (`--pdp docker`)。出力は同じだった。context を焼き込んだイメージでも確かめた。古い context のまま新しいデータに当てても、新しいテーブルはエージェントに見せず、cron は何も変えず、lint が 4 件知らせた。

詳しくは [OPERATIONS.md](OPERATIONS.md)。エージェントの役は台本で、LLM は動かしていない。

## 注意

- S3 Tables と Cloudflare (Basin Catalog、Containers) の本物では動かしていない。AWS の認証情報と Cloudflare のアカウントを使わなかったので、共通部分 (Iceberg の REST カタログ + S3 互換ストレージ) を RustFS と REST カタログのテスト用サーバで試しただけ。認証 (SigV4、API トークン)、カタログからの鍵の発行、マネージドな手入れは確かめていない
- データは合成。実データの癖はもっと多いはずで、caveats がどこまで増えるかはわからない
- `context/model.yaml` の形は Apache Ossie (旧 Open Semantic Interchange) に寄せただけで、準拠はしていない
- 使ったもの: DuckDB 2.0.1 (iceberg、httpfs 拡張)、PyIceberg 0.12.0、MCP Python SDK 2.3.0、RustFS 1.0.7、Iceberg 1.12.0 (`RESTCatalogServer`)、wrangler 4.171.0、`@cloudflare/containers` 0.3.7

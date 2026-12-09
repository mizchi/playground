# personal-data-platform

自分用のデータ分析基盤の設計と、ローカルで動く最小の試作。

「足回りは DuckDB、S3、Iceberg でよい。主戦場はその上のコンテキスト層」「データ基盤の競争は Engine から State へ移る」という議論を、自分用の基盤に当てはめるとどうなるかを考えた。設計の理由と、これから決めることは [DESIGN.md](DESIGN.md) に書いた。S3 Tables に移す手順は [MIGRATION.md](MIGRATION.md)、Cloudflare (R2 と Basin Catalog) で組むパターンは [CLOUDFLARE.md](CLOUDFLARE.md)、ダミーデータで 1 か月回してみた記録は [OPERATIONS.md](OPERATIONS.md)。Cloudflare と AWS に立てるテンプレートは [templates/](templates/) に、どちらに置くかの比べは [MIGRATION.md](MIGRATION.md) の「どこに置くか」にある。

## まとめ

- **State は全部自分で持ち、エンジンは使い捨てにする。** データとスナップショットは Iceberg に、意味・注意・用語・検証済みのクエリは git のテキスト (`context/`) に置く。エンジン (いまは DuckDB) は、テーブル名しか知らない
- **コンテキスト層は、書いたことが集計に効く形にする。** caveat の除外は VIEW になり、metric は SQL になり、注意は結果に添えて返る。同じものが LLM 向けの Markdown (`pdp bundle`) と MCP のツールになる
- **lint で、コンテキストが古くなったのを実データから見つける。** 新しいカテゴリが出てきた、列が消えた、caveat が何にも当たらなくなった、を検出する
- **ダッシュボードも context から作る。** `context/dashboard.yaml` に並べる metric と粒度を書くと、`pdp dashboard` が DuckDB で集計して、外のものを読まない 1 枚の HTML にする。SQL は書かないので、数字は metric と、除外と「注」は caveats と必ず揃う。運用の練習の 12 月に賞与で跳ねた収入と貯蓄率には、そのとき足した caveat がその場に添えられた
- 合成データで試すと、コンテキストなしの素朴な SQL は 2026-06 の支出を **2.4 倍** に数えた (624,630 円。正しくは 259,700 円)。睡眠の日付の意味を 1 日取り違えると、「睡眠が短い日は外食が倍になる」という傾向が見えなくなった
- **ダミーデータで 12 月の 1 か月を回してみた。** アプリの更新による形式の変更、ファイル名の違う取り直し、新しいデータソース (件名に人の名前が入るカレンダー) を、送った場の検査、`pdp forget`、`--reprocess`、secret の列で扱えた。賞与で貯蓄率が跳ねたのは、lint ではなく分析で見つかった context の誤りで、caveat を足して直した
- **移すときは、テーブルではなく元ファイルを移して取り込み直す。** 手元のエミュレータ (S3 互換の RustFS + Iceberg の REST カタログ) に移し、metric と検証済みのクエリ 20 件がローカルとすべて一致した。S3 Tables と Cloudflare の本物では試していない
- **クラウドに立てるテンプレートを 2 つ作った。** Cloudflare は `cf` CLI の `./setup.sh` 1 本 (R2 + Basin Catalog + Worker + コンテナ)、AWS は Terraform の `terraform apply` 1 回 (S3 Tables + Lambda + Function URL + スケジューラ)。どちらも同じ pdp のイメージを動かす。自分用なら、動くものを置かずに済む Cloudflare (R2 + Basin) が楽

## 構成

```
context/            コンテキスト層 (正。git で管理する)
  model.yaml          データセット、列、値の意味、metric、関係 (Apache Ossie 風)
  caveats.yaml        期間つきの注意 (exclude: 集計から除く / warn: 答えに添える)
  glossary.md         用語
  queries/*.sql       検証済みのクエリ (問いと SQL)
  dashboard.yaml      ダッシュボードに並べる metric と検証済みのクエリ (SQL は書かない)
pipelines/*.sql     元ファイル → テーブルの変換 (<namespace>.<table>.sql)
pdp/                CLI と MCP サーバ
  lake.py             backend (local / rest / s3tables / basin) ごとのカタログ、DuckDB、sandbox、raw の場所。移すときはここだけ替わる
  ingest.py           取り込み (1 ファイル = 1 スナップショット、冪等、置き換え可)
  context.py          context の読み込み、model.* の VIEW、metric のコンパイル、doc の書き写し
  lint.py             context と実データの食い違いの検査
  bundle.py           LLM に渡す Markdown
  dashboard.py        dashboard.yaml の metric を集計して 1 枚の HTML にする (雛形は dashboard.html)。--serve で手元に開く
  mcp_server.py       get_context / query_metric / run_sql (読み取り専用)。stdio と HTTP (PDP_MCP_TOKEN があれば Bearer 認証)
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
Dockerfile          pdp mcp --http のイメージ (Cloudflare Containers と Lambda の土台)
cloudflare/         Worker (認証、cron、コンテナへの中継)。wrangler で組んだ最初の版で、運用の練習が使う
templates/          コピペで立てるテンプレート
  cloudflare/         Cloudflare (cf CLI)。setup.sh がバケット、カタログ、トークン、手入れ、デプロイまでやる
  aws/                AWS (Terraform)。S3 Tables、raw の S3、ECR、Lambda (Function URL とスケジューラ)、SSM のトークン
examples/
  bundle.md           pdp bundle の出力例
  dashboard.html      pdp dashboard の出力例 (合成データ)。dashboard.png がその画面、dashboard-drill.png が運用の練習の 12 月
  drill-log.txt       scripts/drill/run.py --pdp docker の出力
  image-check.txt     scripts/drill/image_check.py の出力
```

`inbox/` (元ファイル)、`warehouse/` (Iceberg のデータとカタログ)、`.emulator/` (エミュレータのバイナリとデータ)、`.drill/` (運用の練習の作業場所)、`dashboard.html` (`demo.sh` が書くダッシュボード) は生成物なので git に入れていない。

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
uv run pdp dashboard -o dashboard.html              # ダッシュボード (--from / --to / --months で期間を変える)
uv run pdp dashboard --serve 8000                   # 127.0.0.1:8000 で開く。期間を選ぶたびに集計し直す (--from などは最初の期間)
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

### クラウドに立てる

入口 (MCP、元ファイルのアップロード、毎日の取り込み) までクラウドに立てるときは、テンプレートを使う。手順はそれぞれの README にある。

- Cloudflare: [templates/cloudflare](templates/cloudflare) (`npm install`、`npx cf auth login`、`./setup.sh`)
- AWS: [templates/aws](templates/aws) (`terraform init`、`terraform apply`)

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

### ダッシュボード

`pdp dashboard` は、`context/dashboard.yaml` に並べた metric を `compile_metric` で SQL にし、DuckDB で集計して 1 枚の HTML にする ([出力例](examples/dashboard.html))。HTML は外のもの (CDN など) を読まず、グラフは SVG で描く。

![ダッシュボード (合成データ、2026-01〜11)](examples/dashboard.png)

`dashboard.yaml` には SQL を書かず、並べるものと見せ方だけを書く (書き方はファイルのコメントにある)。上のタイルには、最後の月の値、前の月との差、月ごとの推移を出す。下のカードは、縦棒 (metric を 2 つまで並べる)、横棒 (大きい順)、折れ線、検証済みのクエリの表のどれか。`pdp lint` が、ない metric やクエリ、secret のもの、形の誤り (metrics の値が文字列など) を知らせる。

**画面**

- 前の月との差には ▲▼ を付ける。`better` (`up` / `down`) を書いた metric は、良くなったか悪くなったかで色も付ける
- caveats の warn は「注」として添え、縦棒と折れ線には期間を描く (終わりのある注意は帯、終わりのない注意は始まりの縦線)。exclude は「除外」として、何を除いたかを書く
- カードごとに、実行した SQL と表を開ける。ツールチップはマウスでもキーボードでも出る (棒は Tab で、折れ線は左右の矢印で動かす)。明るい表示と暗い表示がある
- 色は 2 系列で、色覚の多様性のシミュレーションでも見分けられることを確かめた。明るい表示の橙は背景との対比が 3:1 に足りないので、凡例と表で補う
- 検証済みのクエリは、期間で切らずにそのまま実行する

**期間の端と、欠けたデータ**

- 端の欠けた週や月は描かない。データは 1/1 (木) から始まるので、最初の週は 4 日分になる。最後の 11/30 (月) の週は 1 日分しかなく、描くと平均歩数が 10,371 歩に跳ねて見えた。まるごと入る週や月がない期間では、そのグラフは描かずに理由を書く
- 記録のない週や月は、線をつながずに切り、表には — を出す (8/10 の週は旅行中で、歩数、睡眠、体重のどれもない)
- タイルの月が欠けるとき (月の途中までのデータ、月の途中からの `--from`) は「何日まで」や「10〜20 日」と書き、前の月とは比べない。前の月が欠けるときも比べない
- 欠けるかどうかは、metric のデータセットごとに、データの最初と最後の日で決める。健康が 15 日まで、家計が月末までなら、健康のタイルと週の折れ線だけを 15 日で切る。最後の日で測るので、月末の数日に記録がないだけの月も途中までに見える

**secret と、作れないカード**

- bundle と同じく、secret を除いた context から作る。日次の健康をデータセットごと secret にし、`category` を secret の列にして作ると、どのカードも「作れなかった」になり、値もカテゴリ名も HTML に入らなかった
- テーブルがまだないデータセットのカードは「model.daily がない」になり、ほかのカードは出る。作れなかったカードがあれば、終了コードは 1
- 検証済みのクエリだけのダッシュボードも作れる。見出しの期間は、見せてよいデータセット全部から測る

**`--serve`**

127.0.0.1 でしか待ち受けず、開くたびに集計し直す。`--from` / `--to` / `--months` は、`?` のない `/` を開いたときの期間になる。ページの上の「3 か月」「6 か月」「12 か月」「全部」を選ぶと、`--to` だけを残してその長さにする。

**運用の練習の 12 月**

運用の練習の終わり (12 月まで取り込み、カレンダーの件名は secret) で作ると、賞与で跳ねた 12 月の収入と貯蓄率に、練習で足した caveat (`bonus-december`) がそのまま添えられた。カレンダーの件名と人の名前は HTML に入らなかった。

![運用の練習の 12 月](examples/dashboard-drill.png)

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

### クラウドのテンプレート

本物のアカウントは使わず、手元で確かめられるところまで確かめた。詳しくはそれぞれの README の最後。

| | 確かめたこと | 結果 |
|---|---|---|
| Cloudflare (`cf`) | 型、`cf build`、`cf deploy --dry-run`。`cf dev` で Worker → Durable Object → 手元の Docker のコンテナ | MCP が動いた (初回 13 秒)。401、400、422、cron の `/ingest` が想定どおり。deprecated の警告なし |
| Cloudflare (`setup.sh`) | 決まった JSON を返す偽の `cf` で 2 回 | 1 回目は全部作り、2 回目はあるものを使う。秘密は画面に出ない |
| AWS (Terraform) | `validate`、`fmt`、`terraform test` (AWS のプロバイダを mock にして plan を見る) | 5 件通った。わざと違う期待にすると落ちる |
| AWS (イメージ) | Lambda の Runtime Interface Emulator + Lambda Web Adapter で、読み取り専用、root でない利用者。トークンは moto の SSM から | Function URL の形のイベントで MCP が動き、スケジューラの形のイベントで取り込みが走った |
| AWS (`build_push.sh`) | 偽の `aws` と手元のレジストリ | ビルドして送り、2 回目は何もしない。送ったのは OCI のイメージのマニフェスト |

作る途中で、イメージに uv のキャッシュ (370 MB) が残っていたのを消し (1.55 GB → 1.04 GB)、DuckDB の avro 拡張を足した (iceberg が使う。読み取り専用の Lambda では、あとからダウンロードできずに `run_sql` が落ちた)。

### レビューで直したこと

PR のレビュー (CodeRabbit) の指摘を確かめて直した。主なもの:

| 指摘 | 直したこと | 確かめたこと |
|---|---|---|
| 古いスナップショットが手入れで消えると、入れたファイルと `forget` の記録も消え、同じファイルがまた入る | 台帳をテーブルのプロパティに持ち、追記と同じコミットで書く | forget のあと、いまのもの以外のスナップショットを全部消しても、取り込みは何も入れず、外したファイルも入らない |
| `WITH "lake.finance.transactions" AS (...)` で、エージェントの SQL の許可リストを抜けられる | CTE の名前で除くのは、カタログもスキーマも付かない 1 語の名前で、その CTE が見える範囲のものだけ | 抜け道と、サブクエリの CTE を外で使うものは断る。ふつうの CTE と `WITH RECURSIVE` は通る |
| secret の列を使う caveat の除外が、エージェントの接続で壊れる。`pdp bundle` に secret のデータセットが出る | 除外は全部の列の VIEW で済ませてから列を外す。bundle はエージェントと同じ context から作り、secret に触れるクエリと用語の行も除く | 列を secret にしても除外の行数は同じで、列は見えない。データセットを secret にすると、bundle にも許可リストにも出ない |
| 取り込みが同時に走ると、同じファイルが二重に入る | PyIceberg の自動のやり直しを切り (`commit.retry.num-retries=0`)、ぶつかったら後の方を失敗にして読み直す。やり直しは台帳を前に計算した値で書き、先に入った分を台帳から消すこともわかった | 検査とコミットの間に別の書き手を割り込ませた。やり直しありだと別の書き手の台帳が消え、なしだと後の方が失敗になり、次の取り込みで入った |
| ハッシュを取ったあとで元ファイルが置き換わると、置き換わった中身の行が、前の中身のハッシュで入る | 入れるファイルは中身を 1 回だけ読み、そのハッシュと、その中身の写しから行を作る | 一覧を取った直後にファイルを置き換えると、台帳のハッシュは置き換わった中身のもの。元に戻すと、その分を置き換えた |
| 主キーの NULL が通る | 主キーの列がない、NULL がある、で止める | ID が空の行を 1 行入れたファイルは止まる |
| 移行と演習が、export してある `PDP_*` で別の置き場所に書く | `migrate.sh` は profile と違う値があれば書く前に止まる。比べるときのローカル側と演習は `PDP_*` を引き継がない | `PDP_BACKEND=local ./scripts/migrate.sh emulator` は止まる。移行は 20/20 一致、演習は食い違い 0 件 |

ほかに、エミュレータの起動と停止 (RustFS の起動中の 503 を待つ、PID が別のプロセスなら止めない、止まるのを待つ)、S3 Tables の準備 (毎回パブリックアクセスを止める、手で足した profile の行を残す、版つきのバケットを消す)、テンプレート (ECR はタグのないイメージだけ消す、変える値は `terraform.tfvars` に書く、Cloudflare のトークンをバケットに結び付ける、イメージが変わったらコンテナを起こし直す) を直した。S3 の部分は moto で確かめた。コンテナの起こし直しは型を通しただけで、本物の Cloudflare では確かめていない。

2 回目のレビューでは、次を直した:

- secret の名前を用語集とクエリから除くとき、式の中 (`` `title = '...'` ``)、大文字 (`TITLE`)、修飾つき (`lake.health.daily`)、引用符のないものも当てる。secret のデータセットの metric の名前も除く
- 時刻の列が secret のデータセットで `pdp bundle` が止まる (期間を書かない)。作れなかった model の VIEW で `pdp lint` が止まる (関係の検査も知らせにする)
- 取り込みが、一覧のあとで読めなくなったファイルや、前からあるテーブルに設定を書くときのぶつかりで、全部止まる (そのファイルかテーブルだけ失敗にして進む)
- 台帳より前に作ったテーブル (台帳を足す前のコードで作ったもの) は、入れるファイルがない回が続くと台帳ができない。そのまま古いスナップショットが消えると、全部のファイルがまた入った (行が 2 倍になる)。取り込みと `forget` の最初に、系譜から台帳を作る。系譜を読んだあとで main が動いていたら (ほかの書き込みが入ったら)、書かずに読み直す
- `down.sh` が止められなくても 0 で終わり、演習が動いているもののデータを消す。`migrate.sh` が改行のない最後の行を読まず、空白つきの行で止まる
- Cloudflare: イメージを替えるとき、SIGTERM で途中のリクエストを終えさせてから止める (60 秒で止まらなければ destroy)。トークンを作り直すときは、先に `.secrets/scope` を消す。S3 Tables: 確かめに使う権限を MIGRATION.md に足した

前のコードで、どれも再現してから直した。SIGTERM で途中の `POST /ingest` を終えてから止まることは手元の `pdp mcp --http` で確かめた。本物の Cloudflare では確かめていない。

## 注意

- エミュレータの REST カタログ (Iceberg の `RESTCatalogServer`) は 0.0.0.0:8181 で待ち受ける。待ち受けるアドレスを設定できず、認証もないので、外から 8181 番に届くマシンでは動かさない
- 取り込む前の検査は、列がまるごと NULL のファイルを止める (アプリの形式が変わって、変換が黙って NULL を返すのを見つけるため)。体重を 1 日も測らなかった月の健康のファイルも、この検査で止まる。いまはそのままにしている
- S3 Tables と Cloudflare (Basin Catalog、Containers) と Lambda の本物では動かしていない。テンプレートの `setup.sh` と `terraform apply` も、本物のアカウントでは回していない。AWS の認証情報と Cloudflare のアカウントを使わなかったので、共通部分 (Iceberg の REST カタログ + S3 互換ストレージ) を RustFS と REST カタログのテスト用サーバで試しただけ。認証 (SigV4、API トークン)、カタログからの鍵の発行、マネージドな手入れは確かめていない
- データは合成。実データの癖はもっと多いはずで、caveats がどこまで増えるかはわからない
- `pdp dashboard` の HTML には、集計した数字がそのまま入る。secret は除くが private のデータの集計は入るので、置く場所に気をつける。`--serve` は認証がないので、127.0.0.1 でしか待ち受けない
- `context/model.yaml` の形は Apache Ossie (旧 Open Semantic Interchange) に寄せただけで、準拠はしていない
- 使ったもの: DuckDB 2.0.1 (iceberg、avro、httpfs、aws 拡張)、PyIceberg 0.12.0、MCP Python SDK 2.3.0、RustFS 1.0.7、Iceberg 1.12.0 (`RESTCatalogServer`)、wrangler 4.171.0、`@cloudflare/containers` 0.3.7、cf 1.0.0-rc.9、Terraform 1.17.3 (hashicorp/aws 6.75.0)、Lambda Web Adapter 1.1.0

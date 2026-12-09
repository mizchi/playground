# 自分用データ分析基盤の設計

README は「何を作って、どう動いたか」。ここは「なぜこの形にしたか」と、これから決めること。

## 出発点

元にした議論は次のとおり。

- 足回りは DuckDB、S3、Iceberg でよい。主戦場は、その上にコンテキスト層を誰が作るか
- Orchestra の Hugo Lu は、データ基盤の競争が計算エンジン (Engine) から、データ、メタデータ、業務の知識といった状態 (State) を誰が持つかに移る、と書いている ([記事](https://getorchestra.io/blog/databricks-vs-snowflake-the-new-era-empire-state-of-mind))。記事は State に、データ、メタデータ、コンテキストと意味、コード、ドキュメントや手順書、エージェントの記憶、監査の記録まで含めている
- 2026-12-01 に DuckLabs (DuckDB の開発元。Amazon が買収した) が、DuckDB を複数ノードで動かす DuckDB Scales を発表した。Amazon Athena の DuckDB 版でプレビュー中で、OSS 化は 2027 年前半の予定 ([DuckDB](https://duckdb.org/2026/12/01/duckdb-scales)、[AWS](https://docs.aws.amazon.com/athena/latest/ug/use-duckdb.html))
- Iceberg でデータを S3 に置いたまま、いろいろなエンジンから読めるなら、State を Snowflake や Databricks に集める理由はない

自分用の基盤として読み直すと、こうなる。

1. **State は全部自分で持てるし、持つべき。** 自分用なら、会社のように既存の基盤やベンダーとの契約に縛られない。設計の中心は「State を、どこに、どの形式で置くか」になる
2. **エンジンは使い捨てにする。** 今日は手元の DuckDB、大きくなったら Athena (DuckDB)、別のものが出てきたらそれ。差し替えてもデータと意味が残るようにする
3. **一番価値があるのは、データの読み方の知識。** 「カード引き落としは支出じゃない」「6 月前半は重複がある」「6 月に歩数計を替えた」。これは自分の頭の中にしかなく、半年経つと自分でも忘れる。AI エージェントに分析させるなら、この知識が機械の読める形になっていないと、エージェントはもっともらしく間違える (README の結果で、素朴な SQL は支出を 2.4 倍に数えた)

## 何を State とみなし、どこに置くか

| State | 例 | 置き場所 | 形式 |
|---|---|---|---|
| データ | 明細、日次の健康記録 | S3 (この PoC ではローカルの `warehouse/`) | Iceberg (Parquet) |
| テーブルのメタデータ | スキーマ、スナップショット、どのファイルから来たか | Iceberg のカタログ | Iceberg のメタデータ、スナップショットの summary |
| 元ファイル | 家計簿アプリの CSV | S3 の raw 領域 (この PoC では `inbox/`) | そのまま |
| 変換のコード | CSV からテーブルへ | git の `pipelines/*.sql` | SQL |
| 意味 | 列の説明、値の意味、粒度、関係、metric の定義 | git の `context/model.yaml` | YAML (Ossie 風) |
| 注意 | 期間つきの欠損、重複、定義の変更 | git の `context/caveats.yaml` | YAML |
| 用語 | 「支出」とは何か | git の `context/glossary.md` | Markdown |
| 検証済みのクエリ | 問いと SQL の組 | git の `context/queries/*.sql` | SQL |
| 分析の結論 | 「睡眠が短い日は外食が倍」 | git の `notes/` (未実装) | Markdown |

データとテーブルのメタデータは Iceberg に、それ以外 (意味、注意、コード) は git のテキストにする。カタログにも説明を写すが (`pdp sync-docs` で Iceberg の列の doc に)、正 (source of truth) は git に置く。

git を正にする理由:

- 差分が見え、レビューでき、戻せる。コンテキストもコードと同じように壊れる
- エージェントがふつうのファイル編集で直せる。専用の API も画面もいらない。Claude Code ならそのまま使える
- カタログ (Glue、Polaris、Unity Catalog など) を替えても残る。カタログの「説明」欄に書くと、カタログを替えたときに一緒に移せるかどうかがカタログ次第になる

弱いところは、実データとずれること。これは lint で埋める (後述)。

## 層

```
 入力                        State                                  使う側
┌────────────┐ pipelines/  ┌─────────────────────┐
│ エクスポート │ *.sql       │ S3 + Iceberg          │ ◀── DuckDB (手元)
│ API        │ ──────────▶ │ カタログ              │ ◀── Athena (DuckDB)  大きいとき
└────────────┘ pdp ingest  └─────────────────────┘ ◀── PyIceberg、Polars、Spark ...
                                     ▲ sync-docs (説明を写す)
                                     │
                           ┌─────────────────────┐  bundle、MCP   ┌─────────────┐
                           │ context/ (git)        │ ─────────────▶ │ エージェント │
                           │ 意味、注意、用語、    │ ◀──────────── │ (Claude Code)│
                           │ 検証済みのクエリ      │  編集して PR   └─────────────┘
                           └─────────────────────┘  lint で検査
```

| 層 | この PoC | クラウドに移すとき |
|---|---|---|
| ストレージ | ローカルのファイル | S3 (または R2) |
| テーブル形式 | Iceberg (PyIceberg で書く) | 同じ |
| カタログ | PyIceberg の SQLite カタログ | S3 Tables か Basin Catalog (どちらも Iceberg の REST カタログ) |
| エンジン | DuckDB 2.0 の iceberg 拡張 | DuckDB の `ATTACH ... (TYPE iceberg)`、大きいときは Athena (DuckDB) |
| 取り込み | `pdp ingest` (DuckDB で CSV を整え、PyIceberg で追記) | 同じもの。元ファイルはバケットの raw に置き、手元か cron (GitHub Actions、Cloudflare の Worker) で回す |
| コンテキスト | `context/` と `pdp` (lint、metric、bundle、MCP、dashboard) | 同じ |

## コンテキスト層 (主戦場)

### 何を書くか

- **データセット**: 説明、粒度 (1 行が何か)、主キー、機微度、どのパイプラインで作るか
- **列**: 説明、単位、値の意味 (enum)、NULL の意味 (「測らなかった日は NULL、0 ではない」)
- **関係**: 結合のキーと、結合するときの注意 (「記録がない日があるので LEFT JOIN」「day の睡眠は前の晩の分なので日付はずらさない」)
- **metric**: 定義を 1 か所に書く。条件 (filter) と別名 (synonyms) も。別名は自然言語の問いと metric を結びつけるため
- **caveats**: 期間つきの注意。`exclude` (集計から自動で除く) と `warn` (答えに添える) の 2 種類。いつ気づいたかも残す
- **用語集**
- **検証済みのクエリ**: 問いと SQL の組。エージェントへの例 (few-shot) と、回帰テストを兼ねる
- **ダッシュボード**: どの metric を、どの粒度で、どのグラフで並べるか (`dashboard.yaml`)。SQL は書かない

### 書いたことが集計に効くようにする

コンテキストを読み物で終わらせない。書いたことはどれも、どこかで実行される。

| 書いたもの | 効くところ |
|---|---|
| caveats の `exclude` | `model.<dataset>` の VIEW の WHERE になる。生テーブルではなく `model.*` を使えば、人もエージェントも同じ除外を受ける |
| caveats の `warn` | metric の結果に添えて返す。期間が重なり、その列を使う metric のときだけ |
| metric | SQL にコンパイルされる |
| 列の説明 | Iceberg の列の doc に写る。ほかのエンジンやカタログの画面からも見える |
| `dashboard.yaml` | `pdp dashboard` の HTML になる。数字は metric、除外と「注」は caveats から来るので、ダッシュボードだけ定義がずれることがない |
| 全部 | `pdp bundle` の Markdown と MCP の `get_context` になる |

書いても集計に効かないコンテキストは、人もエージェントも読まなくなり、すぐ古くなる。

### 古くならないようにする (lint)

`pdp lint` は、コンテキストと実データの食い違いを探す。

- context にあるテーブルや列が、実データにない
- 実データにある列に、説明がない
- 値の説明 (`values`) にない値が、実データに出てきた (例: 新しいカテゴリ「医療」)
- metric、VIEW、検証済みのクエリが実行できない
- caveat の `exclude` が 1 行も当たらない (もう要らないか、条件が間違っている)
- 関係の結合で、相手がいない行がどれだけあるか
- 用語集が、存在しない metric や列を指している
- Iceberg の列の doc が context と違う
- 主キーが重なっている行がある (同じ明細を 2 つのファイルから入れた)
- いまのパイプラインと違う版で入ったファイルがある (直したのに入れ直していない、か、動いているものが古い)
- カタログに、context にないテーブルがある (エージェントには見せない)
- `dashboard.yaml` が、ない metric やクエリ、secret のもの (データセット、列、それを使う metric) を指している

エラーなら終了コードが 1 になる。取り込みのあと、エージェントの作業の最後、CI で回す。自動で合否を出せることは自動で出す、というだけのこと。

### エージェントとの分担

- **読む**: `get_context` (bundle) で文脈を読む。集計はまず `query_metric`、表せないときだけ `run_sql`
- **書く**: 分析中に新しい癖を見つけたら (新しいカテゴリ、欠損、定義の変更)、エージェントが `context/` を編集し、`pdp lint` を通して PR を出す。人が merge したら正になる。MCP には書き込みのツールを置かない。変更は必ず git を通す
- **権限**: エージェントの SQL は SELECT 1 文だけで、warehouse の外のファイルとネットワークには触れない (DuckDB の `allowed_directories`、`enable_external_access = false`、`lock_configuration`)

### 形式は Apache Ossie に寄せる

意味のモデルの共通形式として、Snowflake などが始めた Open Semantic Interchange があり、2026 年 7 月に Apache Incubator に入って Apache Ossie になった ([サイト](https://ossie.apache.org/))。datasets、fields、metrics、relationships、ai_context という骨格は Ossie と同じにした。grain、sensitivity、values、caveats、検証済みのクエリは、この基盤で足したもの。

仕様はまだ 0.x で動いているので、準拠は狙わない。Ossie を読む BI やエージェントが増えたら、そのとき変換を書く。骨格が同じなら変換は小さい。

## 判断したこと

### テーブル形式: Iceberg

- **DuckLake**: カタログが SQL のデータベースで、仕組みが単純。ただし読めるエンジンは DuckDB が中心
- **Iceberg**: 読めるエンジンが多い (Athena、Spark、Trino、Snowflake、Databricks、PyIceberg、Polars など)。「エンジンを差し替えられる」を一番よく満たす。Athena の DuckDB 版も、Glue Data Catalog 経由で Iceberg (v3) と Parquet のテーブルを読む
- **Parquet を置くだけ**: 自分用の規模 (数 GB) なら性能はこれで足りる

Iceberg にするのは、性能のためではなく、スナップショット (取り込みの履歴、タイムトラベル、置き換え) とカタログのため。どの行がいつどのファイルから来たかを、どのエンジンからでも追える。

### カタログ

- **Amazon S3 Tables**: マネージドな Iceberg と REST カタログ。compaction などの手入れは既定でオン (スナップショットは既定で 5 日しか残らないので、pdp が延ばす)。手元の DuckDB からは REST カタログで、Athena からは Glue Data Catalog と統合して読む
- **Cloudflare Basin Catalog** (2026-10 に R2 Data Catalog から改名): データは R2 に置く。R2 は転送料がかからず、Worker と Containers で入口まで Cloudflare の中に作れる ([CLOUDFLARE.md](CLOUDFLARE.md))。手入れ (compaction、スナップショットの削除) は自分でオンにする。個人の規模なら転送量が小さいので、転送料そのものは決め手になりにくい
- **自前の REST カタログ** (Lakekeeper、Apache Polaris): 自由度は高いが運用がいる。手元で試すだけなら、Iceberg の REST カタログのテスト用サーバと RustFS で足りた ([MIGRATION.md](MIGRATION.md))

どれも Iceberg の REST カタログなので、`pdp` から見た差は認証 (SigV4 かトークンか) と、元ファイルを置く場所だけ。自分用なら Cloudflare (R2 + Basin Catalog) がいちばん楽で、手元の DuckDB から使うだけなら、持つのはバケットとトークンだけになる。もう AWS にいるとき、IAM や Lake Formation で細かく権限を分けたいとき、Athena で書き込みまでしたいときは S3 Tables にする。比べた表と費用の目安は [MIGRATION.md](MIGRATION.md) の「どこに置くか」、立てるテンプレートは [templates/](templates/) (Cloudflare は `cf`、AWS は Terraform)。

### エンジン

ふだんは手元の DuckDB を使う。自分用で 100 TB を超えることはまずないので、DuckDB Scales はたぶん要らない。Athena の DuckDB 版は SQL が DuckDB の方言で、手元の DuckDB から Athena 拡張で投げられる。手元で書いた metric の SQL を、そのまま大きい側でも回せる。それでも、エンジンを差し替えられることは確かめた (`scripts/engine_swap.py`: DuckDB と PyIceberg が同じテーブルから同じ答えを出す。過去のスナップショットでも同じ)。`pdp` のコードはテーブル名 (`finance.transactions`) しか知らない。

### 取り込み

- 1 ファイル = 1 スナップショット。summary に元ファイルとパイプラインのハッシュを残す
- どのファイルをどのハッシュで入れたか、どれを外したかは、テーブルのプロパティ (`pdp.files`、`pdp.forgotten`) にも台帳として持ち、追記と同じコミットで書く。古いスナップショットは手入れで消える (S3 Tables の既定は 5 日) ので、スナップショットだけでは、消えたあとに同じファイルがまた入ってしまう
- 行ごとに `_source_file` を付ける
- 入れるファイルは中身を 1 回だけ読み、台帳のハッシュも行も、その同じ中身から作る (一覧を取ってから読むまでに置き換わっても食い違わない)
- 同じハッシュのファイルは二度入れない。同じ名前で中身が変わったら、そのファイルの分を置き換える
- 入れる前に検査する。主キーの列がない、主キーの NULL、主キーの重複と、ほかのファイルとの重なり、時刻の列の NULL、列がまるごと NULL になった、は止める。NULL が増えた、context にない値が出た、は注意を出して入れる。スマホから送ったときも、この検査の結果がその場で返る
- 間違えて入れたファイルは `pdp forget` で外す。外したことは台帳とスナップショットに残り、同じ中身なら二度と入らない
- パイプラインを直したら、違う版で入ったファイルを `pdp ingest --reprocess` で入れ直す
- 1 つのファイルが失敗しても、ほかのファイルは進める
- 取り込みが同時に走ってコミットがぶつかったら、後の方のファイルは失敗にして、次の取り込みで確かめ直す。PyIceberg の自動のやり直し (`commit.retry.num-retries`) は切る。やり直しはスナップショットだけを作り直し、検査も台帳も前のままなので、二重に入ったり、先に入ったファイルを台帳から消したりする

どれも、12 月の 1 か月をダミーデータで回してみて足したもの ([OPERATIONS.md](OPERATIONS.md))。

dlt のような取り込みツールも候補になる。ただ、自分用ならエクスポートと SQL で足りる場面が多い。API から取るものは、小さいスクリプトで `inbox/` に落として、同じ取り込みに乗せる。

### 機微なデータ

自分しか使わない基盤でも、エージェントに渡したデータはモデルの提供元に送られる。

- データセットと列に `sensitivity` (personal / private / secret) を付ける。secret はエージェントに見せない。MCP の接続では、secret の列を VIEW から外し、secret のデータセットは VIEW を作らない。`get_context` にも「見せない」とだけ書く
- VIEW から外すだけでは、エージェントの SQL がカタログ (`lake.*`) や元ファイルを直接読めてしまう。そこで、エージェントの SQL が読むテーブルを DuckDB の構文木 (`json_serialize_sql`) から取り出し、`model.*` と secret でないテーブルの VIEW 以外は断る。ファイルを読む表関数も断る
- context に書いていないテーブルも、エージェントには見せない。context はデプロイで、データは取り込みで変わるので、ずれることがある。そのときに説明のないデータが出ないようにする
- 自分 (CLI) からは secret も読める。secret の列を、エージェントの代わりに要約してから渡すような仕組みはまだない
- バケットは暗号化する。手元のキャッシュは暗号化されたディスクに置く

## クラウドに移すとき

手順と試した結果は [MIGRATION.md](MIGRATION.md) (S3 Tables) と [CLOUDFLARE.md](CLOUDFLARE.md) (Basin Catalog + R2) に書いた。要点:

- **テーブルは移さず、元ファイルを移して取り込み直す。** 元ファイル、パイプライン、context があれば State は作り直せる。だから元ファイルもバケットの raw に置く
- **差し替えるのは `pdp/lake.py` の backend だけ。** `PDP_PROFILE=<name>` で `profiles/<name>.env` を読み、カタログ (PyIceberg)、DuckDB の ATTACH、sandbox で読んでよい場所、raw の置き場所を決める。ほかのコードはテーブル名しか知らない
- **答えが同じかを確かめてから切り替える。** `scripts/compare_backends.py` が、すべての metric と検証済みのクエリを移行元と移行先で実行して比べる
- 手元のエミュレータ (RustFS + Iceberg の REST カタログ) では 20 件すべて一致した。S3 Tables と Basin Catalog の本物では試していない (認証とアカウントがなかった)

## 段階

1. **この PoC**: ローカル、合成データ。コンテキスト、lint、bundle、MCP
2. **実データ**: 家計簿アプリのエクスポート、ヘルスケアアプリ、GitHub、カレンダー。S3 Tables に移し、元ファイルも S3 の raw 領域に置く (パイプラインを直したら作り直せるように)
3. **エージェントにコンテキストを育てさせる**: 分析のたびに、見つけた caveat や検証済みのクエリを PR で足させる。lint を CI で回す
4. **結論も State にする**: 「前に何を調べて、何がわかったか」を `notes/` に残し、次の分析の入力にする (エージェントの記憶)

## まだ決めていないこと

- 分析の結論 (notes) を、どの粒度で、どう検証して残すか。データが変わると結論も古くなる
- `exclude` を VIEW で当てると、生データとの差が見えにくくなる。今は lint が「何行除いたか」を出すだけ
- metric の式は DuckDB の SQL で書いている。Athena (DuckDB) なら同じ方言だが、Spark や Trino で使うと方言の差が出る。sqlglot で変換するか、DuckDB 系のエンジンに揃えるか
- 複数の metric を一度に集計することと、metric 同士の演算 (派生 metric) には対応していない。`savings_rate` は 1 つの式で書いた
- `sensitivity: secret` を、別のバケットや別の暗号鍵に分けて置くか。いまは見せないだけで、置き場所は同じ

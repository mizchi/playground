# ローカルからオブジェクトストレージへ移す

ローカル (`warehouse/` と SQLite のカタログ) で育てた基盤を、S3 Tables や Cloudflare (Basin Catalog + R2) に移す手順と、試した結果。

## 考え方: テーブルは移さず、元ファイルを移して取り込み直す

Iceberg のテーブル (メタデータとデータファイル) をそのままコピーする方法もある。ただ、S3 Tables はデータの置き場所を自分で管理するので、外で作ったテーブルを持ち込みにくい。カタログをまたいでスナップショットの履歴を持ち込むのも面倒になる。

そこで、テーブルではなく元ファイル (`inbox/`) を移し、移行先で取り込みをやり直す。取り込みは冪等で、元ファイルとパイプラインのハッシュをテーブルの台帳 (プロパティの `pdp.files`) とスナップショットに残しているので、同じ State が再現できる。

失うものは 2 つある。ローカルでのスナップショットの日時と、`pdp forget` で外したという記録 (台帳の `pdp.forgotten`)。移行先には台帳がないので、forget したファイルが `inbox/` に残っていると、移行先では入ってしまう。差し替えのファイルと行が重なれば、重なった方で取り込みが止まり、やり直しても直らない。そこで `migrate.sh` は、何かを書く前に、ローカルで forget したのと同じ中身のファイルが `inbox/` に残っていないかを確かめ、残っていれば止まる。そのファイルを `inbox/` の外に移してから実行し直す。

これは設計の確認にもなる。**元ファイルとパイプライン (コード) と context (意味) があれば、テーブルはいつでも作り直せる。** だから元ファイルも State として、オブジェクトストレージの raw に置く。

## 手順 (どの移行先でも同じ)

`scripts/migrate.sh <profile>` が順にやる。

0. 確認: `profiles/<profile>.env` と違う値の `PDP_*` が export されていないか (profile は環境変数にない値だけを足すので、残っていると移行先がすり替わる)。ローカルで forget したファイルが `inbox/` に残っていないか
1. `pdp push-raw`: ローカルの `inbox/` を、移行先の raw (`PDP_RAW`、例: `s3://<bucket>`) の `inbox/` に上げる。中身が同じものは上げない
2. `pdp ingest`: raw から取り込み直す。一覧とハッシュは DuckDB の `read_blob` で取るので、ローカルでもオブジェクトストレージでも同じコード
3. `pdp sync-docs`: 列の説明を Iceberg の列の doc に写す
4. `pdp lint`: コンテキストと実データの食い違いを探す
5. `scripts/compare_backends.py local <profile>`: テーブルの行数、すべての metric (全期間と月別)、検証済みのクエリを、ローカルと移行先の両方で実行し、答えが同じかを比べる

backend の切り替えは `PDP_PROFILE=<name>` だけで、`profiles/<name>.env` を読む。`pdp` のほかのコードはテーブル名しか知らない。

| profile | backend | カタログ | データ |
|---|---|---|---|
| (なし) | `local` | PyIceberg の SQLite | `warehouse/` |
| `emulator` | `rest` | Iceberg の REST カタログ (テスト用サーバ) | RustFS |
| `s3tables` | `s3tables` | S3 Tables の Iceberg REST (SigV4) | テーブルバケット |
| `basin` | `basin` | Basin Catalog (旧 R2 Data Catalog、API トークン) | R2 |

## 手元のエミュレータで試す (RustFS + Iceberg REST カタログ)

S3 Tables も Basin Catalog も、中身は「Iceberg の REST カタログ + S3 互換ストレージ」なので、その共通部分を手元で試した。Docker は使わない。

- ストレージ: [RustFS](https://github.com/rustfs/rustfs) 1.0.7 (Rust で書かれた S3 互換ストレージ)。バイナリを 1 つ落として動かす
- カタログ: Iceberg 1.12.0 の `RESTCatalogServer` (Docker の `apache/iceberg-rest-fixture` と同じもの)。Maven Central にある jar を `scripts/emulator/pom.xml` で集めて `java -cp` で起動する

```bash
./scripts/emulator/up.sh
```

```bash
./scripts/migrate.sh emulator
```

```bash
./scripts/emulator/down.sh
```

結果:

- 22 ファイルを raw (`s3://raw/inbox/`) に上げ、取り込み直した。2 回目は何も上がらず、何も入らなかった
- lint はエラーも警告もなし
- **テーブルの行数、metric 8 個 (全期間と月別)、検証済みのクエリ 2 個の計 20 件が、ローカルとすべて一致した**
- `scripts/engine_swap.py` (DuckDB と PyIceberg で同じ答えになるか) もエミュレータ上で一致した
- MCP (stdio と HTTP の両方) が同じ答えを返した。sandbox は、raw のバケット (`s3://raw/...`) と手元のファイルを読む SQL を拒否した
- 速さ: 20 件の集計が、ローカル 0.10 秒、エミュレータ 0.34 秒 (接続はローカル 0.29 秒、エミュレータ 0.33 秒)。手元のエミュレータなので、本物のネットワーク越しではもっとかかる

エミュレータにないもの: 認証 (SigV4、トークン)、カタログからのストレージの鍵の発行、マネージドな手入れ (compaction など)。ここは本物でしか確かめられない。

## どこに置くか (Cloudflare、AWS、MotherDuck)

どれに移しても、`pdp` のコードと State の置き方は同じ。違うのは、何を自分で持つかと、費用の形。料金は 2026-12 に各社の価格ページで見た値。

**結論: 自分用なら Cloudflare (R2 + Basin Catalog) がいちばん楽。** 動くものを置かず、手元の `PDP_PROFILE=basin uv run pdp ...` だけで使えば、持つのはバケットとトークンだけで、10 GB までは無料に収まる。外から MCP や元ファイルのアップロードを受けたくなったら、コンテナを足す ([templates/cloudflare](templates/cloudflare))。AWS は部品が多い (IAM、ECR、Lambda、スケジューラ) が、もう AWS で暮らしているとき、IAM で細かく権限を分けたいとき、Athena で書き込みまでしたいときに向く ([templates/aws](templates/aws))。MotherDuck は置き場ではなく、あとから足すエンジンとして考える (下)。

### Cloudflare と AWS

| | Cloudflare (Basin) | AWS (S3 Tables) |
|---|---|---|
| テーブル | R2 + Basin Catalog (Iceberg REST) | S3 Tables (Iceberg REST、SigV4) |
| 元ファイル | 同じ R2 バケットの `inbox/` | 別のふつうの S3 バケット (テーブルバケットには置けない) |
| 認証 | API トークン 1 つ。R2 の S3 API の鍵もそこから出す | IAM。鍵を配らず、Lambda のロールや手元の SSO で |
| 権限の細かさ | バケット単位 (トークンの権限) | テーブル単位 (IAM)。列や行は Lake Formation |
| 手入れ | compaction もスナップショットの削除も、自分でオンにする。compaction は有料、削除は無料 | 既定でオン (compaction、スナップショット、参照されないファイルの削除)。どれも料金がかかる |
| スナップショット | 削除をオンにしたときの既定は 30 日 | 既定は 120 時間 (5 日)。`forget` の記録と取り込みの履歴が 5 日で消えるので、pdp がテーブルを作るときに延ばす (`PDP_S3TABLES_SNAPSHOT_MAX_AGE_HOURS`、テンプレートは 30 日) |
| サーバなしの SQL | Basin SQL。読むだけで、`EXCLUDE`、`ILIKE`、`UNNEST`、`PIVOT` はない | Athena。Iceberg に INSERT、UPDATE、DELETE、MERGE までできる。Athena の DuckDB 版はプレビュー |
| 少しずつ流し込む | Basin Pipelines | Firehose (Iceberg に直接) |
| 外への転送料 | かからない | かかる |
| pdp を動かす場所 | Containers (Durable Object が起こす)。Workers の有料プランが要る | Lambda (コンテナのイメージ) + Function URL |
| 入口の認証 | Worker が Bearer トークンを見る (Cloudflare Access も前に置ける) | pdp が Bearer トークンを見る (Function URL は誰でも呼べる) |
| 毎日の取り込み | Worker の cron | EventBridge Scheduler |
| テンプレート | [templates/cloudflare](templates/cloudflare) (`cf` CLI、`./setup.sh`) | [templates/aws](templates/aws) (Terraform、`terraform apply`) |
| 手元で試したときの起動 | `cf dev` で、最初の MCP まで 13 秒 (コンテナの起動を含む) | Lambda の Runtime Interface Emulator で、初期化 1.5 秒 (イメージの取得とコンテナの起動は含まない) |

料金の目安:

| | Cloudflare | AWS |
|---|---|---|
| 保存 | R2 $0.015/GB 月 (10 GB まで無料) | S3 Tables $0.0265/GB 月 (オレゴンの例) + 監視料 1,000 オブジェクトあたり $0.025 |
| カタログの操作 | 月 100 万回まで無料、その先 100 万回 $9 | (保存料と手入れの料金に含まれる) |
| compaction | オンにしたときだけ。$0.005/GB + 100 万オブジェクト $2 (どちらも月の無料枠あり) | 1,000 オブジェクトあたり $0.002 + $0.005/GB |
| SQL | Basin SQL $0.0025/GB (月 10 GB まで無料、1 回 10 MB から) | Athena $5/TB (1 回 10 MB から)。DuckDB 版は $0.35/DPU 時 |
| pdp を動かす | Workers の有料プラン (月 $5 から) | Lambda (月 100 万リクエストと 40 万 GB 秒まで無料) + ECR のイメージの保存料 |

自分用の規模 (データ 1 GB、元ファイル月数十個、集計は日に数十回) なら、Cloudflare はコンテナなしで $0、コンテナありで Workers の有料プランの月 $5 ほど。AWS は S3 Tables の保存料と監視料、ECR の保存料で、月 1 ドルほどまでと見ている (計算の上だけで、請求を見たわけではない)。

### MotherDuck を足す

MotherDuck は、自分でデータを持つ置き場というより、DuckDB をクラウドで動かすエンジンと MCP の入口。この基盤では次のように使える。

- Iceberg の REST カタログをつなげる (2026-07 にプレビュー)。Basin Catalog (旧 R2 Data Catalog) は読み書きできる。手元の DuckDB と同じ方言で、ブラウザから集計できる
- ただし Iceberg のテーブルの手入れはしない。手入れは Basin Catalog や S3 Tables に任せる
- MotherDuck のホストする MCP は、pdp の context (caveat の除外、`sensitivity: secret` の列を隠す、metric の定義) を通らない。エージェントの入口は pdp のまま、MotherDuck は人が見るときに使う
- Lite は無料 (保存 10 GB、計算 月 10 時間、3 人まで)。Business は組織あたり月 $250 + 使った分

価格とプランの出典: [R2 Data Catalog の料金](https://developers.cloudflare.com/r2/data-catalog/platform/pricing/)、[Basin Catalog の料金](https://developers.cloudflare.com/basin-catalog/platform/pricing/)、[S3 の料金 (Tables)](https://aws.amazon.com/s3/pricing/)、[S3 Tables の手入れ](https://docs.aws.amazon.com/AmazonS3/latest/userguide/s3-tables-maintenance.html)、[Lambda の料金](https://aws.amazon.com/lambda/pricing/)、[MotherDuck の料金](https://motherduck.com/product/pricing/)。

## S3 Tables に移す

この手順は AWS の認証情報がなかったので、**実際には実行していない**。boto3 の呼び出し (API の名前とパラメータ) を、サービスモデルに照らして確かめただけ。

入口 (MCP、元ファイルのアップロード、毎日の取り込み) まで立てるなら、Terraform のテンプレート [templates/aws](templates/aws) を使う。バケット、Lambda、トークンをまとめて作り、手元の `inbox/` は `pdp push-raw` で上げて Lambda で取り込む。下の `s3tables_setup.py` は、バケットだけを作って手元から使うとき。

```bash
uv run python scripts/aws/s3tables_setup.py --region ap-northeast-1 --name pdp
```

```bash
./scripts/migrate.sh s3tables
```

`s3tables_setup.py` がやること:

- テーブルバケット `pdp` を作る (あれば使う)
- 元ファイル用のふつうの S3 バケット `pdp-raw-<account>` を作り、パブリックアクセスを全部止める (テーブルバケットには任意のファイルを置けない)
- `profiles/s3tables.env` を書く (ARN と raw のバケット。秘密は書かない)

S3 Tables はスナップショットを既定で 120 時間 (5 日) しか残さない。`forget` の記録や取り込みの履歴はスナップショットにあるので、`profiles/s3tables.env` に `PDP_S3TABLES_SNAPSHOT_MAX_AGE_HOURS=720` を足しておくと、pdp がテーブルを作るときに 30 日にする (`PDP_S3TABLES_MIN_SNAPSHOTS` は残す数、既定 10)。設定はテーブルごとなので、テーブルを作る前に足す。

認証は AWS の通常の認証情報 (`AWS_PROFILE`、`aws sso login`、環境変数) を使う。PyIceberg は SigV4 で S3 Tables の Iceberg REST を呼び、DuckDB は `credential_chain` の secret と `ATTACH ... (TYPE iceberg, ENDPOINT_TYPE s3_tables)` で読む。

要る権限の目安:

- `s3tables:` CreateTableBucket、ListTableBuckets、GetTableBucket、CreateNamespace、ListNamespaces、GetNamespace、CreateTable、ListTables、GetTable、GetTableMetadataLocation、UpdateTableMetadataLocation、GetTableData、PutTableData、PutTableMaintenanceConfiguration (スナップショットを延ばすとき) (片付けに DeleteTable、DeleteNamespace、DeleteTableBucket)
- `s3:` CreateBucket、PutBucketPublicAccessBlock、GetBucketPublicAccessBlock (かけたことを読んで確かめる)、ListBucket、GetObject、PutObject (片付けに ListBucketVersions、DeleteObject、DeleteObjectVersion、DeleteBucket。古い版と削除マーカーまで消すので)
- `sts:GetCallerIdentity`

片付け (テーブル、名前空間、テーブルバケット、raw のバケットを消す):

```bash
uv run python scripts/aws/s3tables_setup.py --region ap-northeast-1 --name pdp --teardown
```

本物で確かめること:

- PyIceberg の SigV4 での書き込み (テーブルの作成、追記、ファイルごとの置き換え)
- `pdp sync-docs` のテーブルのプロパティ (`comment`、`pdp.grain`) を S3 Tables が受け付けるか
- DuckDB の `ENDPOINT_TYPE s3_tables` での読み取りと、sandbox (`allowed_directories` にテーブルバケットの場所とエンドポイントを入れる) で集計が通るか
- Athena (DuckDB) から同じテーブルを読む。Athena の DuckDB 版は Glue Data Catalog 経由で Iceberg を読むので、S3 Tables を Glue と統合する設定が要る

## Cloudflare (Basin Catalog + R2) に移す

手順は [CLOUDFLARE.md](CLOUDFLARE.md)。`./scripts/migrate.sh basin` は上と同じことをする。
バケット、カタログ、トークン、手入れの設定、Worker とコンテナのデプロイまでをまとめてやるなら、`cf` CLI のテンプレート [templates/cloudflare](templates/cloudflare) の `./setup.sh`。`profiles/basin.env` も書くので、秘密 (`templates/cloudflare/.secrets/env`) を読み込んでから `./scripts/migrate.sh basin` で手元の元ファイルを移せる。

# ローカルからオブジェクトストレージへ移す

ローカル (`warehouse/` と SQLite のカタログ) で育てた基盤を、S3 Tables や Cloudflare (Basin Catalog + R2) に移す手順と、試した結果。

## 考え方: テーブルは移さず、元ファイルを移して取り込み直す

Iceberg のテーブル (メタデータとデータファイル) をそのままコピーする方法もある。ただ、S3 Tables はデータの置き場所を自分で管理するので、外で作ったテーブルを持ち込みにくい。カタログをまたいでスナップショットの履歴を持ち込むのも面倒になる。

そこで、テーブルではなく元ファイル (`inbox/`) を移し、移行先で取り込みをやり直す。取り込みは冪等で、元ファイルとパイプラインのハッシュをスナップショットに残しているので、同じ State が再現できる。失うのは、ローカルでのスナップショットの日時だけ。

これは設計の確認にもなる。**元ファイルとパイプライン (コード) と context (意味) があれば、テーブルはいつでも作り直せる。** だから元ファイルも State として、オブジェクトストレージの raw に置く。

## 手順 (どの移行先でも同じ)

`scripts/migrate.sh <profile>` が順にやる。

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

## S3 Tables に移す

この手順は AWS の認証情報がなかったので、**実際には実行していない**。boto3 の呼び出し (API の名前とパラメータ) を、サービスモデルに照らして確かめただけ。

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

認証は AWS の通常の認証情報 (`AWS_PROFILE`、`aws sso login`、環境変数) を使う。PyIceberg は SigV4 で S3 Tables の Iceberg REST を呼び、DuckDB は `credential_chain` の secret と `ATTACH ... (TYPE iceberg, ENDPOINT_TYPE s3_tables)` で読む。

要る権限の目安:

- `s3tables:` CreateTableBucket、ListTableBuckets、GetTableBucket、CreateNamespace、ListNamespaces、GetNamespace、CreateTable、ListTables、GetTable、GetTableMetadataLocation、UpdateTableMetadataLocation、GetTableData、PutTableData (片付けに DeleteTable、DeleteNamespace、DeleteTableBucket)
- `s3:` CreateBucket、PutBucketPublicAccessBlock、ListBucket、GetObject、PutObject (片付けに DeleteObject、DeleteBucket)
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

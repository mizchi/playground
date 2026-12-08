# AWS に立てるテンプレート (Terraform)

S3 Tables にテーブルを、ふつうの S3 に元ファイルを置き、Lambda (コンテナ) で `pdp` を動かす。
Cloudflare 版 ([../cloudflare](../cloudflare)) と同じ入口 (MCP、`PUT /inbox`、毎日の取り込み) を、AWS のサービスで組む。
二つの違いは [../../MIGRATION.md](../../MIGRATION.md) の「Cloudflare と AWS のどちらに置くか」。

```
MCP クライアント ──HTTPS──▶ Function URL ──▶ Lambda pdp-http   ──▶ S3 Tables (Iceberg)
 (Bearer トークン)                            (Lambda Web Adapter    S3 pdp-raw-<account> (元ファイル)
                                               + pdp mcp --http)
EventBridge Scheduler (毎日 03:17 JST) ──▶ Lambda pdp-ingest (POST /ingest)
```

## 要るもの

- AWS のアカウントと、IAM ロールや Lambda を作れる認証情報 (`aws sso login`、`AWS_PROFILE` など)
- Terraform 1.11 以上、Docker (イメージを手元でビルドして ECR に送る)、AWS CLI v2

## 立てる

この実験のディレクトリ (`2026-12-07-personal-data-platform/`) で:

```bash
cd templates/aws
```

```bash
terraform init
```

```bash
terraform apply
```

既定 (`ap-northeast-1`、x86_64) から変えるものは、`-var` ではなく `terraform.tfvars` に書く。あとで `terraform apply` だけを打っても、同じ値が使われるように (`-var` は付けたときだけ効く。付け忘れると既定に戻り、Lambda が作り直される)。ほかに変えられるものは `variables.tf` にある。`terraform.tfvars` は `.gitignore` に入っている。

Apple Silicon の Mac なら、Lambda も arm64 にするとビルドが速い (x86 のエミュレーションがいらない):

```bash
echo 'architecture = "arm64"' >> terraform.tfvars
```

```bash
terraform apply
```

`terraform apply` がやること:

1. テーブルバケット `pdp` と、元ファイルのバケット `pdp-raw-<account>` を作る (元ファイルのバケットは、パブリックアクセスを全部止めて、版を残す)
2. リポジトリの `Dockerfile` のイメージに Lambda Web Adapter を重ねて、ECR に送る (`build_push.sh`)
   - タグは中身 (`pdp/`、`context/`、`pipelines/`、依存) のハッシュ。変わったときだけビルドする
3. Bearer トークンを作って SSM Parameter Store に置く。値は Terraform の state にも plan にも出ない
4. Lambda を 2 つ作る
   - `pdp-http`: Function URL で MCP と元ファイルのアップロードを受ける
   - `pdp-ingest`: スケジューラが毎日呼ぶ。URL はない
5. pdp がテーブルを作るとき、スナップショットを 30 日残すようにする (S3 Tables の既定は 5 日)

## 使う

Claude Code に足す (トークンは SSM から読む):

```bash
eval "$(terraform output -raw claude_mcp_add)"
```

元ファイルを送る (通らなければ 422 と理由が返る):

```bash
curl -X PUT -H "Authorization: Bearer $(eval "$(terraform output -raw token_command)")" --data-binary @money_2026-12.csv "$(terraform output -raw inbox_url)money_2026-12.csv"
```

取り込みは毎日 03:17 (JST) に走る。今すぐ走らせて結果を見る:

```bash
eval "$(terraform output -raw ingest_now)"
```

手元の pdp から同じデータを読み書きする (秘密はない。認証は手元の AWS の認証情報):

```bash
terraform output -raw profile > ../../profiles/s3tables.env
```

```bash
(cd ../.. && PDP_PROFILE=s3tables uv run pdp sql "SELECT COUNT(*) FROM finance.transactions")
```

### 手元のデータを移す

手元の `inbox/` を raw に上げてから、Lambda で取り込む (テーブルは移さず、元ファイルから作り直す。[../../MIGRATION.md](../../MIGRATION.md)):

```bash
terraform output -raw profile > ../../profiles/s3tables.env
```

```bash
(cd ../.. && PDP_PROFILE=s3tables uv run pdp push-raw)
```

```bash
eval "$(terraform output -raw ingest_now)"
```

`scripts/aws/s3tables_setup.py` でバケットを作ってあるときは、Terraform に取り込んでから apply する:

```bash
terraform import aws_s3tables_table_bucket.lake "arn:aws:s3tables:ap-northeast-1:<account>:bucket/pdp"
```

```bash
terraform import aws_s3_bucket.raw "pdp-raw-<account>"
```

### 直したとき

- context やパイプラインを直したら、`terraform apply` をもう一度。イメージに焼き込んでいるので、ビルドし直して Lambda を差し替える
- トークンを替えるときは、`terraform.tfvars` の `token_version` を上げて (なければ `token_version = 2` を足して) `terraform apply`。動いている Lambda も起こし直す。`-var token_version=2` で済ませると、次に `-var` なしで apply したときに 1 に戻り、トークンがまた替わる (登録した MCP クライアントが 401 になる)
- ECR のイメージは、タグのないものだけを自動で消す。タグ付きの古いイメージ (前のビルド) は残るので、要らなくなったら ECR のコンソールか `aws ecr batch-delete-image` で消す。Lambda が使っているタグ (`terraform output` の `image`) は消さない

## 中身

| ファイル | 役目 |
|---|---|
| `main.tf` | バケット、ECR、イメージのビルド、トークン、Lambda、Function URL、スケジューラ、IAM |
| `variables.tf` / `outputs.tf` | 変えられるもの / 使うときのコマンド |
| `Dockerfile` | リポジトリのイメージ (`BASE`) に Lambda Web Adapter を重ねる。DuckDB の拡張を読めるようにする |
| `lambda-entry.sh` | SSM からトークンを読み、`PDP_MCP_TOKEN` にしてから pdp を起こす |
| `build_push.sh` | `terraform apply` から呼ばれる。ビルドして ECR に送る (同じタグがあれば何もしない) |
| `tests/plan.tftest.hcl` | AWS につながずに plan を確かめる (`terraform test`) |

- Lambda の中は、Cloudflare 版のコンテナと同じ `pdp mcp --http 0.0.0.0:8080 --allow-ingest`
- 認証は pdp がする (`PDP_MCP_TOKEN` があれば、`/healthz` 以外に Bearer トークンを求める)。Function URL は誰でも呼べるので、トークンだけが守り
- Lambda のロールは、テーブルの読み書き、元ファイルの読み書き (消せない)、トークンの読み取りだけ

## 片付け

テーブルと元ファイルも消える。残したい元ファイルは先に取っておく。消す前に、消せる設定で一度 apply する:

```bash
terraform apply -var force_destroy=true
```

```bash
terraform destroy -var force_destroy=true
```

## 気をつけること

- Function URL のリクエストと応答は、それぞれ 6 MB まで。大きい元ファイルは、分けて送るか、`pdp push-raw` で raw に直接置く
- 取り込みが 2 つ同時に走ってコミットがぶつかると、後の方のファイルは失敗になる (二重には入らない)。次の取り込みで入るが、毎日の取り込みと `ingest_now` はなるべく重ねない
- 作ったばかりのアカウントは、Lambda の同時実行の上限が小さい (10 など)。このテンプレートは同時実行を予約していない
- Lambda の無料枠は、月 100 万リクエストと 40 万 GB 秒。個人の規模なら、かかるのは主に S3 Tables、S3、ECR の保存料

## 確かめたこと、確かめていないこと

AWS のアカウントは使っていない。手元で確かめたのは次のところまで。

- `terraform validate`、`terraform fmt`、`terraform test` (AWS のプロバイダを mock にして plan を見る。5 件)
  - pdp の設定、`pdp-ingest` にトークンがないこと、Function URL の 2 つの許可
  - Lambda のロールに消す権限やワイルドカードがないこと
  - arm64、トークンの替え方、名前とアーキテクチャの検査
- `build_push.sh` を、偽の `aws` と手元のレジストリで 2 回回した。1 回目はビルドして送り、2 回目は何もしない。送ったものは OCI のイメージのマニフェスト (アテステーションの入ったリストではない)
- Lambda のイメージ (1.05 GB) を、Lambda と同じ条件で動かした
  - Lambda の Runtime Interface Emulator と Lambda Web Adapter を使い、ファイルシステムは読み取り専用 (`/tmp` だけ書ける)、root でない利用者
  - データは手元のエミュレータ (RustFS + Iceberg REST)
  - トークンは、SSM の代わりの moto から `lambda-entry.sh` が読んだ
  - Function URL の形のイベントで、`/healthz` は 200、トークンなしと違うトークンは 401、`run_sql` は 0.5 秒で 1047 行
  - `PUT /inbox`: パイプラインのない CSV は 422、通るものは raw に置かれる
  - スケジューラの形のイベントで `pdp-ingest` が `/ingest` を走らせ、3 行入った (確かめたあと `pdp forget` で外した)

確かめていない (本物のアカウントが要る):

- `terraform apply` そのもの。IAM の権限で、S3 Tables の読み書き (PyIceberg の SigV4、DuckDB の `ENDPOINT_TYPE s3_tables`) と、テーブルごとのスナップショットの設定が通るか
- 本物の Lambda で、1 GB のイメージの起動にかかる時間
- Function URL を通したときのヘッダや本文の扱い (Runtime Interface Emulator はイベントを直接送るので、Function URL そのものは通っていない)
- スケジューラから実際に `pdp-ingest` が呼ばれるか

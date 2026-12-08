# Cloudflare で組むときのパターン

データを R2 に置き、Cloudflare の中で取り込みからエージェントの入口まで完結させる構成。
State の置き方 (データは Iceberg、意味は git) と `pdp` のコードは、ローカルや S3 Tables のときと同じ。替わるのは backend と、入口が Worker になることだけ。

Cloudflare は 2026-10-01 に、データまわりの製品を Basin という名前にまとめた。R2 Data Catalog は Basin Catalog に、R2 SQL は Basin SQL に、Cloudflare Pipelines は Basin Pipelines になった。データは今も R2 に置かれる ([changelog](https://developers.cloudflare.com/changelog/product/basin-sql/))。以下は新しい名前で書く。

## 構成

```
 スマホ / PC                          Cloudflare
┌──────────────┐  PUT /inbox/x.csv   ┌────────────────────┐
│ ショートカット │ ──────────────────▶ │ Worker              │
│ curl          │ ◀── 200 / 422 ───── │ - Bearer 認証        │
└──────────────┘     (検査の結果)     │ - cron (毎日)        │
┌──────────────┐  POST /mcp          │ - コンテナに中継      │
│ Claude Code   │ ──────────────────▶ │ - State に触らない    │
│ (どこからでも)  │                     └────────┬───────────┘
└──────────────┘                               │ Durable Object
                                               ▼
                                     ┌────────────────────┐  Iceberg REST   ┌──────────────────┐
                                     │ Container           │ ─────────────▶ │ Basin Catalog     │
                                     │ pdp mcp --http      │  (API トークン)  │ (旧 R2 Data       │
                                     │ - 元ファイルの検査   │                 │  Catalog)         │
                                     │ - 取り込み          │                 │ 手入れは自分で    │
                                     │ - DuckDB + context/ │                 │ オンにする        │
                                     └─────────┬──────────┘                 └────────┬─────────┘
                                               │ S3 API (元ファイル)                   │
                                               ▼                                     ▼
                                     ┌────────────────────────────────────────────────────────┐
                                     │ R2 バケット pdp:  inbox/ (元ファイル)  +  Iceberg のデータ  │
                                     └────────────────────────────────────────────────────────┘
  手元: uv run pdp ... (PDP_PROFILE=basin) も、同じカタログを直接読む。R2 は転送料がかからない
```

| 役割 | 使うもの | このリポジトリの場所 |
|---|---|---|
| データ | R2 (Iceberg の Parquet) | — |
| カタログ | Basin Catalog (Iceberg REST、API トークン) | `pdp/lake.py` の `basin` |
| 元ファイル | 同じ R2 バケットの `inbox/` | `PDP_RAW=r2://pdp` |
| 入口 | Worker (認証、cron、コンテナへの中継) | `cloudflare/src/index.ts` (wrangler 版)、`templates/cloudflare/src/index.ts` (cf 版) |
| 検査、取り込み、エンジン | Container の中の `pdp mcp --http --allow-ingest` (DuckDB) | `Dockerfile` |
| 意味 (コンテキスト) | git の `context/`。イメージに焼き込む | `context/` |
| 手元からの分析 | DuckDB (`PDP_PROFILE=basin uv run pdp ...`) | `profiles/basin.env.example` |

### 流れ

- **元ファイルを入れる**: `PUT /inbox/money_2026-12.csv` (Bearer トークンつき)。Worker がコンテナに渡し、コンテナがパイプラインで変換してみて検査する (主キーの重なり、列がまるごと NULL になった、など)。通れば R2 の `inbox/` に置いて 200、通らなければ置かずに 422 と理由を返す。スマホのショートカットや、手元の `curl` から送れる。手元にファイルがあるなら `PDP_PROFILE=basin uv run pdp check <file>` で同じ検査をしてから `pdp push-raw` でもよい
- **取り込む**: Worker の cron が毎日コンテナの `POST /ingest` を呼び、コンテナが `pdp ingest` を走らせる。R2 の `inbox/` を読み、Basin Catalog のテーブルに追記する。今すぐなら `POST /ingest`。パイプラインを直したあとは `POST /ingest?reprocess=1`
- **聞く**: Claude Code などから `https://<自分のドメイン>/mcp` に MCP でつなぐ。Worker が認証してコンテナに渡し、コンテナの `pdp` が `model.*` の VIEW、metric、caveats を使って答える。ローカルの MCP と同じツール (`get_context`、`query_metric`、`run_sql`)
- **コンテキストを直す**: `context/` を git で直し、`pdp lint` を通してから `wrangler deploy` する。イメージに焼き込むので、デプロイされている意味と git の履歴が揃う

## なぜコンテナにしたか

Worker から直接 Basin SQL を呼ぶ形も考えた。Basin SQL は 2026 年に JOIN、集計、ウィンドウ関数まで使えるようになり、R2 のデータをサーバなしで集計できる。それでもコンテナにした理由:

- **コンテキスト層をそのまま使える**: caveat の除外 (`model.*` の VIEW)、metric のコンパイル、注意の添え方、lint は Python で書いてある。Worker に移すと TypeScript で書き直すことになり、ローカルと Cloudflare で答えがずれうる
- **方言が同じ**: metric の式は DuckDB の SQL。Basin SQL は別のエンジンなので、`GROUP BY ALL` や `FILTER (WHERE ...)` が通るかを確かめ直す必要がある
- **手元と同じものが動く**: `docker run` で手元でも同じイメージを試せる (下の「確かめたこと」)

Basin SQL が向くのは、ダッシュボードやスマホからの単発の集計 (`wrangler basin sql query` やダッシュボードの SQL エディタ)。データが大きくなってコンテナの DuckDB で足りなくなったら、Basin SQL に寄せることを考える。ただ、自分用の規模ではまず来ない。

## 置き方の決めごと

- **バケットは 1 つ**: Basin Catalog を有効にしたバケット `pdp` に、Iceberg のデータと `inbox/` の両方を置く。分けたければ `PDP_RAW_BUCKET` で別にできる
- **秘密は 3 種類**: Worker の `MCP_TOKEN` (入口)、`PDP_BASIN_TOKEN` (カタログ。R2 と Basin Catalog の権限)、`PDP_R2_ACCESS_KEY` / `PDP_R2_SECRET_KEY` (コンテナが `r2://pdp/inbox/` を読み書きするための S3 API の鍵)。どれも `wrangler secret put` で入れる (cf 版のテンプレートは `setup.sh` がトークンを作って、デプロイのときにまとめて渡す)
- **入口は自分のドメインだけ**: `workers_dev: false`。Cloudflare Access を前に置くなら、Access が OAuth を受け持てる (Cloudflare の [MCP サーバを Access で守る手順](https://developers.cloudflare.com/cloudflare-one/access-controls/ai-controls/secure-mcp-servers/))。この Worker は Bearer トークンだけを見ている。Access の JWT の検証は書いていない
- **State に触るのはコンテナだけ**: Worker は R2 のバインディングを持たず、認証して中継するだけ。書き込み (`PUT /inbox`、`POST /ingest`) は MCP のツールにせず、Worker の cron と、認証つきのリクエストからだけ呼ぶ。MCP のツールは読み取り専用で、`sensitivity: secret` のデータセットと列はエージェントに見せない
- **外すのは手元から**: 間違えて入れたファイルを外す (`pdp forget`) のは、手元の CLI から。HTTP には出していない

## 組み立て方

**コピペで立てるなら、`cf` CLI のテンプレート [templates/cloudflare](templates/cloudflare) を使う。** 下の手順 (バケット、カタログ、トークン、秘密、手入れ、デプロイ) を `./setup.sh` 1 本にしたもの。コンテナは Durable Object の scheduling (`ctx.container`) で起こす。
この節の手順と `cloudflare/` は wrangler で組んだ最初の版で、運用の練習 (`scripts/drill/`) が `wrangler dev` で使っている。`cloudflare/` が使う `@cloudflare/containers` の `Container` クラスは deprecated になった。

Cloudflare のアカウントで、次の順に実行する予定 (試していない。下の「確かめていないこと」)。

```bash
cd 2026-12-07-personal-data-platform/cloudflare && npm install
```

```bash
npx wrangler r2 bucket create pdp
```

```bash
npx wrangler basin catalog enable pdp
```

出てきた Catalog URI と warehouse を `wrangler.jsonc` の `vars` に書き、秘密を入れる。

```bash
npx wrangler secret put MCP_TOKEN
```

```bash
npx wrangler secret put PDP_BASIN_TOKEN
```

```bash
npx wrangler secret put PDP_R2_ACCESS_KEY
```

```bash
npx wrangler secret put PDP_R2_SECRET_KEY
```

ローカルのデータを移す (元ファイルを R2 に上げて、取り込み直す)。`profiles/basin.env.example` を `profiles/basin.env` にコピーして書き換えてから:

```bash
cd .. && PDP_BASIN_TOKEN=... PDP_R2_ACCESS_KEY=... PDP_R2_SECRET_KEY=... ./scripts/migrate.sh basin
```

Worker とコンテナをデプロイして、Claude Code から使う。`workers_dev: false` なので `*.workers.dev` の URL はない。先に `wrangler.jsonc` の `routes` のコメントを外し、Cloudflare にある自分のゾーンのドメイン (例: `pdp.example.com`) を書く。`custom_domain: true` なら、デプロイのときに DNS のレコードと証明書を Cloudflare が作る。

```bash
cd cloudflare && npx wrangler deploy
```

```bash
claude mcp add --transport http pdp https://<自分のドメイン>/mcp --header "Authorization: Bearer <MCP_TOKEN>"
```

Iceberg の手入れ (compaction、古いスナップショットの削除) は、Basin Catalog では自分でオンにする。オンにすれば Basin Catalog がやる。設定は `wrangler basin catalog compaction` と `wrangler basin catalog snapshot-expiration` (cf 版のテンプレートは `setup.sh` が、compaction 128 MB と、30 日より古いスナップショットの削除をオンにする)。compaction は処理した量で課金され、スナップショットの削除は無料。

## 確かめたこと (手元で)

Cloudflare のアカウントは使っていない。手元で確かめたのは次のところまで。

| 確かめたこと | どうやって | 結果 |
|---|---|---|
| Worker の型 | `npx tsc --noEmit` | エラーなし |
| 認証 | `wrangler dev` に、トークンなしと違うトークンで `/mcp` | どちらも 401 |
| MCP の中継 | `wrangler dev` → コンテナ (`docker run`) → RustFS + REST カタログ | ツール 3 つが動き、集計がローカルと同じ |
| 1 か月の運用 | `scripts/drill/run.py --pdp docker` (Worker → コンテナ → エミュレータ) | 29 項目が期待どおり。手元のプロセスで動かしたときと同じ出力 |
| デプロイし忘れ | 古い context を焼き込んだイメージを、新しいデータに当てる (`scripts/drill/image_check.py`) | 新しいテーブルはエージェントに見せない。cron は何も変えない。lint が 4 件知らせる |
| 元ファイルの受け取り | `PUT /inbox/...` → コンテナの検査 → raw (RustFS) | 通るものは置かれ、形式が変わったものは 422 で置かれない ([OPERATIONS.md](OPERATIONS.md))。`..%2Fetc%2Fpasswd` は 400 |
| cron | `wrangler dev --test-scheduled` で scheduled を起動 | コンテナの `/ingest` が 200 |
| 取り込みから MCP まで | 12 月の 1 か月をダミーデータで回した ([OPERATIONS.md](OPERATIONS.md)) | 想定どおり (0 件の食い違い) |
| コンテナのイメージ | `docker build` (1.04 GB。2026-12-08 に uv のキャッシュを除いた。前は 1.55 GB。依存はキャッシュが効き、コードと context だけ変えたときは 15 秒) と `docker run` | 1〜1.6 秒で起動し (dockerd を起動した直後の 1 回目は 12 秒)、`pdp mcp --http` が動いた |

手元ではコンテナの代わりに、`.dev.vars` か `--var` の `PDP_ORIGIN` で、手元の `pdp mcp --http` か、`docker run --network host` のコンテナに渡している。

## 確かめていないこと

- Basin Catalog への接続 (API トークンでの認証、データファイルの読み書き)。手元の REST カタログは認証がなく、ストレージの鍵も配らない。Basin Catalog はトークンだけでデータも読み書きできる、とドキュメントにある
- Cloudflare Containers での起動 (`getContainer` から実際のコンテナへ)、コンテナから Basin Catalog と R2 への通信、起動にかかる時間
- イメージの大きさ (1.04 GB) が Containers のインスタンスの種類に収まるか
- Access の JWT の検証 (書いていない)
- 費用 (請求は見ていない)。Containers には Workers の有料プランが要る。Basin (R2 + Basin Catalog) そのものは要らず、R2 の契約 (カードの登録) だけでよい。料金の目安は [MIGRATION.md](MIGRATION.md) の「どこに置くか」

## Basin でできること (S3 と比べて)

Basin は、R2 の上に Iceberg のカタログ (Basin Catalog)、SQL (Basin SQL)、流し込み (Basin Pipelines) を載せたもの。AWS でいえば S3 Tables + Athena + Firehose にあたる。費用と、AWS で組むときとの違いは [MIGRATION.md](MIGRATION.md) の「どこに置くか」に、表でまとめた。

| | Basin | S3 (AWS) |
|---|---|---|
| Iceberg のカタログ | Basin Catalog。R2 のバケットごとにオンにする | S3 Tables。テーブル用の専用のバケット |
| 元ファイル | 同じバケットに置ける | 別のふつうの S3 バケット |
| 認証 | API トークン (カタログとバケットの権限)。S3 API の鍵もトークンから出す | IAM (SigV4) |
| 手入れ | compaction とスナップショットの削除は、自分でオンにする | 既定でオン。スナップショットは既定で 5 日しか残らない |
| SQL | Basin SQL。読むだけ。`EXCLUDE`、`ILIKE`、`UNNEST`、`PIVOT` はない | Athena。Iceberg への書き込みと MERGE もできる |
| 流し込み | Basin Pipelines | Firehose |
| 細かい権限 | バケット単位 | テーブル単位 (IAM)、列と行 (Lake Formation) |
| 外への転送料 | かからない | かかる |

この基盤に効く違い:

- **転送料がない**: 手元の DuckDB から何度読んでも、転送の料金がかからない。手元で分析する使い方に合う
- **手入れは自分でオンにする**: 放っておくと、小さなファイルと古いスナップショットがたまる。テンプレートの `setup.sh` でオンにする
- **権限が粗い**: トークンはバケット単位なので、`sensitivity: secret` の列を守るのは pdp の context 層 (エージェントに見せない) だけ。S3 Tables なら Lake Formation で列ごとに止められる
- **Basin SQL は pdp の代わりにならない**: 方言が違い、読むだけ。metric と caveat は pdp (DuckDB) を通す

## ほかの組み方

- **Basin Pipelines で取り込む**: ブラウザの履歴や Webhook のように、少しずつ届くイベントは、Pipelines で Iceberg のテーブルに直接流せる。その場合は `pipelines/*.sql` を通らないので、意味づけ (`context/`) と lint だけをこちらで持つ
- **コンテナを置かない**: 入口の MCP を持たず、手元の `PDP_PROFILE=basin uv run pdp mcp` だけで使う。Worker は元ファイルの受け取りと cron だけにする。cron の取り込みもやめるなら、`pdp ingest` を手元や GitHub Actions で回す
- **MotherDuck を足す**: MotherDuck は Basin Catalog (旧 R2 Data Catalog) をつないで読み書きできる。人がブラウザから集計するのに使い、エージェントの入口は pdp のままにする (MotherDuck の MCP は pdp の context を通らない)。[MIGRATION.md](MIGRATION.md) の「MotherDuck を足す」

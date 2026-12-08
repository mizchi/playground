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
                                     │ - 取り込み          │                 │ compaction などは  │
                                     │ - DuckDB + context/ │                 │ 自動              │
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
| 入口 | Worker (認証、cron、コンテナへの中継) | `cloudflare/src/index.ts` |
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
- **秘密は 3 種類**: Worker の `MCP_TOKEN` (入口)、`PDP_BASIN_TOKEN` (カタログ。R2 と Basin Catalog の権限)、`PDP_R2_ACCESS_KEY` / `PDP_R2_SECRET_KEY` (コンテナが `r2://pdp/inbox/` を読み書きするための S3 API の鍵)。どれも `wrangler secret put` で入れる
- **入口は自分のドメインだけ**: `workers_dev: false`。Cloudflare Access を前に置くなら、Access が OAuth を受け持てる (Cloudflare の [MCP サーバを Access で守る手順](https://developers.cloudflare.com/cloudflare-one/access-controls/ai-controls/secure-mcp-servers/))。この Worker は Bearer トークンだけを見ている。Access の JWT の検証は書いていない
- **State に触るのはコンテナだけ**: Worker は R2 のバインディングを持たず、認証して中継するだけ。書き込み (`PUT /inbox`、`POST /ingest`) は MCP のツールにせず、Worker の cron と、認証つきのリクエストからだけ呼ぶ。MCP のツールは読み取り専用で、`sensitivity: secret` のデータセットと列はエージェントに見せない
- **外すのは手元から**: 間違えて入れたファイルを外す (`pdp forget`) のは、手元の CLI から。HTTP には出していない

## 組み立て方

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

Worker とコンテナをデプロイして、Claude Code から使う:

```bash
cd cloudflare && npx wrangler deploy
```

```bash
claude mcp add --transport http pdp https://<自分のドメイン>/mcp --header "Authorization: Bearer <MCP_TOKEN>"
```

Iceberg の手入れ (compaction、古いスナップショットの削除) は Basin Catalog が自動でやる。設定は `wrangler basin catalog compaction` と `wrangler basin catalog snapshot-expiration`。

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
| コンテナのイメージ | `docker build` (1.55 GB。依存はキャッシュが効き、コードと context だけ変えたときは 15 秒) と `docker run` | 1〜1.6 秒で起動し (dockerd を起動した直後の 1 回目は 12 秒)、`pdp mcp --http` が動いた |

手元ではコンテナの代わりに、`.dev.vars` か `--var` の `PDP_ORIGIN` で、手元の `pdp mcp --http` か、`docker run --network host` のコンテナに渡している。

## 確かめていないこと

- Basin Catalog への接続 (API トークンでの認証、データファイルの読み書き)。手元の REST カタログは認証がなく、ストレージの鍵も配らない。Basin Catalog はトークンだけでデータも読み書きできる、とドキュメントにある
- Cloudflare Containers での起動 (`getContainer` から実際のコンテナへ)、コンテナから Basin Catalog と R2 への通信、起動にかかる時間
- イメージの大きさ (1.55 GB) が Containers のインスタンスの種類に収まるか
- Access の JWT の検証 (書いていない)
- 費用。Containers と Durable Objects は Workers の有料プランが要るはず。Basin SQL は読んだデータ量で課金される (2026-08 から 1 GB あたり $0.0025、月 10 GB まで無料、と changelog にある)

## ほかの組み方

- **Basin Pipelines で取り込む**: ブラウザの履歴や Webhook のように、少しずつ届くイベントは、Pipelines で Iceberg のテーブルに直接流せる。その場合は `pipelines/*.sql` を通らないので、意味づけ (`context/`) と lint だけをこちらで持つ
- **コンテナを置かない**: 入口の MCP を持たず、手元の `PDP_PROFILE=basin uv run pdp mcp` だけで使う。Worker は元ファイルの受け取りと cron だけにする。cron の取り込みもやめるなら、`pdp ingest` を手元や GitHub Actions で回す

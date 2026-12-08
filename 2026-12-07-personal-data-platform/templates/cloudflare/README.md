# Cloudflare に立てるテンプレート (cf CLI)

R2 + Basin Catalog にデータを置き、Worker を入口に、Durable Object が起こすコンテナで `pdp` を動かす。
組み方の考え方は [../../CLOUDFLARE.md](../../CLOUDFLARE.md)。ここはそれを `cf` (Cloudflare の CLI、2026-09 からベータ) で立てる手順。

## 要るもの

- Cloudflare のアカウント。Containers に Workers の有料プラン、R2 と Basin Catalog に R2 の契約 (カードの登録) が要る
- Node.js (LTS)、Docker (コンテナのイメージを手元でビルドして送る)、`jq`、`openssl`

## 立てる

この実験のディレクトリ (`2026-12-07-personal-data-platform/`) で:

```bash
cd templates/cloudflare
```

```bash
npm install
```

```bash
npx cf auth login
```

```bash
./setup.sh
```

自分のドメイン (Cloudflare にあるゾーン) で出すときは、`PDP_DOMAIN` を付ける。付けなければ `https://pdp.<サブドメイン>.workers.dev` になる。

```bash
PDP_DOMAIN=pdp.example.com ./setup.sh
```

`setup.sh` は何度回してもよい。あるものはそのまま使う。

1. R2 バケット `pdp` を作り、Basin Catalog を有効にする
2. API トークン `pdp-pdp` を作る。権限は Basin Catalog の読み書き (アカウント) と、バケット `pdp` の読み書きだけ。R2 の S3 API の鍵は、このトークンから出す (id と、値の SHA-256)
3. カタログの手入れをオンにする。compaction (128 MB) と、30 日より古いスナップショットの削除 (最後の 10 個は残す)。`PDP_SNAPSHOT_MAX_AGE` と `PDP_SNAPSHOT_KEEP` で変えられる
4. 入口の Bearer トークンを作り、Worker とコンテナをデプロイする

秘密は `.secrets/` に置き、画面には出さない。git には入らない。ログインの権限でトークンを作れないときは、`setup.sh` が止まって、ダッシュボードで作ったトークンを `.secrets/` に置く方法を出す。

トークンはバケットに絞ってあるので、どのアカウントのどのバケットのものかを `.secrets/scope` に残す。`PDP_BUCKET` を変えて回し直すと、前のトークンは使わずに止まる (別のバケットで立てるなら、テンプレートを別のディレクトリにコピーする)。

## 使う

```bash
claude mcp add --transport http pdp https://<URL>/mcp --header "Authorization: Bearer $(cat .secrets/mcp_token)"
```

元ファイルを送る (通らなければ 422 と理由が返る):

```bash
curl -X PUT -H "Authorization: Bearer $(cat .secrets/mcp_token)" --data-binary @money_2026-12.csv https://<URL>/inbox/money_2026-12.csv
```

取り込みは毎日 03:17 (JST) に cron が走らせる。今すぐなら `POST /ingest`。

手元の DuckDB から同じデータを読む (`setup.sh` が `../../profiles/basin.env` を書いている):

```bash
(cd ../.. && set -a && . templates/cloudflare/.secrets/env && set +a && PDP_PROFILE=basin uv run pdp sql "SELECT COUNT(*) FROM model.transactions")
```

context やパイプラインを直したら、`./setup.sh` をもう一度回す。イメージに焼き込んでいるので、デプロイし直しになる。

## 中身

| ファイル | 役目 |
|---|---|
| `cloudflare.config.ts` | Worker、cron、Durable Object、コンテナ、環境変数。アカウントとカタログの値は `settings.json` (`setup.sh` が書く) から読む |
| `src/index.ts` | 入口の Worker と、コンテナを起こす Durable Object (`PdpContainer`) |
| `setup.sh` | バケット、カタログ、トークン、手入れ、デプロイ |
| `config-env.d.ts` | config が使う Node の API の型 (Worker の型と同じ設定で型を見るため) |

コンテナは Durable Object の scheduling (`schedulingPolicy: "durable-object"`) で、`ctx.container` の API を直接使う。`@cloudflare/containers` の `Container` クラスは deprecated になり、前の scheduling では `cf deploy` が警告を出す。

- コンテナの中は `pdp mcp --http 0.0.0.0:8080 --allow-ingest` (リポジトリの `Dockerfile`)
- `/healthz` が返るまで最大 90 秒待ち、使われなければ 15 分で止まる
- `PDP_` で始まる環境変数は、そのままコンテナに渡す。`MCP_TOKEN` は渡さない

## 手元で試す

`cf dev` はコンテナも手元の Docker で起こす。`.dev.vars` で設定を上書きできる。

```bash
printf 'MCP_TOKEN=local-test-token\nPDP_BACKEND=local\nPDP_RAW=/tmp/pdp-raw\n' > .dev.vars
```

```bash
npx cf dev -- --port 8787
```

cron は `curl http://127.0.0.1:8787/cdn-cgi/local/scheduled` で走る。`.dev.vars` に `PDP_ORIGIN=http://127.0.0.1:8765` を書くと、コンテナの代わりに手元の `pdp mcp --http 127.0.0.1:8765 --allow-ingest` に渡す。

## 片付け

データも消える。残したい元ファイルは先に取っておく。

```bash
npx cf workers delete pdp
```

```bash
npx cf containers applications list
```

```bash
npx cf containers applications delete <上で出た pdp の id>
```

```bash
npx cf basin-catalog disable pdp
```

```bash
npx cf accounts tokens delete "$(cat .secrets/r2_access_key)"
```

バケットは中を空にしてから `npx cf r2 buckets delete pdp`。

## 確かめたこと、確かめていないこと

Cloudflare のアカウントは使っていない。手元で確かめたのは次のところまで。

- `npm run typecheck` (cf が config から作る型で `tsc`)、`cf build`、`cf deploy --prebuilt --dry-run` が通る。Durable Object の scheduling では deprecated の警告が出ない
- `settings.json` の `domain` で、`workersDev` と `domains` が切り替わる
- `cf dev` で、Worker → Durable Object → 手元の Docker のコンテナ (`pdp`) → MCP が動いた
  - 初回は起動を含めて 13 秒
  - トークンなしと違うトークンは 401、ファイル名がおかしい PUT は 400、パイプラインのない CSV は 422
  - cron の `/ingest` は 200
  - コンテナには `PDP_` の変数だけが渡り、`MCP_TOKEN` は渡らない
- `setup.sh` を、決まった JSON を返す偽の `cf` で 2 回回した
  - 1 回目は全部作り、2 回目はあるものを使う
  - トークンのポリシー、S3 の鍵 (id と SHA-256)、`settings.json`、`profiles/basin.env` ができる
  - 秘密の値は画面に出ず、一時ファイルも残らない

確かめていない (本物のアカウントが要る):

- `cf` の各 API の応答の形。`setup.sh` は、結果そのものと `{"result": ...}` のどちらでも読むようにしてある
- `cf auth login` のログインで、アカウントの API トークンを作れるか
- トークンの権限 (Basin Catalog の読み書き + バケットの読み書き) で、`pdp` の読み書きとカタログの手入れが通るか
- 本物の Containers で起動にかかる時間 (イメージは 1.04 GB)、2 回目からの `cf deploy` で秘密が残るか (`setup.sh` は毎回渡す)

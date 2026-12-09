# 運用の練習: 12 月の 1 か月をダミーデータで回す

設計どおりに作っても、実際に回すと足りないものが出てくる。そこで 2026-12 の 1 か月分を、ダミーデータで通しで動かしてみた。スマホからファイルを送る、夜の cron が取り込む、アプリの更新で形式が変わる、エクスポートを取り直す、新しいデータソースを足す、エージェントに分析させる、という流れ。

**注意: 演習はエミュレータのデータを全部消してから始める。** `.emulator/rustfs-data` (raw の元ファイルとテーブルのデータ) と `.emulator/rest-catalog/catalog.db` (テーブルとスナップショットの履歴) を消す。エミュレータに残したいデータがあるなら、先に `.emulator/` を別の場所にコピーしておく。演習の元ファイルは `.drill/` の中に作り直すので、リポジトリの `inbox/` は変えない。

```bash
./scripts/emulator/up.sh
```

```bash
uv run python scripts/drill/run.py
```

`pdp` を Docker のコンテナ (Cloudflare Containers に載せるのと同じイメージ) で動かすなら:

```bash
docker build -t pdp:dev .
```

```bash
uv run python scripts/drill/run.py --pdp docker
```

`scripts/drill/run.py` は各ステップに期待する結果を書いてあり (29 項目)、手元のプロセスでもコンテナでも全部そのとおりになった (想定と違ったこと 0 件)。2 つの出力は、どこで動かしたかの 1 行を除いて同じだった。出力の全体 (コンテナの回) は [examples/drill-log.txt](examples/drill-log.txt)。数字は乱数の種を固定しているので、何度実行しても同じになる。

## 何を使ったか

| 役 | 練習で使ったもの | 本番で想定しているもの |
|---|---|---|
| スマホ | `httpx` で `PUT /inbox/<name>` | iOS のショートカットや `curl` |
| 入口 | `wrangler dev` の Worker (`cloudflare/`) | Cloudflare Workers |
| コンテナ | 手元の `pdp mcp --http --allow-ingest` か、そのイメージ (`docker run`) | Cloudflare Containers (`Dockerfile`) |
| State | エミュレータ (RustFS + Iceberg の REST カタログ) | S3 Tables か Basin Catalog + R2 |
| PC での作業 | `pdp forget`、`pdp lint` など (CLI) | 同じ |
| context の変更 | `scripts/drill/changes/*.patch` を順に当てる | PR (人かエージェントが出す) |
| エージェント | MCP のツールを、Worker 経由でエージェントと同じ経路で呼ぶ台本 | Claude Code など |

ダミーデータは `scripts/drill/gen_dummy.py` が作る。1〜11 月は今までの合成データ (`scripts/gen_synthetic.py`) をそのまま使い、12 月分とカレンダーを足した。運用で起きそうな癖を、わざと入れてある (ファイルの冒頭に書いた)。

コンテキストとパイプラインは `.drill/home/` のコピーを使う (`PDP_HOME`)。コンテナのときは、これを読み取り専用でマウントする (本番ではイメージに焼き込み、直したらデプロイし直す。焼き込んだ形は下の「コンテナのイメージで確かめる」)。リポジトリの `context/` は 11 月までのデータに合わせたままにしてある。

## 起きたことと、基盤がしたこと

### 12/10 夜: 途中のエクスポートを送る

家計簿アプリの 12/1〜12/10 のエクスポート (`money_2026-12.csv`、27 行) をスマホから送った。コンテナが検査して、通ったので raw (`s3://raw/inbox/`) に置いた。その場で返事が返る。

```
$ PUT /inbox/money_2026-12.csv (1737 バイト) -> 200
  table: finance.transactions
  rows: 27
  period: ['2026-12-01', '2026-12-10']
  stored: s3://raw/inbox/money_2026-12.csv
  warn:  category: context にない値 医療 (context/model.yaml に説明を足す)
```

「医療」という新しいカテゴリが出た、という注意が付いた。ただ、このときは直さなかった (後で lint が拾う)。

夜の cron (Worker の `scheduled`) が取り込みを走らせて、27 行が入った。エージェントに「今月ここまでの支出は、先月の同じ時期と比べて」と聞かれたとして `query_metric` を呼ぶと、12/1〜12/10 が 62,070 円、11/1〜11/10 が 54,220 円になった。

### 12/31: ヘルスケアの 12 月分が、検査で止まる

ヘルスケアアプリが更新されていて、体重が `66.2kg` のように単位つきになっていた。今のパイプラインは `TRY_CAST(... AS DOUBLE)` なので、エラーにはならずに全部 NULL になる。検査がこれを止めた。raw には置かれない。

```
$ PUT /inbox/health_2026-12.csv (1066 バイト) -> 422
  error: weight_kg: 全部 NULL になった (これまでは 53%)。元ファイルの形式が変わっていないか
```

パイプラインで単位を取るように直し ([01-health-weight-unit.patch](scripts/drill/changes/01-health-weight-unit.patch))、送り直すと通った。

### 12/31: 家計簿の取り直しが、2 回止まる

12 月分を取り直して送った (`money_2026-12_full.csv`、92 行)。これもアプリが更新されていて、日付が `2026/12/01` から `2026-12-01` の形に変わっていた。

1 回目は変換できずに止まった。

```
error: finance.transactions.sql で変換できない: Invalid Input Error: Could not parse string "2026-12-01" according to format specifier "%Y/%m/%d"
```

両方の形式を読むようにパイプラインを直した ([02-money-date-format.patch](scripts/drill/changes/02-money-date-format.patch))。どちらの形式でもない日付は NULL になる。検査は、時刻の列に NULL があれば止める。

2 回目は、途中のエクスポートと ID が重なって止まった。ファイル名が違うので、置き換えではなく二重に数えることになるからだ。

```
error: 主キー (txn_id) の 27 件が、入っている money_2026-12.csv の行と重なる。money_2026-12.csv の取り直しなら `pdp forget money_2026-12.csv` で前のファイルを外してから入れる
```

PC で前のファイルを外して (`pdp forget money_2026-12.csv` で 27 行を外した)、送り直すと通った。外したことは台帳 (テーブルのプロパティ) とスナップショットに残り、raw に残っている前のファイルは二度と入らない。

### 1/1 朝: 取り込みと lint

取り込みで 12 月分の 2 ファイルが入った。このとき、直す前のパイプラインで入った 1〜11 月分があると知らせてきた。

```
finance.transactions: money_2026-12_full.csv を追記 (92 行)
finance.transactions: 11 ファイルが、いまの finance.transactions.sql と違う版で入っている (直したのなら --reprocess で入れ直す)
health.daily: health_2026-12.csv を追記 (31 行)
health.daily: 11 ファイルが、いまの health.daily.sql と違う版で入っている (直したのなら --reprocess で入れ直す)
```

lint も同じことと、12/10 に出ていた「医療」の件を warn で出した。

医療の説明を context に足し ([03-category-medical.patch](scripts/drill/changes/03-category-medical.patch))、`POST /ingest?reprocess=1` で 22 ファイルを入れ直した。lint はエラーも警告もなくなった。

### 1/2: 新しいデータソース (カレンダー) を足す

カレンダーアプリの 1 年分のエクスポート (`calendar_2026.csv`、514 件) を送った。まだパイプラインがないので、受け付けなかった。

パイプライン、データセット、関係、検証済みのクエリ、用語をまとめて足した ([04-add-calendar.patch](scripts/drill/changes/04-add-calendar.patch))。件名には人の名前が入るので、列を `sensitivity: secret` にした。

取り込む前の lint は「テーブルがない」をエラーにした。送り直して取り込み、`sync-docs` を通すと、lint はきれいになった。

### 1/2: エージェントに分析させる

Worker 経由の MCP で聞いた。

| 聞いたこと | ツール | 答え |
|---|---|---|
| 10〜12 月の支出 | `query_metric spending_jpy by month` | 320,990 / 270,070 / 291,500 円 |
| 12 月の体重 (形式が変わった分) | `query_metric avg_weight_kg by month` | 66.9 / 66.5 / 66.1 kg |
| 10〜12 月の貯蓄率 | `query_metric savings_rate by month` | 0.088 / 0.233 / **0.666** |
| 会議に使った時間 | `query_metric work_hours_in_meetings by month` | 37.5 / 30.5 / 30.0 時間 |
| 仕事の予定が多い日は外食が増えるか | 検証済みのクエリを `run_sql` | 3 件以上の日 0.52 回/日 (64 日)、2 件以下 0.31 回/日 (294 日) |

最後の傾向は、`gen_dummy.py` がわざと入れたもの。見つけられるかを確かめただけで、発見ではない。

**12 月の貯蓄率 0.666 は、context の誤りだった。** エージェントが `run_sql` で収入の内訳を調べると、12 月だけ「賞与」が 520,000 円入っていた。context は「収入 = 給与のみ」と書いていた。

そこで説明を直し、caveat `bonus-december` を足した ([05-bonus-caveat.patch](scripts/drill/changes/05-bonus-caveat.patch))。新しく作った `metrics: [income_jpy, savings_rate]` で対象を絞ったので、貯蓄率には注意が添えられ、支出には添えられない。lint では見つからない種類の誤りで、分析した側が context に戻す、という流れになる。

件名 (secret) は、どの経路でもエージェントには見えなかった。

| 試したこと | 結果 |
|---|---|
| `SELECT title FROM model.events` | 列がない (VIEW から外してある) |
| `SELECT * FROM lake.calendar.events` (カタログを直接) | 読めないテーブル |
| `SELECT * FROM read_csv('s3://raw/inbox/calendar_2026.csv')` (元ファイル) | 読めないテーブル |
| `query_metric event_count where "title LIKE '%佐藤%'"` | 列がない |
| `get_context` | 件名の説明に「secret: エージェントには見せない」とだけ出る |

自分 (CLI の `pdp sql`) からは件名も読める。

### 振り返り

何が起きたかは、Iceberg のスナップショットに残っている。

```
$ pdp history finance.transactions (12 月の分)
  append    +27   -0    計 982   money_2026-12.csv
  overwrite +0    -27   計 955   外した money_2026-12.csv
  append    +92   -0    計 1047  money_2026-12_full.csv
```

ほかに、入れ直し (reprocess) が 22 スナップショットある。最後に、もう一度取り込んでも何も変わらなかった (外したファイルも入らない)。

## コンテナのイメージで確かめる (context を焼き込んだ形)

練習のあとのエミュレータ (12 月分とカレンダーが入っている) に、マウントなしのイメージをそのまま当てた。本番と同じく、context とパイプラインはイメージの中のものを使う。

練習の最後の context を焼き込んだイメージ (`pdp:drill`) は、`build_image.sh` で作る。リポジトリの Dockerfile とコードに、`.drill/home/` の context とパイプラインを合わせてビルドし、イメージの中のファイルが `.drill/home/` と同じかをハッシュで確かめる。プロキシの内側なら `HTTPS_PROXY` をそのまま渡し、プロキシの CA は `DOCKER_BUILD_CA=<PEM のパス>` で渡す。

```bash
./scripts/drill/build_image.sh
```

```
リポジトリの context/ と pipelines/ からの違い:
  変わった    context/caveats.yaml
  変わった    context/glossary.md
  変わった    context/model.yaml
  増えた      context/queries/busy_days_eating_out.sql
  増えた      pipelines/calendar.events.sql
  変わった    pipelines/finance.transactions.sql
  変わった    pipelines/health.daily.sql
ビルドした: pdp:drill (60a38f439d3c、1 秒)
イメージの中の context/ と pipelines/ は .drill/home/ と同じ (9 ファイル)
```

依存のレイヤーは `pdp:dev` と同じなので、キャッシュが効いて数秒で終わる。2 つのイメージを、それぞれ当てる:

```bash
./scripts/emulator/up.sh
```

```bash
uv run python scripts/drill/image_check.py pdp:dev
```

```bash
uv run python scripts/drill/image_check.py pdp:drill
```

`pdp:dev` はリポジトリの context (11 月まで) を焼き込んだもの、つまり「context を直したのにデプロイし忘れた」状態。`pdp:drill` は練習の最後の context を焼き込んだもの、つまり「デプロイした」状態。結果の全体は [examples/image-check.txt](examples/image-check.txt)。`build_image.sh` で作り直した `pdp:drill` でも、起動の時間を除いて同じ結果になった。

表の起動の時間は examples/image-check.txt を取ったときのもの。dockerd を起動し直した直後の 1 回目だけ 12.2 秒かかり、続けて回すと 1.0〜1.6 秒だった。

| 確かめたこと | `pdp:dev` (デプロイし忘れ) | `pdp:drill` (デプロイ済み) |
|---|---|---|
| 起動 | 1.6 秒 | 1.6 秒 |
| `get_context` のデータセット | transactions, daily | transactions, daily, events |
| `calendar.events` の件数 | 読めないテーブル | 514 |
| `calendar.events` の件名 | 読めないテーブル | 列がない (secret) |
| `PUT health_2026-12.csv` | 422 (古いパイプラインでは体重が全部 NULL) | 200 (同じ中身がもう入っている) |
| `PUT calendar_2026.csv` | 422 (パイプラインがない) | 200 (同じ中身がもう入っている) |
| `POST /ingest` (cron) | 何も変えない | 何も変えない |
| `pdp lint` (コンテナの中) | warn 4 件 | error 0、warn 0 |

デプロイし忘れたイメージの lint は、次の 4 件を出した。

```
warn  datasets.transactions.fields.category: 説明のない値がある: 医療
warn  catalog: テーブル calendar.events が context にない。エージェントには見せない (context/model.yaml に足す)
warn  pipelines/finance.transactions.sql: 12 ファイルが、いまのパイプラインと違う版で入っている (...)
warn  pipelines/health.daily.sql: 12 ファイルが、いまのパイプラインと違う版で入っている (...)
```

**古いイメージが動いていても、State は壊れない。** cron の取り込みは何も入れず、古いパイプラインでは読めないファイルは検査で止まる。

この確認を組み立てているときに、穴に気づいて先に塞いだ。それまでは、context にないテーブルを、エージェントがそのまま読めた。そのままだと、デプロイし忘れたイメージからは、カレンダーの件名が secret と知らされないまま見えてしまう (実際に漏れるところは見ていない。試す前に直した)。いまは、context に書いていないテーブルはエージェントに見せない (説明のないデータは、何が入っているかわからないので出さない)。lint も「context にないテーブル」を warn にする。

## 回してみて足したもの

最初の設計になかったもので、この練習で足したもの:

| 足したもの | きっかけ |
|---|---|
| 取り込む前の検査 (`pdp check`、アップロード時): 主キーの重複と重なり、時刻の列の NULL、列がまるごと NULL になった、NULL が増えた、context にない値 | 形式の変更が、黙って NULL や二重計上になる |
| アップロードをコンテナで受けて、検査に通ったものだけ raw に置く。Worker は R2 に触らない | 送ったその場で、だめな理由がわかるようにしたかった |
| `pdp forget <file>`: 入れたファイルの行を外す。外したことも State に残る | ファイル名の違う取り直し |
| `pdp ingest --reprocess`: いまのパイプラインと違う版で入ったファイルを入れ直す。lint も知らせる | パイプラインを直すと、過去の分と食い違う |
| 1 つのファイルが失敗しても、ほかは進める | 1 つの形式変更で、全部の取り込みが止まっていた |
| `pdp history <table>`: スナップショットの履歴 | 何が起きたかを追いたい |
| lint: 主キーの重複、パイプラインの版の違い、取り込む前のデータセット、context にないテーブル | 重複は lint でも見つけられなかった。デプロイし忘れも見つけたい |
| `sensitivity: secret` (データセットと列): エージェントの VIEW から外す。エージェントの SQL は、読めるテーブルを名前で絞る (DuckDB の構文木で確かめる) | 件名に人の名前が入るデータを足したい。設計では「未実装」だった |
| caveat の `metrics:` | 賞与の注意を、支出にまで添えたくない |
| context にないテーブルは、エージェントに見せない | デプロイし忘れたイメージだと、カレンダーの件名が見えてしまう (試す前に気づいた) |

途中で見つかって直したバグ:

- パイプラインの最後の行がコメントだと、取り込みの SQL が壊れていた
- テーブルがまだないデータセットを context に足すと、lint と MCP が落ちていた

## わかったこと

- **検査は取り込みより前、送った場で返すのがよい。** 夜の cron で失敗しても気づくのは後になる。アップロードの返事で 422 と理由が返れば、その場で直せる
- **黙って NULL にする変換 (`TRY_CAST`) は、検査とセットにする。** 形式の変更は、エラーより「値が消える」形で来る。NULL の割合を過去と比べると見つかる
- **「同じ明細が 2 回入る」は、ファイル単位の冪等性では防げない。** 主キーで見る必要がある。context の `primary_key` が、ここで初めて効いた
- **context の誤りは、lint より分析で見つかる。** 「収入 = 給与」は、データと矛盾しない (カテゴリは同じ「収入」)。数字がおかしいと思って内訳を見たときに見つかる。分析した側が caveat を足して戻す流れが要る
- **secret は VIEW から外すだけでは足りない。** エージェントの SQL がカタログ (`lake.*`) や元ファイルを直接読めると漏れる。読めるテーブルを名前で絞るのが要る
- **見せるものは、context に書いたものだけにする。** context とデータは別々に変わる (context はデプロイで、データは取り込みで)。ずれたときに、説明のないデータが出てしまわないようにする

## 確かめていないこと

- エージェントは台本で、LLM は動かしていない。どのツールを呼ぶかは決めてあり、確かめたのは、その経路と返事
- Cloudflare Containers での実行。同じイメージを手元の Docker (`--network host`) で動かしただけ。Containers のインスタンスに 1.04 GB のイメージが載るか、起動にかかる時間 (手元では 1〜1.6 秒、dockerd を起動した直後は 12 秒) は確かめていない
- 古いイメージで `POST /ingest?reprocess=1` を呼んだとき。検査で止まるはずのものは止まるが、通るものは古いパイプラインで入れ直される
- S3 Tables と Basin Catalog の本物。State はエミュレータ
- 同時に 2 つ送ったときの競合。コンテナの中では 1 つずつ処理するようにした (ロック)。コンテナや CLI の取り込みが同時に走っても、後からコミットした方のファイルは失敗にして、次の取り込みで確かめ直す (PyIceberg の自動のやり直しを切った。二重には入らず、台帳も消えない)。これは 1 つのプロセスの中で、別の書き手を割り込ませて確かめただけで、本当に 2 つのプロセスを走らせてはいない
- 大きいデータ。検査は、いまのテーブルを丸ごと読んで比べている。自分用の規模なら足りる

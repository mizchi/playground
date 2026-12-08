# GitHub Actions のテストジョブの最適化（actrun を runner のシミュレータにする）

1 つのテストスイートを GitHub Actions のジョブにどう分けるか（runner の種類 × ジョブ数 × vitest のワーカー数 × ファイルの分け方）を、キュー待ちと課金まで含めて選ぶ試作。runner は [mizchi/actrun](https://github.com/mizchi/actrun)（ローカルの GitHub Actions ランナー）で代用する。

## 目的

- ジョブの中身（checkout、npm ci、テスト）は actrun で実際に走らせて測る
- GitHub 側でしか起きないこと（キュー待ち、runner の起動と段取り、同時実行数の上限、分単位の課金）は、分布として外から与えてモンテカルロで合成する
- runner は別々の機械なので、ジョブの時間はほかのジョブに依存しない。計画の所要時間は「独立に測ったジョブの時間」と「クラウドの待ち」の合成で求まる。これを使って、計画の p50・p90 の所要時間と費用を予測し、選ぶ

## 構成

```
fixture/          テスト用リポジトリの package.json と lockfile（vitest 5.1.2）
src/fixture.ts    テスト用リポジトリを work/repo に作る（CPU を決まった量だけ使うテストファイル 64 本）
src/workflow.ts   計画をワークフローの YAML にする（GitHub でも actrun でもそのまま動く）
src/emulator.ts   計画の各ジョブを actrun で走らせる（1 ジョブ 1 プロセス、runner のコア数に taskset で固定）
src/cloud.ts      キュー待ち、段取り、同時実行数の上限、分単位の課金を合成する（モンテカルロ）
src/predict.ts    履歴からジョブの時間を予測する
src/planner.ts    候補の計画を作って評価する、パレート前線
src/cli.ts        emulate / plan / validate
test/             単体テスト
results/runs/     actrun で走らせた実行の記録（計画、ジョブごとの step と test ファイルの時間）
```

## 動かし方

```bash
npm install
node src/fixture.ts                                  # work/repo にテスト用リポジトリを作る
node src/cli.ts emulate shard-linux-2c-x4 lpt-linux-2c-x4-w2   # 計画を actrun で走らせる
node src/cli.ts plan --queue-s 8 --queue-sigma 1     # 候補の予測と、p90 と費用のパレート前線（--queue-corr、--setup-s、--concurrency も）
node src/cli.ts validate                             # 保存した実行ごとに、予測と実測を比べる
npm test
```

計画の名前は `分け方-runner-xジョブ数[-wワーカー数]`。分け方は `shard`（vitest の `--shard`）、`name`（名前順に同じ件数ずつ。Playwright の `--shard` と同じ）、`lpt`（履歴の時間で、長いものから空いているジョブへ）。runner は `linux-1c`、`linux-2c`、`linux-4c`（コア数で単価が決まる）。ワーカー数を書かなければ vitest の既定（`vitest run` ではコア数 − 1、最低 1）。

## 結果（2026-12-08、4 コアの VM）

テスト用リポジトリ: テストファイル 64 本（8 つの領域、遅いファイルは同じ領域にまとまる）、1 コアで合計 120s の CPU 仕事、最長のファイルは 9.1s。

### 1. ジョブの中身を actrun で測る

計画 21 個を actrun で走らせた（`results/runs/`）。1 ジョブの時間（actrun の記録の step の和）:

| 計画 | ジョブの時間 |
|---|---|
| `shard-linux-1c-x1` | 128.0s |
| `shard-linux-2c-x1`（vitest の既定で 1 ワーカー） | 128.1s |
| `shard-linux-4c-x1`（既定で 3 ワーカー） | 42.9s |
| `shard-linux-4c-x1-w4` | 33.3s |
| `shard-linux-1c-x4`（vitest の `--shard`） | 27.0s、33.6s、47.8s、22.8s |
| `lpt-linux-1c-x4`（履歴の時間で分ける） | 33.5s、33.0s、33.2s、32.9s |
| `name-linux-1c-x3`（名前順に同じ件数ずつ） | 57.6s、36.9s、35.5s |
| `lpt-linux-4c-x4-w4` | 11.3s、11.7s、11.5s、9.8s |

- **vitest の既定のワーカー数が、小さい runner で効く**。`vitest run` はワーカーをコア数 − 1 にするので、2 コアの runner では 1 ワーカーになり、1 コアの runner と同じ時間で倍の費用がかかる。4 コアでも `--maxWorkers=4` で 22% 縮んだ
- **件数で分けると偏る**。`--shard`（パスのハッシュ順に件数で切る）で 4 つに分けると、いちばん長いジョブは 47.8s。履歴の時間で長いものから配ると 33.5s。名前順に件数で切ると、遅い領域がまとまって 57.6s（3 分割）
- actrun のローカルの段取り（checkout、setup-node、cache、npm ci）は 1〜2s しかかからない。checkout はローカルの clone、setup-node はホストの node を使い、npm ci もこの環境では速い。実際の GitHub の段取りは、クラウドの側（下）で分布として足す

**予測の誤差**（実行ごとに、その実行を除いた履歴から予測。`node src/cli.ts validate`）: 21 個の計画で、いちばん長いジョブの時間は平均 2.2%（最大 8%）。vitest の `--shard` の割り当ては、vitest と同じ計算（パスの sha1 の順に件数で切る）で 46 ジョブとも当たった。クラウドを合成した p90 は、下の 3 つの条件のどれでも ±3% に入った（キュー待ちは同じ乱数で引くので、差はジョブの時間の予測の誤差だけ）。

### 2. キュー待ちで、選ぶ計画が変わる

キュー待ちは対数正規（中央値と σ）、段取りは中央値 20s・σ 0.3、同時実行の上限は 20。課金はジョブごとに分単位で切り上げ、単価はコア数に比例（2 コア = 2/分）。**キュー待ちと段取りの分布は仮定**（実際の Actions の履歴はまだ取っていない。下の「限界」）。

| キュー待ち | 計画 | いちばん長いジョブ | p50 | p90 | 費用 |
|---|---|---:|---:|---:|---:|
| 5s、σ 0.5 | よくある書き方: `shard-linux-2c-x4` | 48s | 74s | 85s | 10.4 |
| 5s、σ 0.5 | 1 ジョブ: `shard-linux-4c-x1` | 43s | 69s | 79s | 6.9 |
| 5s、σ 0.5 | p90 最短: `name-linux-4c-x6-w4` | 13s | 45s | 53s | 24.0 |
| 5s、σ 0.5 | よくある書き方の費用以下で p90 最短: `name-linux-4c-x2-w4` | 18s | 47s | 57s | 8.0 |
| 8s、σ 1 | よくある書き方 | 48s | 83s | 113s | 10.4 |
| 8s、σ 1 | 1 ジョブ | 43s | 73s | 95s | 6.9 |
| 8s、σ 1 | p90 最短（費用以下でも同じ）: `name-linux-4c-x2-w4` | 18s | 55s | 79s | 8.0 |
| 30s、σ 1.5 | よくある書き方 | 48s | 186s | 594s | 10.4 |
| 30s、σ 1.5 | 1 ジョブ | 43s | 95s | 257s | 6.9 |
| 30s、σ 1.5 | p90 最短（費用以下でも同じ）: `shard-linux-4c-x1-w4` | 33s | 85s | 247s | 4.7 |

- **キュー待ちが荒れるほど、分けない方がよい**。計画の所要時間は、いちばん遅く拾われたジョブで決まる。ジョブを増やすと、待ちの裾を引く回数が増える。待ちが落ち着いていれば 4 コアを 6 つ（p90 53s）、中くらいなら 2 つ（79s）、荒れていれば 1 つ（247s）が最短。よくある書き方（2 コアを `--shard` で 4 つ）は、荒れると p90 が 594s になる
- 同じ条件でも、2 番目以降の差はモンテカルロの揺れと同じくらい小さいことが多い（`name` と `lpt` と `shard` が 1s 差で並ぶ）。差が出るのは、ジョブの数と runner の大きさとワーカー数
- キュー待ちがジョブどうしで相関しても（混んでいるときは全員が待つ。`--queue-corr`）、荒れた条件では 1 ジョブが最短のままだった。相関 0.9 で、2 ジョブの p90 は 400s から 293s に縮むが、1 ジョブの 251s には届かない

## 限界

- **キュー待ちと段取りの分布は仮定**。Jobs API の `created_at`（キューに入った時刻）と `started_at`、各 step の時刻から学ぶつもりだったが、このセッションでは mizchi/actrun の Actions の履歴を読む許可が下りなかった
- runner は 1 台の VM の上で、taskset でコア数だけを真似ている。GitHub の runner の性能のばらつき（隣の負荷、機械の世代）は表していない。ジョブの時間は決まった値として合成する
- 1 つのスイートの、独立なジョブだけ。`needs` で依存するジョブ（build → test）と artifact は扱っていない。actrun は 1 回の実行の中のジョブを順に走らせる（`concurrency` は無視、ドキュメントにある）ので、1 ジョブ 1 プロセス（`--job`）に分けた。依存のあるジョブは、この分け方ではそのまま走らない
- 動的なキュー（空いた runner が次のファイルを取る）は未実装。GitHub Actions にはジョブどうしで共有できる書き込み先がないので、外部の調停役が要る
- 単価はコア数 × 分の相対値。実際の料金表は入れていない

### actrun で当たったこと（0.32.0、npm の最新）

- `actions/setup-node` の代わりに置く `node` のラッパーが、PATH の上で自分自身を `exec 'node'` して止まらなくなった（CPU 100% のまま）。`ACTRUN_NODE_BIN` に node の絶対パスを渡すと避けられる（`src/emulator.ts`）
- `actions/cache` の `key` に `${{ hashFiles('package-lock.json') }}`、`path` に `${{ runner.temp }}` を書くと、入力が空になって `cache requires with.key` で落ちた。キーは固定の文字列、パスは相対パスにした
- リポジトリは 0.32.1 だが、npm には 0.32.0 までしかない。0.32.1 で直っているかは確かめていない

## 次の一歩

- 実際の Actions の履歴（キュー待ち、段取りの step）から、runner のラベルごと・時間帯ごとの分布を学ぶ
- 動的なキュー: 並べた actrun に始まりの遅れを入れて走らせ、ローカルの調停役からファイルを取らせる
- `needs` のあるワークフロー（build → 複数の test → e2e）。クリティカルパス上のキュー待ちの回数も選ぶ対象になる
- runner の中で複数のスイートを並べる（`2026-12-07-polyglot-test-scheduler` のモデルを runner の中の見積もりに使う。コピーして）

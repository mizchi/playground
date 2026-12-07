# polyglot-test-scheduler

言語に依存しないテストオーケストレーターの試作。
既存のテストランナー（vitest / Playwright Test / npm `e2e` / pytest / go test）をアダプタで束ねて、次の2つを試した。

1. 全体の実行時間をスケジューリング問題（OR）として定式化し、ボトルネックを見つけて最適化する
2. 起動の重いドライバ（ブラウザなど）をオーケストレーターが持ち、複数のランナーで共有する

参考にした前例: Bazel の Test Encyclopedia（終了コード、env、JUnit XML による言語非依存の契約）、Buck2 の外部テストランナー（TPX）、CTest の `COST`（履歴で長い順に流す LPT）、Nx の Atomizer、Knapsack Pro、Shopify の ci-queue、vitest-pool-fastforks と VMVM（隔離コストの削減）。
Playwright 1.6x と npm `e2e` について確かめた機能は [notes/playwright-and-e2e.md](notes/playwright-and-e2e.md) にまとめた。
症状ごとの打ち手と、既存ツールの対応する機能、実践例のシミュレーションは [notes/patterns.md](notes/patterns.md) にまとめた。

## 構成

```
src/
  model.ts      データモデル（Suite, Unit, Batch, Service, Resource, Plan）
  planner.ts    スケジューラ: LPT, シミュレータ（投入上限 + processor sharing）, 下界, 探索
  history.ts    実行時間の履歴（EWMA）と、オーバーヘッドの最小二乗フィット
  adapters.ts   ランナー固有のコードはここだけ（discover / invocation / parse）
  services.ts   ドライバ管理: browser（Playwright ws + CDP）, static, command
  executor.ts   計画をオンラインで実行する（コア予算、資源、サービスの寿命）
  report.ts     ASCII ガントチャート, Chrome trace（Perfetto で開ける）
  cli.ts        discover / plan / run / analyze / bench
fixtures/       各ランナーのサンプル（gen.mjs で生成。CPU を使う仕事量が決まっている）
probes/         ブラウザ共有などを確かめた使い捨てのスクリプト
examples/       実践例のシミュレーション（1 台、複数台、makespan 以外の目的）。ランナーは動かさない
notes/          Playwright / e2e の機能メモと、パターン集
test/           プランナーの単体テスト（node:test）
pts.config.json サンプルの構成（4コア、5 suite、2 service）
```

## モデル

- **機械**: C 個の同一コア
- **unit**: スケジュールの最小単位。テストファイル、Go ならパッケージ
- **suite**: 1つのランナーと1つのプロジェクト。**moldable job** として扱う。オーケストレーターは suite ごとに
  - m: 何回の起動（batch）に分けるか
  - k: 1回の起動に何ワーカー渡すか（`--maxWorkers` / `--workers` / `-p`。pytest は xdist がないので k=1 固定）
  を決める
- **batch の所要時間**: `T = a + LPT_k({d_u + b})`
  - `d_u`: ランナーが報告した unit の時間
  - `a`: 起動1回あたりの固定コスト（プロセス起動、設定の読み込み、変換、ワーカーの spawn）
  - `b`: unit 1つあたりの隔離コスト（vitest forks のファイルごとの fork と import、Go のパッケージごとのテストバイナリのリンク）
  - `a` と `b` は、残差 `R = 実測の wall − LPT_k(d)` を `R ≈ a + b·(n/k)` で最小二乗フィットして求める。**`b` は vitest-pool-fastforks が削る部分、`a` の一部はドライバ共有が削る部分**
- **service**: ブラウザや dev server。t=0 に並行して起動し、それを宣言した suite は起動完了まで始められない（release time）。最後の利用者が終わったら止める
- **resource**: 容量つきの共有資源（モデル API のレート制限、端末ファームなど）。`per-worker` なら k 単位、`per-batch` なら1単位を消費する
- **シミュレータ**: 優先度順にキューを見て、サービスが起動済みで、資源が足り、投入上限に収まる batch を始める（greedy backfilling）。投入中のワーカーの合計がコア数を超えたら、全員が C/需要 の速度で進む（processor sharing、つまり OS のタイムスライス）
  - 投入上限 = C: 古典的なリストスケジューリング（rigid、過剰投入しない）
  - 投入上限 = ∞: 全部同時に起動して OS に任せる（`a & b & c & wait`）
- **目的**: makespan を最小化し、同点ならコア時間を小さくする
- **下界**: `LB = max(面積下界, 最長 suite の下界, 資源の下界)`
  - 面積下界: `Σ(a + Σd) / C`
  - 最長 suite の下界: `release + a + max(最長 unit, Σd / 使えるスロット数)`。スロット数は資源の容量でも頭打ちになる
  - 資源の下界: 資源ごとに `利用者が資源を握る時間の合計 / 容量`（`per-worker` なら `a + Σd`、`per-batch` なら `a + Σd / k の上限`）
  - 見積もりとの差（gap）を出す。差が小さければ、これ以上の改善は分割か固定コストの削減でしか得られない
- **探索**: suite ごとの (m, k) を座標降下で選ぶ。評価は、優先度規則（LPT / 面積 / release）× 投入上限（1, 1.5, 2, ∞ × C）の全組み合わせのシミュレーションの最良値
- **履歴**: CTest の `COST` と同じ考え方で、unit ごとの EWMA（新しい観測の重み 0.5）。見たことのない unit には同じ suite の中央値を使う
  - **混雑の補正**: 過剰投入した実行で測った時間は、他の batch とコアを分け合った分だけ長い。そのまま学習すると見積もりが毎回膨らむ（実際に、下界が 13.7s から 18.3s に膨らんだ）。各 batch の生存期間中の平均進行率 `mean(min(1, C / 需要(t)))` を掛けて、単独で走った場合の時間に直してから学習する

## ドライバ管理

`services.ts` の `browser` サービスは、`chromium.launchServer()` を `--remote-debugging-port` 付きで起動し、1つの Chromium を2つのプロトコルで公開する。

| 渡す env | 誰が読むか | 効果 |
|---|---|---|
| `PW_TEST_CONNECT_WS_ENDPOINT` | `@playwright/test`（組み込み） | ワーカースコープの `browser` fixture が launch せずに connect する。**ユーザーの設定は変えなくてよい** |
| `PTS_CDP_ENDPOINT` | npm `e2e` の設定（`web({ connect: { cdpEndpoint } })` の1行） | e2e のワーカーが CDP で接続し、試行ごとに独立コンテキストを作る |
| `PTS_BASE_URL` | 両方の設定 | `static` サービス（サンプルアプリ）の URL |

`command` サービスは任意のコマンドを起動し、stdout/stderr の正規表現の名前付きグループを env に流す（Playwright 1.57 の `webServer.wait` と同じ考え方）。エミュレータや dev server 用。

ドライバについて分かったこと:

- **版の結合**: Playwright の `connect` はクライアントとサーバの major.minor が一致しないと拒否する。複数の Playwright 版が混在するなら、版ごとにブラウザサービスを分けるか、CDP 経由にする
- **共有しないと動かない場合がある**: この環境に入っている Chromium は 1243 で、`playwright-core` 1.65 が期待するのは 1255。Playwright Test は `launchOptions.executablePath` で逃げられるが、e2e の web エンジンはローカル起動に `executablePath` を渡す手段がない。オーケストレーターがブラウザを持つことで e2e が動いた
- **サービスをオーケストレーターのプロセス内で動かすなら、イベントループを止めてはいけない**: 最初の試作は子プロセスを `spawnSync` で起動していて、同じプロセスの static サーバと Playwright サーバが応答できず、e2e が `app.open` で 120 秒止まった
- **分割すると、ランナー内部の排他が効かなくなる**: Playwright の `lock` / `-exclusive-`（1.63-1.65）と e2e の serial グループは、1回の起動の中でしか効かない。lock を使う suite は分割しないか、lock をオーケストレーターの resource に持ち上げる必要がある

まだやっていないこと: 実行をまたいでドライバを常駐させるか止めるか（使う間隔と起動コストを比べる ski-rental 問題）、エミュレータのプール、ヘルスチェックと、共有ブラウザが落ちたときに影響が全ワーカーに及ぶ問題。

## 動かし方

```bash
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
```

Chromium は `$PTS_CHROMIUM`、なければ `/opt/pw-browsers/chromium-*/chrome-linux64/chrome` を使う。
pytest、Go、Python 3 が必要。

```bash
node src/cli.ts discover                        # unit を列挙して .pts/units.json に保存
node src/cli.ts plan --strategy optimized       # 計画と下界、ガントチャート（実行しない）
node src/cli.ts run --strategy optimized        # 実行して履歴を更新。.pts/runs/<id>/trace.json を出す
node src/cli.ts analyze                         # suite ごとの a, b とオーバーヘッドの割合
node src/cli.ts bench --reps 3                  # README の実験
npm test                                        # プランナーの単体テスト
node examples/single-machine.ts                 # 実践例（notes/patterns.md の表）
node examples/multi-machine.ts
node examples/objectives.ts
```

`--strategy` は `sequential`（`a && b && c`）、`parallel`（全部同時）、`optimized`。
`--admit 1` で投入上限をコア数に固定する（過剰投入しない）。
fixtures を作り直すときは `node fixtures/gen.mjs` を実行する。各言語のループの速さを測り、1ms あたりの反復回数を焼き込む。

## 結果

4 コア（このクラウド環境の VM）。ワークロードは 5 suite、80 unit、CPU 仕事量の合計は約 45 秒（`fixtures/workload.json`）。
各 unit は決まった量の CPU 仕事をするので、コアを取り合うと遅くなる。
生データは `results/bench-2026-12-07.json`、学習後の履歴は `results/history-2026-12-07.json` にある。
表は `node probes/summarize-bench.ts results/bench-2026-12-07.json` で作れる。

### 1. 戦略の比較（各 3 回の中央値）

| 戦略 | 実測 | 3 回の値 | 見積もり | 下界 | 選ばれた形（batch 数 × ワーカー数） |
|---|---:|---|---:|---:|---|
| sequential（`a && b && c`、各ランナーの既定ワーカー数） | **26.7s** | 27.7 / 26.7 / 26.6 | 30.6s | 13.1s | |
| parallel（全部同時に起動して OS に任せる） | **14.2s** | 13.8 / 14.5 / 14.2 | 17.2s | 13.1s | |
| optimized（rigid、投入上限 = C） | **16.0s** | 16.0 / 16.0 / 15.9 | 14.3s | 13.1s | vitest 1×1, playwright 3×1, e2e 3×1, pytest 2×1, go 1×1 |
| optimized（投入上限も探索） | **14.8s** | 14.8 / 14.6 / 14.9 | 13.8s | 13.1s | vitest 1×1, playwright 2×1, e2e 1×1, pytest 3×1, go 3×1、投入上限 1.5C |

```
optimized（投入上限も探索）, actual 14.9s
[svc] browser    |·────────────────────────────────────────────────────────────   | 14.0s
[svc] web        |─────────────────────────────────────────────────────────────   | 14.2s
go#3 k=1         |██████████████████                                              | 4.3s
pytest#2 k=1     |██████████████████████                                          | 5.1s
pytest#3 k=1     |██████████████████                                              | 4.1s
pytest#1 k=1     |████████████████                                                | 3.7s
go#1 k=1         |████████████████████                                            | 4.6s
vitest k=1       |████████████████████████████████████████████████████████████████| 14.9s
playwright#1 k=1 |                █████████████████████████████████████████████   | 10.4s
e2e k=1          |                  █████████████████████████████████████████     | 9.5s
playwright#2 k=1 |                  ███████████████████████████████████████       | 9.0s
go#2 k=1         |                    ███████████████                             | 3.5s
                  0                                                          14.9s
```

読み取れること:

- **下界は面積で決まっている**（13.1s = 総作業量 ÷ 4 コア）。最長 suite の下界は 5.2s しかない。この機械でこれ以上速くするには、総作業量を減らすしかない（unit ごとの隔離コスト、テスト選択、キャッシュ）。スケジューリングの改善では下界を越えられない
- **ほとんどの改善は、同時に走らせるだけで得られる**。sequential → parallel で 1.87 倍。OS の processor sharing は work-conserving（空いたコアを必ず使う）なので、面積が下界を決めている間は最適に近い（下界の +8%）
- **コアを rigid に予約すると負ける**（16.0s、下界の +22%）。batch は予約した k コアを、起動中やファイル間の待ちでは使い切らないからだと考えている
- **投入上限を 1.5C まで許すと、ほぼ parallel に並ぶ**（14.8s、下界の +13%）。見積もりは 13.8s（下界の +5.7%）だったので、残りの差はモデルの誤差（約 1s）。誤差の原因として一番疑っているのは、Playwright と e2e のワーカーがブラウザのレンダラープロセスを伴い、1 ワーカー = 1 コアより多く使うこと（未検証）
- pytest（xdist なし、k=1 固定）を 3 つの起動に分けるのは期待どおりに効いた（単独で 7.8s → 各 4〜5s）

### 2. 学習（履歴が空の状態から）

| 実行 | 実測 | 見積もり | 下界 |
|---|---:|---:|---:|
| optimized #1（先行値だけ） | 21.2s | 14.5s | 13.4s |
| optimized #2 | 14.3s | 13.4s | 12.9s |
| optimized #3 | 15.1s | 14.0s | 13.1s |

1 回目は先行値（全ファイル 500ms）で計画した。実際には 14s かかる Playwright を k=1 にしてしまい、それがクリティカルパスになった。
2 回目からは履歴で直る。**初回の見積もりの誤差（コールドスタート）が一番大きな損失**で、知らない suite には余裕を持たせる（悲観的に見積もる、k を多めにする）べきだった。

混雑の補正を入れる前の版では、過剰投入した実行の測定値をそのまま学習して、下界が 13.7s から 18.3s に膨らんだ（モデルの節を参照）。

### 3. ボトルネックの分解（`node src/cli.ts analyze`、学習後）

```
suite        units  work    per-invocation  per-unit  overhead share  (of core-time at k=1, one batch)
vitest          40    8.6s           2.03s       8ms             21%
playwright      12   15.0s           1.13s       0ms              7%
e2e              6    7.6s           0.95s       0ms             11%
pytest          16    8.1s           0.30s       2ms              4%
go               6    7.2s           0.18s     114ms             11%
service startup: web 123ms, browser 339ms
```

- Go はパッケージごとのテストバイナリのビルドとリンクが見えている（unit あたり 114ms）
- vitest は固定費の比率が一番高い（21%）。ただし、起動1回あたり（a）とファイル1つあたり（b）の分け方は観測した n/k の幅が狭いと安定しない。別の実行では a=0.22s、b=105ms と出た。a と b を分離するには、batch の大きさを意図的に変えた観測が要る
- Playwright の work（15.0s）は fixtures の名目値（10.8s）より大きい。テストの時間に、ページやコンテキストの作成と、レンダラーとの CPU の取り合いが含まれるからだと考えている

### 4. ドライバ共有（Playwright だけ、CPU 仕事を 0 にしてオーバーヘッドだけを見る、各 3 回の中央値）

| 構成 | wall | batch 部分 | ブラウザサービスの起動 |
|---|---:|---:|---:|
| 共有ブラウザ、1 起動 × 4 ワーカー | 2.32s | 2.16s | 0.10s |
| 共有ブラウザ、4 起動 × 1 ワーカー | 2.42s | 2.27s | 0.10s |
| ワーカーごとに起動、1 × 4 | 2.28s | 2.28s | - |
| ワーカーごとに起動、4 × 1 | 2.38s | 2.38s | - |

**この環境では差が出なかった**。Chromium の起動は 0.1〜0.15s、接続は 0.05s 程度（`probes/probe-dual.mjs`）で、Playwright の起動1回あたり約 2.2s のうち、ブラウザの分は 0.1s 程度で、残り（Node の起動、設定と変換、ワーカーの spawn）が大半を占める。
ドライバ共有で得をするのは「起動 − 接続」がこの固定費より大きいとき。つまり、エミュレータやシミュレータ（数十秒）、ホスト型ブラウザの lease、コールドなディスクの CI、ランナーが自分では起動できない場合（今回の e2e）。

## 結論と次の一歩

- **1 台の機械で CPU が律速なら、OS に任せるのが強いベースラインになる**。スケジューラの価値は、(1) 分割できないランナーを分ける、(2) クリティカルパス上の rigid なジョブを過剰投入から守る（`test/planner.test.ts` の例）、(3) 下界とのギャップで「スケジューリングの問題なのか、総作業量の問題なのか」を判定する、の 3 点だった
- この OR の枠組みが本当に効くと考える場面は、今回測っていない次のもの:
  - **複数台への分割（CI shard）**: 機械をまたぐと OS の共有が効かない。機械ごとの段取り（checkout、install、キャッシュの復元）が大きい `a` になる。Playwright の `--shard` は件数ベースなので、LPT と履歴で配る余地が大きい
  - **容量制約**: メモリ、端末の台数、モデル API のレート制限。OS はこれらを守ってくれない（OOM や 429 になる）。モデルは `resources` で表せるようにしてある
  - **makespan 以外の目的**: 最初の失敗を早く知る（p/t 順）、エージェント型 E2E の $ コスト
- 次にやるなら: 複数台シミュレーション（機械ごとの段取りを含める）、ワーカーの CPU 重み（ブラウザ付きは 1 より大きい）の学習、未知の suite に対する悲観的な見積もり、e2e のリプレイキャッシュに当たるかどうかを unit の属性にすること

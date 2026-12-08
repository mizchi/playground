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
results/runs/     エミュレートした実行の記録
```

## 動かし方

```bash
npm install
node src/fixture.ts                                  # work/repo にテスト用リポジトリを作る
node src/cli.ts emulate shard-linux-2c-x4 lpt-linux-2c-x4-w2   # 計画を actrun で走らせる
node src/cli.ts plan --queue-s 8 --queue-sigma 1     # 候補の予測と、p90 と費用のパレート前線
node src/cli.ts validate                             # 保存した実行ごとに、予測と実測を比べる
npm test
```

計画の名前は `分け方-runner-xジョブ数[-wワーカー数]`。分け方は `shard`（vitest の `--shard`）、`name`（名前順に同じ件数ずつ。Playwright の `--shard` と同じ）、`lpt`（履歴の時間で、長いものから空いているジョブへ）。runner は `linux-1c`、`linux-2c`、`linux-4c`（コア数で単価が決まる）。ワーカー数を書かなければ vitest の既定（`vitest run` ではコア数 − 1、最低 1）。

## 結果

（ベンチの後に書く）

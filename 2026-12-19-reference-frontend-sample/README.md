# Tiny Rattle: 小さな Rattle のサンプルプロジェクト

[Rattle](https://github.com/anthropics/rattle) が compiler を作り、検査しているやり方を、小さな言語 Tiny で真似たサンプルプロジェクトです。TypeScript で約 2,500 行あり、依存は開発時の `typescript` と `@types/node` だけです。

これは Rattle の一部でも、Anthropic の公式なものでもありません。Rattle のコードは 1 行も使っておらず、Rattle のリポジトリの文書から読み取ったやり方を、一から書き直したものです。

## 小さな Rattle として

Rattle の中心は契約と証明ですが、Tiny Rattle にはどちらもありません。真似たのは、その周りにある作り方です。

- 言語の意味を小さな spec に置き、2 つのフロントエンドがそれを共有する。
- 読むための参照実装を持ち、その不完全さを一覧にする。
- 探索は信頼せず、検査器だけを信頼する。
- テストが空振りしないようにする。

| Rattle | Tiny Rattle |
|---|---|
| `AGENTS.md` と `skills/rattle/SKILL.md`: エージェントは書く前に skill を読む | [AGENTS.md](AGENTS.md) と [skills/tiny/SKILL.md](skills/tiny/SKILL.md) |
| `rattle/logic/semantics/`: MIR の意味論 | `spec/semantics.ts` (インタプリタ) と `spec/wellformed.ts` |
| `rattle/compiler/`: Rattle で書いた本物のフロントエンド | `compiler/compile.ts` |
| `rattle/reference/`: AnTT で書いた、読むための 2 つ目のフロントエンド | `reference/` |
| `rattle/compiler/limits/`: compiler と参照実装が共有する上限 | `spec/limits.ts` |
| 最適化パス: 探索 (`alloc`) と、証明済みの検査 (`check_alloc`) | `compiler/optimize.ts`、`compiler/allocate.ts`、`spec/check_slots.ts` |
| `rattle/compiler/known/`: 一度検査したら失敗しないハンドル | `WellFormed` 型 |
| `antt/docs/elaborator/codes/`: 宣言から生成するエラーコードの文書 | `spec/findings.ts`、`tools/codes.ts`、[ERRORS.md](ERRORS.md) |
| `antt/tools/limit-ladder/` と `antt/tools/statement-faults/` | `tests/ladder.ts` と `tools/faults/` |
| `rattle/tests/programs/variants.sh` と最適化の fuzz | `tests/variants.ts` と `tests/differential.ts` |

言語 Tiny は `int` と `bool`、`let`・代入・`if`・`while`・`return`・`print`・関数呼び出しだけを持ちます。規則は [RULES.md](RULES.md) に、エラーコードは [ERRORS.md](ERRORS.md) にあります。

## 目的

Rattle の作り方を、全体を読み通せる大きさで動かして確かめることです。中心にあるのは Rattle の `reference/` です。compiler とは別に、読むために書いた 2 つ目のフロントエンドで、不完全さを「検査しないこと」「既知の誤り」「判定しないプログラム」の一覧で示しています。そのうえで、Rattle の他の場所から次のやり方も取り入れました (「Rattle から取り入れたもの」)。

- エラーをコード付きのデータとして持ち、エラーコードの文書を宣言から生成する
- 「あなたの誤り」と「上限に達した」を終了コードで分ける
- limit ladder: 上限を小さくしても「誤り」とは言わないことを確かめる
- 壊した変種に無害な双子を添える
- 故障を埋め込み、どの検査が見つけるかを表にする
- 最適化では、探索は信頼せず、検査器だけを信頼する
- 燃料でパスの数を絞り、原因のパスを特定する
- 一度検査した MIR を型で区別する

## 構成

```
spec/            両方のフロントエンドが共有し、信頼する部分
  syntax.ts        文法 (構文解析器)
  mir.ts           MIR の形
  semantics.ts     MIR の意味 (インタプリタ。検査済みの MIR しか受け取らない)
  wellformed.ts    MIR の検査。通ったものだけが WellFormed 型になる
  findings.ts      エラーの宣言 (コード・フィールド・文言・直し方)
  limits.ts        上限 (式の深さ、構文解析の入れ子)
  check_slots.ts   ローカル変数のスロット割り当ての検査器
compiler/        速くて厳しいフロントエンドと最適化
  compile.ts       1 パスで名前解決・型・定数畳み込み・到達性
  optimize.ts      パス fold → prune → coalesce。燃料でいくつ走らせるかを絞れる
  allocate.ts      スロット割り当ての探索 (信頼しない)
reference/       読むためのフロントエンド (Names → Typing → Elaboration → 自己検査)
  README.md        読み方の表、検査しないこと、既知の誤り、判定しないプログラム
tests/
  run.ts           ケースの //= 行と結果を照合する。空振りも失敗にする
  programs/        両方の MIR と最適化後の MIR を実行して、出力と終了値を照合する
  verdicts/        参照実装の判定 (//=) と compiler の判定 (//~) を照合する
  variants.ts      壊した変種と無害な双子
  ladder.ts        上限の梯子
  differential.ts  乱数で作ったプログラムで 3 つの MIR を比べ、原因のパスを特定する
tools/
  codes.ts         ERRORS.md を書く (--write) か、古くないか確かめる (--check)
  faults/          故障を 1 つずつ写しに埋め込み、誰が見つけるかを expected.tsv と比べる
bin/tiny.ts      check / mir / run の CLI
RULES.md         言語の規則 (文章)
ERRORS.md        エラーコードの一覧 (生成物)
AGENTS.md        エージェントへの入口
skills/tiny/     Tiny とそのテストの書き方、してはいけないこと
```

## 動かし方

Node.js 22.18 以上が要ります (TypeScript を変換なしで実行するため)。

```bash
npm ci
```

```bash
npm run check
```

`check` は次を順に実行します。CI ではこの後に `npm run faults` も走らせます。

1. 型検査 (`tsc`)
2. ERRORS.md が宣言と食い違っていないかの確認
3. ケース
4. 変種
5. 上限の梯子
6. 乱数による差分テスト (1,000 本)

故障の埋め込み (`npm run faults`) は、リポジトリの写しを故障ごとに作るので別のコマンドにしています。

1 ファイルだけ試すには CLI を使います。

```bash
node bin/tiny.ts check tests/verdicts/names/unknown_variable.tiny
```

```bash
node bin/tiny.ts mir --front reference tests/programs/control/short_circuit.tiny
```

```bash
node bin/tiny.ts run --opt tests/programs/control/loops.tiny
```

`check` と `mir` の終了コード (`run` ではプログラムが動き出す前まで) は次のとおりです。

| 終了コード | 意味 | 直すのは |
|---|---|---|
| 0 | 受理 | — |
| 1 | 拒否。エラーはコード付きで、直し方を先に出す | プログラム |
| 2 | コマンドの誤り | 呼び出し方 |
| 3 | 判定なし: 上限に達した (上げるためのフラグ名を出す)、参照実装が判定しない、フロントエンドのバグ | 上限か、ツール |

`check --json` は判定を JSON で出します。テキストの表示は JSON の描画にすぎず、JSON にない情報を持ちません。

### テストケースの書き方

`tests/programs/` のケースでは、MIR を実行した結果を `//=` 行に書きます。対象は compiler の MIR、最適化後の MIR、参照実装の MIR の 3 つです。出力は空白で区切り、最後に `returns N` か `undefined: 理由` を置きます。参照実装の既知の誤りを示すケースには `//! fault: ...` を書きます。その文は `reference/README.md` の「既知の誤り」にそのまま載っていなければならず、誤りが直って結果が一致するとテストが失敗します。

`tests/verdicts/` のケースは、参照実装の判定を `//=` 行に、compiler の判定を任意で `//~` 行に書きます。判定は `valid`、`invalid: コード`、`undecided: 理由`、`no_fuel: 上限` (compiler では `limit: 上限`) のどれかです。`undecided` の理由は `reference/README.md` の「判定しないプログラム」に載っていなければなりません。

`tests/run.ts` は、全ケースについて次を確かめます。

- compiler が受理するプログラムを、参照実装は `invalid` と言わない。
- どちらのフロントエンドも `internal_error` を出さない。
- 空振りがない: ケースのないフォルダがない、読まれない `//x` 行がない、どのケースも期待しないエラーコードがない。

## 結果

| 検査 | 結果 |
|---|---|
| ケース | 37 件で失敗 0。ERRORS.md の 23 個のコードは、どれも少なくとも 1 件のケースが期待している |
| 変種 | 7 組 (壊した変種と無害な双子) で失敗 0 |
| 上限の梯子 | 432 回の実行で、上限に達したのは compiler 27 回、参照実装 28 回。受理されるプログラムを「誤り」と言った実行は 0 |
| 差分テスト | 1,000 本のうち 494 本を比べ、違いは 0。残りは compiler が拒否した 236 本と、実行が未定義になった 270 本。最適化の検査器が割り当てを拒否した回数も 0 |
| 故障の埋め込み | 8 個すべてを埋め込めた。テストが見つけたもの 6、検査器が拒否して害のなかったもの 1、誰も見つけないもの 1 (下の表) |

故障の埋め込み ([tools/faults/expected.tsv](tools/faults/expected.tsv)) の結果です。

| 故障 | 見つけた検査 |
|---|---|
| 参照実装が `&&` を `\|\|` として訳す | cases, variants, differential |
| `let` の名前が自分の値の中で見える | cases, variants |
| compiler が `a > b` を `a < b` として訳す | cases, differential |
| 上限に達した関数を落とし、その呼び出しを「未定義の関数」と言う | ladder だけ |
| fold が、書き直されたローカル変数の定数を覚えたままにする | cases, differential |
| スロット探索がループを無視する | 検査器が拒否 (遅くなるだけ) |
| スロット検査器が何でも受理する | 誰も (探索が正しい間は表に出ない) |
| 上の 2 つを同時に | cases, differential |

分かったことは 4 つです。

- **埋め込みがテストの穴を見つけた。** 最初の版では `fold-keeps-stale-constant` を誰も見つけませんでした。同じブロックの中で書き直されたローカル変数を読むケースも、そういうプログラムを作る生成器もなかったからです。`tests/programs/basics/reassign.tiny` を足し、生成器にも同じ形を足して、ケースと差分テストの両方が見つけるようにしました。差分テストでこの故障を埋めると、1,000 本中 134 本が違い、すべてで原因のパスを `fold` と特定しました。
- **上限から「誤り」になる道は、limit ladder だけが見つけた。** ケースも差分テストも既定の上限で走るからです。
- **信頼する検査器の故障は、それだけでは何のテストにも出ない。** 探索が正しい間は無害で、探索も誤ったときに初めて誤ったコードになります。検査器は読んで正しさを確かめるしかない部分だ、ということが数字に出ています。
- **最初の版で、両方のフロントエンドに共通するバグを短絡評価のケースが見つけた。** `print a && b` の `print` が分岐前のブロックに積まれていました。乱数の比較でも違いとして出ましたが、それは参照実装の壊れ方が compiler と違ったからにすぎません。同じように壊れていれば差分テストには出ないので、手で書いた期待値も要ります。

## 何を信頼しているか

Rattle の各ツールの README は「間違っていたら何が起きるか」を書いています。Tiny の部品について同じことを書くと、次のようになります。

| 部品 | 間違っていたら | 何が守るか |
|---|---|---|
| `spec/` (文法・MIR・意味・整形式検査・`check_slots`) | 言語の意味そのものが変わる。誰も気づかないかもしれない | 読むこと。小さく保つ |
| `compiler/compile.ts` | 誤ったコード、または正しいプログラムの拒否 | ケース、変種、差分テスト、limit ladder |
| `compiler/allocate.ts` | 遅くなるだけ (`check_slots` が拒否すると割り当てを使わない) | `check_slots` |
| `compiler/optimize.ts` の fold と prune | 誤ったコード | ケース (最適化後の MIR も照合する)、差分テストと燃料による特定 |
| `reference/` | 既知の誤りの一覧が嘘になる。compiler が受理するものを `invalid` と言えば bootstrap が止まる | ケース、`run.ts` の約束、自己検査 (`wellformed`) |
| `tools/codes.ts` | ERRORS.md が古くなる | `npm run errors` |
| `tools/faults/` | 検出率の数字が嘘になる | 故障なしの対照が全部通ること、埋め込めない故障は COULD NOT RUN にすること |

## Rattle から取り入れたもの

### 参照フロントエンド (`rattle/reference/`)

| Rattle | Tiny | 出典 |
|---|---|---|
| AnTT で書いた 2 つ目のフロントエンド。読むためのもので、言語の定義ではない | `reference/` を TypeScript で書き、規則 1 つをコードの 1 か所に置く | `rattle/reference/README.md` |
| 4 つの形: syntax → typed tree → typed body → MIR。最初と最後は compiler の spec に頼る | syntax → 名前を解いた木 → 型付きの木 → MIR。構文と MIR は `spec/` を共有する | 同上 |
| 質問 → ファイル → 定義の表 | `reference/README.md` の「読み方」の表 | 同上 |
| `Failure` = `invalid` / `undecided` / `no_fuel` / `internal_error` | `reference/Failures.ts`。`invalid` はコード付きのエラーを持つ | `rattle/reference/src/Prelude/Failures.antt` |
| 3 つの一覧 (What it doesn't check / Known faults / Programs with no verdict) | `reference/README.md`。テストが一覧との一致を確かめる | `rattle/reference/README.md` |
| `RULES.md` | `RULES.md` | `rattle/reference/RULES.md` |
| ケースの `//=` 行 | 同じ書式。compiler の判定に `//~` を足した | `rattle/reference/tests/README.md` |
| stage0 は飛ばした項目でテストが通ることを失敗として数える | ケースのないフォルダ、読まれない指示行、どのケースも期待しないコードを失敗にする | `rattle/reference/tests/run.sh` |

### コンパイラと検査の作り方

| Rattle | Tiny | 出典 |
|---|---|---|
| エラーは型付きのデータ。コードは一意で改名しない。直し方は単独で意味が通る命令文にし、先に出す | `spec/findings.ts`。`render` は advice を先に出す | `antt/docs/elaborator/messages-as-data.md` |
| コードの文書は宣言から生成し、手で編集するとゲートが落ちる | `tools/codes.ts` と `npm run errors` | `antt/docs/elaborator/codes/README.md` |
| 終了コード 0 / 1 / 2 / 3。上限に達したときは、上げるフラグの名前を出す | `bin/tiny.ts` | `antt/tools/limit-ladder/README.md` |
| compiler と参照実装が上限の定数を共有する | `spec/limits.ts` | `rattle/compiler/limits/specs/TheConstants.antt` |
| limit-ladder: 受理されるテキストは、どの小さい上限でも 0 か 3 で、1 にならない。「上限に止められた宣言のせいで、別の宣言が作者を責める言葉で拒否される」という既知の故障を見つけた | `tests/ladder.ts`。同じ道を `compiler-limit-hides-function` として埋め込み、梯子だけが見つけた | `antt/tools/limit-ladder/README.md` |
| 壊した変種は指定した理由で落ち、隣の無害な書き換えは通る。書き換えの元が見つからなければ止まる | `tests/variants.ts` | `rattle/tests/programs/variants.sh` |
| statement-faults: 写しに故障を全部埋め、1 つずつ有効にして、誰が見たかを `expected.tsv` と比べる。最後の行は GREEN / RED / COULD NOT RUN | `tools/faults/`。故障ごとに写しを作る。故障なしの対照が通ることを先に確かめる | `antt/tools/statement-faults/README.md` |
| 「Searches aren't trusted」: 探索の結果を証明済みの検査が受理するか拒否する (`alloc` と `check_alloc`) | `compiler/allocate.ts` が探し、`spec/check_slots.ts` が決める | `rattle/compiler/backend/codegen/optimizing/passes/README.md` |
| 各パスの燃料を 0 から増やし、結果が変わる最初の予算で原因のパスを特定する | `optimize(mir, fuel)` と `tests/differential.ts` | `rattle/compiler/backend/passes/optimize/tests/fuzz/src/main.rt` |
| `known`: 一度検査したら、読み手が失敗しないハンドルを返す | `WellFormed` 型。`run` と `optimize` はこれしか受け取らない | `rattle/compiler/known/README.md` |
| ツールごとに「間違っていたら何が起きるか」を書く | 上の「何を信頼しているか」 | `rattle/tools/*/README.md` |

Rattle にあって Tiny にないものもあります。stage0 (参照実装で compiler 自体をビルドすること)、意味論と証明系の結び付け、mounts による spec の共有、パスや検査器の証明です。Tiny の `check_slots` は証明されておらず、読んで信じるしかありません。

## 由来と切り出し

このプロジェクトは、mizchi/playground の `2026-12-19-reference-frontend-sample/` で作りました。Rattle の調査メモ (同じ playground の `2026-12-18-rattle-survey/`) と並行して育てたもので、履歴ごと別のリポジトリに切り出せるように、外の何も参照していません。切り出すには、playground のルートで次を実行します。

```bash
git subtree split --prefix=2026-12-19-reference-frontend-sample -b tiny-rattle
```

`.github/workflows/check.yml` は、切り出した後のリポジトリでだけ CI として動きます。

ライセンスはまだ決めていません。

## 次に試すこと

- `undecided` を減らす: 定数畳み込みの規則を `RULES.md` と参照実装に足す。
- `a > b` の既知の誤りを直し、`faults/` のケースが「一覧から消せ」と失敗することを確かめる。
- 差分テストの生成器に、出力する関数の呼び出しを比較の中に入れる版を足す。既知の誤りを見つけられるはずなので、違いを既知の誤りと照合する仕組みが要る。
- 故障の種類を増やし、「誰も見つけない」故障について、無害だと論じるか、テストを足すかを決める (Rattle は 7,081 個を埋め、4,710 個を捕まえ、残りの多くを無害と論じている)。
- エラーの「貼り戻し」の性質テスト: advice どおりに直したプログラムが通るかを調べる。

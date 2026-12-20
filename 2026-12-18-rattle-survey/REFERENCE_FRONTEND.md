# Rattle の参照フロントエンド (`rattle/reference/`)

Rattle には、Rattle で書いた本物のフロントエンド (`rattle/compiler/`) とは別に、AnTT で書いた 2 つ目のフロントエンドがあります。ソースを MIR に訳すもので、`rattle/reference/` にあります。この文書では、それが何のためにあり、どう作られ、どう試験されているかを読み、そこから学べることを整理します。最後に、同じやり方を小さく再現した見本リポジトリ (最初は約 1,500 行、§9 の追加後は約 2,500 行) と、その後 Rattle の他の場所から見本に取り入れたものを紹介します。見本は後で別のリポジトリに切り出せるように作りました。

調べた版は commit `3237c14` です。PRACTICES-2.md §5.1 (「素直な参照フロントエンドを持つ」) と §3.5 (bootstrap) で短く触れたものを、ここで掘り下げます。

## 1. 何のためにあるか

リポジトリの README は、bootstrap の 2 段目をこう書いています。

> **Build a first compiler**: AnTT runs a small Rattle compiler that is itself written in AnTT, with a reference front end and a simple, verified backend.

compiler は Rattle で書かれているので、最初の実行ファイルは別の手段で作るしかありません。AnTT の中に「参照フロントエンド + 検証済みの小さなバックエンド (`bootstrap/`)」を置き、AnTT だけで compiler のソースをビルドします。

`reference/README.md` の冒頭が、位置づけを 4 つの文で決めています。

- **言語を定義しない。** "It doesn't define the language." 定義は compiler の spec と logic の意味論の側にあります。
- **compiler を受理しなければならない。** "It has to accept the compiler, for the bootstrap, and follows the rest of the language as a best effort." 義務は compiler のソースを通すことだけで、それ以外は努力目標です。
- **読むために書く。** "It's written in AnTT to be read, and prefers a plain rule to a fast one."
- **MIR のテキストは一致しなくてよい。** "Its MIR should behave like the compiler's, but isn't the same text."

義務の範囲を「compiler を受理すること」に絞り、それ以外の不完全さは一覧で公開しています。これが全体の設計を決めています。

## 2. 構成

関数は 4 つの形を通ります。

1. 構文 (syntax)
2. 型付きの木 (typed tree)
3. 型付きの本体 (typed body): drop を明示した文の並びで、`Code` として import される
4. MIR

最初と最後の段はこのフォルダの外にあります。参照実装は compiler の `compiler/syntax/specs` (約 2,700 行) と `compiler/body/specs` (約 1,500 行) に頼っており、その間だけを自分で持ちます。

`src/` は約 11,650 行の AnTT です。

| ディレクトリ | 行数 | 中身 (README の表から) |
|---|---|---|
| `Names/` | 2,709 | スコープ (`resolve_rest`, `seen_in`)、import (`repeat_rounds`)、extern (`stage_of`) |
| `Typing/` | 2,518 | 昇格 (`is_promoted`)、本体の推論 (`infer`)、メソッド (`method_of`)、型強制 (`coerce`) |
| `Elaboration/` | 2,389 | place と value (`place_expression` / `value_expression`)、一時値、ジャンプと drop scope、drop、クロージャのキャプチャ |
| `Encoding/` | 886 | 最後に読む部分 |
| `Checks/` | 796 | 最後に読む部分 |
| `Macros/` | 730 | 展開 (`output_of`) |
| `Traits/` | 645 | 候補 (`candidates`)、解決 (`choose`) |
| `Program/` | 336 | crate 単位の組み立て |
| `Prelude/` | 289 | `Failures`、`Actions` など |

そのほかのフォルダは次のとおりです。

- **`mounts/`**: compiler の spec を、compiler 抜きの素の `antt` で読めるようにする小さなライブラリ群です。spec 本体は crate のファイルへのリンクです。必要な型と定数だけを `generate.sh` が compiler のソースから書き出し、`--check` で食い違いを検出します。ただし「The other files here stand in for definitions ... Nothing checks that they agree.」とあり、手で置いた代用品は照合されないことも明記しています。
- **`stage0/`**: 参照実装と bootstrap バックエンドで、ソースから x86-64 Linux の実行ファイルを作るスクリプトです (§5)。
- **`tests/`**: `programs/` 105 件と `verdicts/` 147 件です (§6)。
- **`RULES.md`**: 言語の規則のうち、参照実装が組み込んでいるものを文章で書いています。Drops / Types / Traits / Items / Operators の 52 行です。

## 3. 読ませるための工夫

- **「知りたいこと → ファイル → 定義」の表。** README に 16 行あり、「名前はどう解決されるか」には `Names/Scopes` の `resolve_rest` と `seen_in`、という形で答えます。どこから読むか (`src/Types.antt` → `Program/Crates`) と、何を最後に回すか (`Checks` と `Encoding`) も書いています。
- **「Rattle プログラマのための AnTT」対応表。** 読み手は Rattle を知っていて AnTT を知らない、と想定しています。`Action S A` は `fn(&mut S) -> Result<A, Failure>`、`x ← e` は `e?` と、読み手が知っている形に写します。
- **規則を文章でも書く。** `RULES.md` は "The reference builds these in, and its source has the rest." と始まります。コードと文章の両方に規則があり、文章には変わった点だけを書きます。
- **型の定義にコメントで部品を書く。** `src/Types.antt` の `Head` は、各構成子の横に「何を部品として持つか」をコメントしています。`of_reference : Access → Head  -- the pointee` のような形です。

## 4. 失敗の 4 分類と 3 つの一覧

`src/Prelude/Failures.antt` は失敗を 4 種類に分けています。

```
-- Only the first is a verdict on the program.
pub data Failure : Type 0 where
  invalid : (reason : String) → Failure
  undecided : (reason : String) → Failure  -- the rule is too subtle to state here
  no_fuel : Failure
  internal_error : (reason : String) → Failure  -- a bug in the reference
```

「プログラムが誤り」と言えるのは `invalid` だけです。`undecided` は判定の放棄、`no_fuel` は再帰の深さの上限、`internal_error` は参照実装自身のバグです。この区別によって「言語の規則」と「実装の限界」を混ぜずに済みます。

README は不完全さを 3 つの一覧で公開しています。

| 一覧 | 意味 | 件数と例 |
|---|---|---|
| What it doesn't check | compiler が拒否するのに参照実装が受理してしまうもの。「what it says of those means nothing」 | 10 項目。借用・ムーブ・寿命・契約、`unsafe`、atomic の順序、`5..=1` のような空の範囲など |
| Known faults | 誤って訳すもの | 26 項目。例: compiler はライブラリ外で `T: Copy` に `Clone` を足して手書きの `clone` を呼ぶが、参照実装はコピーする。`#[track_caller]` と `repr(packed)` は無視する。関数内の `&S { a: 5, ..BASE }` はスタックに置かれ、`&'static` がぶら下がる |
| Programs with no verdict | `undecided` になるもの | Names 9 / Traits 7 / Typing 8 / Encoding 1。正しい形でも `invalid` になるもの (関数ポインタとしてのクロージャ、`concat!` など) も別に挙げる |

`tests/verdicts/` の `undecided:` ケース (例: `//= undecided: a dyn leaves out an associated type`) は、一覧の項目に対応しています。

## 5. stage0: 参照実装でプログラムをビルドする

`stage0/stage0.sh` は、AnTT・Bash・GNU ユーティリティだけで Rattle のソースを x86-64 Linux の実行ファイルにします。crate の一覧は 1 行に「名前・ルートファイル・依存する crate」を書くテキストです。

`stage0/README.md` の数字です。

- `core` だけで数分、compiler 全体で 12 コア約 2 時間。`std` の名前解決は `JOB_MEMORY` の値にかかわらず 17 GB を使う。
- `JOBS` (既定 8)、`JOB_MEMORY` (既定 4 GiB、足りないバッチは並列数を減らして再実行)、`WORK` (途中結果を置くフォルダ。中身があれば続きから再開する) などの変数で調整する。
- 参照実装が拒否した関数・定数・static は注記付きで飛ばし、プログラムがそれを必要とするときだけエラーにする。「wrong code with only that note」になりうるので、重要な所では `SKIPPED` で明示するよう書いている。
- 変数が 500 を超える関数は elaboration の後に検査しない。そのため「a bug of the reference that is an error in a short function can be wrong code in a long one」と書いている。
- 計算量の注意: lowering は関数の長さの 2 乗、elaboration はガード付きパターンの選択肢の積で増える。
- 対象は「compiler が受理し、panic しないプログラム」に限る。借用・契約・網羅性・`Send`/`Sync` は検査しない。

## 6. テスト

`tests/README.md` は 2 種類のケースを定めています。どちらもファイル内の `//=` 行に期待値を書きます。

| フォルダ | `//=` に書くもの | 例 |
|---|---|---|
| `programs/` (105 件) | stage0 でビルドしたプログラムが出力する値と終了コード | `//= 00002 00006 00003 00007 returns 0` |
| `verdicts/` (147 件) | 参照実装の判定と理由 | `//= invalid: imports depend on each other` |

`tests/run.sh` には、ビルドが重いことへの対策があります。

- **全プログラムを 1 つの crate にまとめる。** 各ケースを `caseN` モジュールに書き換え (`sed` で `crate::` を `crate::caseN::` に置換)、標準入力の 1 バイトでどのケースの `main` を呼ぶか選ぶ `main` を生成します。stage0 のビルドは 1 回で済みます。
- **飛ばされたせいで通るケースを拾う。** "Stage 0 skips what it refuses, so a case could pass without the item that it is about." と書き、`work/skipped` に出たケースの項目を失敗として数えます。
- **判定は AnTT の正規化で計算する。** 各 verdict ケースのソースをバイト列として `Verdict.antt.in` に埋め込み、`antt nf` で `verdict` の値を評価します。証明系の評価器が、そのまま参照実装の実行系になっています。
- **キャッシュを温めてから並列にする。** 最初の 1 件を単独で走らせ、残りを `xargs -P` で並列に回します。共有部分が AnTT のキャッシュに入るからです。
- **比較は空白を無視する。**

`check.sh` は、参照実装と stage0 が compiler の spec や宣言と食い違っていないかを確かめます。順に `mounts/generate.sh --check`、ライブラリの確認、`antt check .`、bootstrap の証明の検査 (`--step-limit 400000000000 --memory-limit 256GiB`) を実行します。README は「`core` だけの変更で参照実装が誤訳することがあり、`check.sh` はそれを見ない」と書き、テストの実行を別に求めています。

## 7. 学べること

1. **2 つ目の実装の義務を 1 文で決める。** 「compiler を受理する」以外は best effort と明言すれば、実装は小さく保てます。そのうえで不完全さを一覧で公開します。
2. **失敗を 4 種類に分ける。** `invalid` だけを判定とし、`undecided` (規則が書けていない)、`no_fuel` (資源)、`internal_error` (自分のバグ) を分けます。読み手もテストも、どの失敗が言語の話かを取り違えません。
3. **「検査しないこと」「既知の誤り」「判定しないプログラム」を別々に書く。** 3 つは性質が違います。受理しすぎ、誤訳、判定の放棄です。
4. **仕様の両端を共有し、中間だけを二重に持つ。** 構文と MIR は compiler の spec を mount して使い、食い違いは `generate.sh --check` で検出します。照合できない代用品は、照合できないと書きます。
5. **読む順番と「質問 → 定義」の表を README に置く。** 読みやすさを目的に掲げた実装なら、入口も設計します。
6. **テストの期待値はソースのコメントに 1 行で書く。** `//= ...` の書式なら、ケースを足すのは 1 ファイルで済みます。
7. **「飛ばしたから通った」を失敗として数える。** 部分的に受理する実装を試験するときの落とし穴です。
8. **重いビルドはケースを束ねて 1 回にする。** 入力で分岐する `main` を生成します。

## 8. 小さな見本リポジトリ: [mizchi/tiny-rattle](https://github.com/mizchi/tiny-rattle)

上のやり方を小さく再現したものを、最初はこの playground の `2026-12-19-reference-frontend-sample/` で作り、その後 `git subtree split` で履歴ごと [mizchi/tiny-rattle](https://github.com/mizchi/tiny-rattle) に切り出しました。playground 側のディレクトリにはリンクだけを残しています。以下の数字と構成は切り出した時点のものです。

- **言語:** Tiny (`int` / `bool`、`let`・代入・`if`・`while`・`return`・`print`・関数)。TypeScript で書き、Node 22.18 以上でそのまま実行します。
- **共有する仕様 (`spec/`):** 構文解析器、MIR の形、MIR のインタプリタ (未定義動作と燃料切れを区別する)、MIR の整形式検査。
- **compiler (`compiler/`):** 1 パスで名前解決・型・定数畳み込み・到達性を処理し、エラーを厳しく出します。
- **参照実装 (`reference/`):** Names → Typing → Elaboration の 3 ファイルと、`Failures.ts` (4 分類)。出力した MIR を自己検査し、通らなければ `internal_error` にします。`reference/README.md` に「質問 → ファイル → 定義」の表と 3 つの一覧があります。
- **`RULES.md`:** 言語の規則を文章で書いています。
- **テスト:**
  - `tests/programs/` の `//=` 行は、両方の MIR を実行した出力と終了値。
  - `tests/verdicts/` の `//=` 行は参照実装の判定、`//~` 行は compiler の判定。
  - ランナーは全ケースで「compiler が受理するものを参照実装は `invalid` と言わない」を確かめます。さらに、`undecided` の理由と `//! fault:` の文が README の一覧に載っていることも確かめます。既知の誤りが直って結果が一致したら、「一覧から消せ」と失敗します。
  - `tests/differential.ts` は乱数で作ったプログラムを両方に通し、振る舞いを比べます。

一覧を残すための仕込みもあります。参照実装は定数畳み込みの規則を持たず、関数の終わりより前に `while` がある場合は `undecided` を返します。また、`a > b` を `b < a` と書き換えるときに `b` を先に評価する誤りを、既知の誤りとして 1 つ残しています。

最初の版の結果は、26 ケースで失敗 0、差分テスト 1,000 本で違い 0 です (比べられたのは 539 本。compiler が拒否した 212 本と、実行が未定義になった 249 本は比べていません)。作る途中で、短絡評価のケースが両方の実装に共通するバグを見つけました (`print a && b` の `print` が分岐前のブロックに積まれていた)。差分テストでも違いとして出ましたが、それは参照実装の壊れ方が compiler と違ったからにすぎません。手で書いた期待値も要ることを示す例になりました。

Rattle にあって見本にないものは、stage0 (参照実装で compiler 自体をビルドすること)、意味論と証明系の結び付け、mounts です。逆に乱数の差分テストは、Rattle の `reference/` の文書には出てこず、見本で足したものです。

## 9. その後 Tiny に取り入れたもの

参照フロントエンドの外からも、Tiny の大きさで試せるやり方を探しました。対象は AnTT のツール群、最適化パス、`known`、テストのスクリプトです。見つけたものは 2026-12-19 に見本に入れました。どれも PRACTICES.md §2、PRACTICES-2.md §3、PRACTICES-3.md §5 で短く触れたものですが、ここでは元の文書を読み直し、仕組みを確かめてから入れています。

| Rattle のやり方 | 元の文書で確かめたこと | Tiny での形 |
|---|---|---|
| エラーをデータとして持つ | 「What AnTT KNEW when it made a message stays a value」。コードは一意で改名しない。advice は命令文 1 つで、それだけで意味が通り、先に出す (「"take it out" … open a message with a riddle」) | `spec/findings.ts` (23 個のコード) |
| コードの文書を生成する | `antt/docs/elaborator/codes/` は `codes.py --write` が宣言から作り、`devloop.sh` は食い違うと落ちる。ページは種類ごとに分ける | `tools/codes.ts` が ERRORS.md を作り、`npm run errors` が食い違いを落とす |
| limit-ladder | 終了コードは 0 = 受理、1 = 拒否、3 = 上限。「"Refused" has to be true at every larger limit」なので、受理されるテキストは小さい上限で 0 か 3 にしかならない。上限で止まった宣言に依存する宣言が「作者を責める言葉で」拒否される故障を見つけた | `tests/ladder.ts`。同じ道を故障として埋めると、梯子だけが見つけた |
| statement-faults | 写しに故障を全部埋め、環境変数で 1 つずつ有効にする。誰が見たかを `expected.tsv` と比べ、最後の行は GREEN / RED / LOUD / COULD NOT RUN。ゲートは `--self-test` だけを走らせ、本番は夜に回す | `tools/faults/` は故障ごとに写しを作る。故障なしの対照が全部通ることを先に確かめる |
| 壊した変種と無害な双子 | `variants.sh`: 「Checks that each broken variant fails for its own reason, and that a harmless edit beside it still proves」 | `tests/variants.ts` (7 組) |
| 探索を信頼しない | 最適化パスの README: 「Searches aren't trusted. Most passes search, and then a proved check accepts or refuses what they found」。`alloc` は信頼しない探索で、`check_alloc` が検査する | `compiler/allocate.ts` (線形走査) と `spec/check_slots.ts` (生存解析で干渉を調べる) |
| 燃料による原因パスの特定 | 最適化の fuzz: 「A program is optimized with fuel for no pass, then for one, and so on. So the first budget that gives another result names the pass at fault.」 | `optimize(mir, fuel)` と `tests/differential.ts` |
| `known` | 一度検査し、以降の読み手が失敗しないハンドルを返す | `WellFormed` 型 (`spec/wellformed.ts` の `check` だけが作る) |

結果は [mizchi/tiny-rattle の README](https://github.com/mizchi/tiny-rattle#結果) にまとめました。分かったことは次のとおりです。

- **故障の埋め込みは、テストの穴をすぐに見つけた。** 8 個の故障のうち、最初の版では `fold` が古い定数を覚えたままにする故障を誰も見つけませんでした。同じブロックで書き直されたローカル変数を読むケースも、そういうプログラムを作る生成器もなかったからです。ケースと生成器を足すと、差分テストは 1,000 本中 134 本で違いを出し、燃料による特定はすべてで `fold` を名指ししました。
- **上限から「誤り」になる道は、limit ladder でしか見つからなかった。** ケースも差分テストも既定の上限で走るからです。Rattle がこのツールを別に持つ理由が分かります。
- **信頼する検査器の故障は、単独では何のテストにも出ない。** `check_slots` が何でも受理する故障は「誰も見つけない」に入りました。探索も誤ったときに初めて誤ったコードになります。Rattle が検査器を証明し、探索を証明しない理由を、裏から確かめた形です。
- **探索の故障は速度にしか効かない。** ループを無視する割り当ては検査器に拒否され、最適化を諦めるだけでした。PRACTICES-2.md §4.5 の「a stale or wrong one costs only speed」と同じ構図です。

## 参照

- [rattle/reference/README.md](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/reference/README.md)
- [rattle/reference/RULES.md](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/reference/RULES.md)
- [rattle/reference/stage0/README.md](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/reference/stage0/README.md)
- [rattle/reference/tests/README.md](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/reference/tests/README.md) と [run.sh](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/reference/tests/run.sh)
- [rattle/reference/check.sh](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/reference/check.sh)
- [rattle/reference/mounts/README.md](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/reference/mounts/README.md)
- [rattle/reference/src/Prelude/Failures.antt](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/reference/src/Prelude/Failures.antt)
- [rattle/reference/src/Types.antt](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/reference/src/Types.antt)
- [rattle/README.md](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/README.md) (bootstrap の段階)
- [antt/tools/limit-ladder/README.md](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/tools/limit-ladder/README.md)
- [antt/tools/statement-faults/README.md](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/tools/statement-faults/README.md)
- [antt/docs/elaborator/codes/README.md](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/docs/elaborator/codes/README.md) と [messages-as-data.md](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/docs/elaborator/messages-as-data.md)
- [rattle/compiler/backend/codegen/optimizing/passes/README.md](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/codegen/optimizing/passes/README.md)
- [rattle/compiler/backend/passes/optimize/tests/fuzz/src/main.rt](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/passes/optimize/tests/fuzz/src/main.rt)
- [rattle/tests/programs/variants.sh](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/variants.sh)
- [rattle/compiler/known/README.md](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/known/README.md)

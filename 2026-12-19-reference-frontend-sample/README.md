# Tiny: 参照フロントエンドを持つ小さな言語

## 目的

Rattle (anthropics/rattle) の `reference/` は、compiler とは別に書いた 2 つ目のフロントエンドです。速さより読みやすさを取り、compiler と同じ MIR の振る舞いを目指しつつ、「検査しないこと」「既知の誤り」「判定しないプログラム」を一覧で示しています。

このディレクトリは、そのやり方を約 1,500 行の TypeScript で再現した見本です。依存は開発時の `typescript` と `@types/node` だけで、外の何も参照しません。そのまま別のリポジトリに切り出せます (下の「切り出し方」)。

言語 Tiny は `int` と `bool`、`let`・代入・`if`・`while`・`return`・`print`・関数呼び出しだけを持ちます。規則は [RULES.md](RULES.md) にあります。

## 構成

```
spec/         両方のフロントエンドが共有する仕様
  syntax.ts     文法 (構文解析器)
  mir.ts        MIR の形
  semantics.ts  MIR の意味 (インタプリタ。未定義動作と燃料切れを区別する)
  wellformed.ts MIR が整っているかの検査
compiler/     速くて厳しいフロントエンド (1 パスで名前解決・型・定数畳み込み・到達性)
reference/    読むためのフロントエンド (Names → Typing → Elaboration → 自己検査)
  README.md     読み方の表、検査しないこと、既知の誤り、判定しないプログラム
tests/
  run.ts        ケースの //= 行と結果を照合する
  programs/     両方の MIR を実行して、出力と終了値を照合する
  verdicts/     参照実装の判定 (//=) と compiler の判定 (//~) を照合する
  differential.ts  乱数で作ったプログラムを両方に通し、振る舞いを比べる
bin/tiny.ts   1 ファイルを訳して実行するか、MIR を表示する
RULES.md      言語の規則 (文章)
```

## 動かし方

Node.js 22.18 以上が要ります (TypeScript を変換なしで実行するため)。

```bash
npm ci
```

```bash
npm run check
```

`check` は型検査 (`tsc`)、ケースのテスト、乱数による差分テスト (1,000 本) を順に実行します。1 ファイルだけ試すには次のようにします。

```bash
node bin/tiny.ts --front reference --mir tests/programs/control/short_circuit.tiny
```

```bash
node bin/tiny.ts --front compiler tests/programs/control/loops.tiny
```

### テストケースの書き方

`tests/programs/` のケースは、両方のフロントエンドの MIR を実行した結果を `//=` 行に書きます。出力は空白で区切り、最後に `returns N` か `undefined: 理由` を置きます。参照実装の既知の誤りを示すケースには `//! fault: ...` を書きます。その文は `reference/README.md` の「既知の誤り」にそのまま載っていなければならず、誤りが直って結果が一致するとテストが失敗します。

`tests/verdicts/` のケースは、参照実装の判定を `//=` 行に、compiler の判定を任意で `//~` 行に書きます。`undecided` の理由は `reference/README.md` の「判定しないプログラム」に載っていなければなりません。

どちらのケースでも、次の約束を確かめます。

- compiler が受理するプログラムを、参照実装は `invalid` と言わない。
- 参照実装は `internal_error` を出さない。

## 結果

- `npm run check` は通ります。結果は 26 ケースで失敗 0。差分テストは 1,000 本のうち 539 本を比べて違いは 0 です (残りは compiler が拒否した 212 本と、実行が未定義になった 249 本)。
- 作る途中で、短絡評価のケースが両方のフロントエンドに共通するバグを見つけました。`print a && b` の `print` が、`&&` が分けたブロックの手前に積まれていたのです。乱数のテスト (500 本) でも 9 本の違いとして出ましたが、9 本とも参照実装だけが「書く前に読む」未定義動作で止まったものでした。参照実装はすべての式に一時変数を割り当てるので、壊れ方が compiler と違っただけです。同じバグが同じように壊れていれば差分テストには出ないので、手で書いた期待値のケースも要ります。
- 誤りを 1 つ残しています。参照実装は `a > b` を `b < a` と書き換えるときに `b` を先に評価します。乱数のテストはこの誤りを見つけられません。生成するプログラムが出力しない関数しか呼ばないからです。代わりに `tests/programs/faults/` のケースがこの誤りを示しています。

## Rattle との対応

| Rattle の `reference/` | この見本 | 調べた場所 |
|---|---|---|
| AnTT で書いた 2 つ目のフロントエンド。読むためのもので、言語の定義ではない | `reference/` を TypeScript で書き、規則 1 つをコードの 1 か所に置く | `reference/README.md` |
| 4 つの形: syntax → typed tree → typed body → MIR。最初と最後は compiler の spec に頼る | syntax → 名前を解いた木 → 型付きの木 → MIR。構文と MIR は `spec/` を共有する | 同上「Reading it」 |
| 質問 → ファイル → 定義の表 | `reference/README.md` の「読み方」の表 | 同上 |
| `Failure` = `invalid` / `undecided` / `no_fuel` / `internal_error` | `reference/Failures.ts` | `src/Prelude/Failures.antt` |
| 「What it doesn't check」「Known faults」「Programs with no verdict」 | `reference/README.md` の 3 つの一覧。テストが一覧との一致を確かめる | `reference/README.md` |
| `RULES.md` が言語の規則を文章で書く | `RULES.md` | `reference/RULES.md` |
| ケースの `//=` 行: programs は出力と終了値、verdicts は判定と理由 | 同じ書式。compiler の判定に `//~` を足した | `reference/tests/README.md` |
| stage0 は elaboration の後に関数を検査する (変数が 500 を超える関数は除く) | `spec/wellformed.ts` で常に自己検査する | `reference/stage0/README.md` |
| bootstrap のため compiler を受理しなければならない | 「compiler が受理するものを `invalid` と言わない」をテストで確かめる | `reference/README.md` 冒頭 |
| `check.sh` と `tests/run.sh` に分かれる | `npm run typecheck` / `npm test` / `npm run differential` | `reference/check.sh` |

Rattle にあってこの見本にないものもあります。stage0 (参照実装で compiler 自体をビルドすること)、MIR の意味と証明系の結び付け、mounts による spec の共有です。逆に、乱数による差分テストは Rattle の `reference/` の文書には出てきません。この見本で足したものです。

## 切り出し方

このディレクトリだけを履歴ごと別のリポジトリにするには、playground のルートで次を実行します。

```bash
git subtree split --prefix=2026-12-19-reference-frontend-sample -b tiny-reference-frontend
```

できたブランチ `tiny-reference-frontend` を新しいリポジトリに push すれば、ルートの `.github/workflows/check.yml` が CI として動きます (playground の中では動きません)。

## 次に試すこと

- `undecided` を減らす: 定数畳み込みの規則を `RULES.md` と参照実装に足す。
- `a > b` の既知の誤りを直し、`faults/` のケースが「一覧から消せ」と失敗することを確かめる。
- 差分テストの生成器に、出力する関数の呼び出しを比較の中に入れる版を足す。既知の誤りを見つけられるはずなので、そのときは違いを既知の誤りと照合する仕組みが要る。

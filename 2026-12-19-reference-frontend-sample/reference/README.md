# フロントエンドの参照実装

ソースを MIR に訳す、2 つ目のフロントエンドです。言語を定義するものではありません (定義は [../RULES.md](../RULES.md) と `spec/`)。速さより読みやすさを取り、規則 1 つをコードの 1 か所に置きます。出す MIR は compiler と同じ振る舞いをするべきですが、同じテキストである必要はありません。

compiler との約束は 1 つだけです。**compiler が受理するプログラムを `invalid` と言わない。** `tests/run.ts` が全ケースでこれを確かめます。

## 読み方

関数は 4 つの形を通ります。構文木 (`spec/syntax.ts`)、名前を解いた木 (`NExpr`)、型付きの木 (`TExpr`)、MIR (`spec/mir.ts`) です。最初の形と最後の形はこのフォルダの外にあり、compiler と共有します。

[Failures.ts](Failures.ts) から読み始め、次に [index.ts](index.ts) で 4 段の流れを見てください。

| 知りたいこと | ファイル | 定義 |
|---|---|---|
| 名前はどの変数を指すか | [Names.ts](Names.ts) | `seenIn` |
| `let x = x + 1` の右辺の `x` はどれか | [Names.ts](Names.ts) | `stmt` の `let` |
| スコープはどこで開くか | [Names.ts](Names.ts) | `block` |
| 演算子は何を取り何を返すか | [Typing.ts](Typing.ts) | `OPERATORS` |
| 式の型 | [Typing.ts](Typing.ts) | `infer` |
| 関数の終わりに届くか | [Typing.ts](Typing.ts) | `returns` / `hasWhile` |
| `&&` と `||` の評価 | [Elaboration.ts](Elaboration.ts) | `valueOf` の `&&` |
| 式の評価順 | [Elaboration.ts](Elaboration.ts) | `valueOf` |
| `return` の後の文 | [Elaboration.ts](Elaboration.ts) | `stmt` の `return` |
| 出力の自己検査 | [../spec/wellformed.ts](../spec/wellformed.ts) | `check` |
| 拒否の理由 (コードとフィールド) | [../spec/findings.ts](../spec/findings.ts) | `FINDINGS` |
| 上限 | [../spec/limits.ts](../spec/limits.ts) と [Typing.ts](Typing.ts) | `DEFAULT_LIMITS` / `infer` の `fuel` |

## 検査しないこと

compiler が拒否する次のプログラムを、参照実装は受理します。そうしたプログラムについて参照実装が出す結果には意味がありません。

- 定数の演算のオーバーフロー (`2147483647 + 1`)
- 定数 0 による除算と剰余
- 届かない文 (`return` の後の文)

## 既知の誤り

参照実装は次のものを誤って訳します。各項目には `tests/programs/faults/` にケースがあり、誤りが直るとそのケースが失敗して、この一覧から消すよう促します。

- `a > b` and `a >= b` evaluate `b` before `a` — `b < a` と書き換えるときに右辺を先に訳してしまう。`RULES.md` は左から右と定めている。

## 判定しないプログラム

`Failures.ts` の失敗のうち、プログラムが誤りだと言うのは `invalid` だけで、[../ERRORS.md](../ERRORS.md) のコードを 1 つ持ちます。`no_fuel` は `spec/limits.ts` の上限 (式の深さ `depth`、構文解析の入れ子 `nesting`) に達したことで、compiler も同じ上限に従います。`internal_error` はこの実装のバグ (出力した MIR が `wellformed` を通らなかったなど) です。`undecided` は、規則が短く書けないか、まだ書いていないことを表し、次の場合に出ます。

- the end of a function follows a `while` that may never end — compiler は条件を定数に畳み込み、`while 1 < 2` が終わらないことを知っている。畳み込みの規則を参照実装に書くと読む量が増えるので、関数の終わりより前に `while` があり、`return` で終わることを示せないときは判定しない。

# Tiny のエラーコード

*`node tools/codes.ts --write` が `spec/findings.ts` の宣言から作る。`npm run check` は食い違うと失敗するので、手で編集しない。*

エラーは型付きのデータで、コードは一意で、改名しない。テストとツールは文言ではなくコードで照合する。
`node bin/tiny.ts check --json` はコードとフィールドを JSON で出し、テキストの表示はその描画にすぎない。
表示では直し方 (advice) を先に、見つけたこと (says) を後に出す。`‹…›` はフィールドの値が入る所。

## 構文

| コード | 見つけたこと | フィールド | 表示 |
|---|---|---|---|
| `unexpected-character` | The text has a character that starts no token. | `character`: the character, quoted | take ‹character› out (‹character› starts no token) |
| `expected-token` | The parser needed one token and found another. | `expected`: the token it needed; `found`: the token it found, or `<end>` | write `‹expected›` before `‹found›` (`‹expected›` is missing before `‹found›`) |
| `expected-name` | The parser needed a name, and found a keyword or a symbol. | `found`: what it found | write a name in place of `‹found›` (`‹found›` is no name) |
| `expected-type` | The parser needed `int` or `bool`. | `found`: what it found | write `int` or `bool` in place of `‹found›` (`‹found›` is no type) |
| `literal-too-large` | An integer literal is above 2147483647. | `literal`: the literal | write a literal of at most 2147483647 (‹literal› doesn't fit in an int) |

## 名前

| コード | 見つけたこと | フィールド | 表示 |
|---|---|---|---|
| `function-defined-twice` | Two functions have one name. | `name`: the name | rename one of the functions named ‹name› (a function named ‹name› is defined already) |
| `no-main` | No function is named `main`. | — | write `fn main() -> int { .. }` (the program has no main) |
| `parameter-named-twice` | Two parameters of one function have one name. | `name`: the name | rename one of the parameters named ‹name› (two parameters are named ‹name›) |
| `unknown-variable` | A name is read or assigned, and no `let` or parameter of an enclosing block declares it. | `name`: the name | declare ‹name› with `let` before this line, in this block or an enclosing one (no variable named ‹name› is in scope here) |
| `unknown-function` | A call names no function of the program. | `name`: the name | define a function named ‹name› (no function is named ‹name›) |

## 型

| コード | 見つけたこと | フィールド | 表示 |
|---|---|---|---|
| `main-signature` | `main` takes parameters, or returns something other than `int`. | — | declare main as `fn main() -> int` (main has the wrong type) |
| `operand-type` | An operator is given a value of a type that it doesn't take. | `op`: the operator; `wants`: the type it takes | give `‹op›` ‹wants› operands (`‹op›` takes ‹wants› operands) |
| `compares-different-types` | `==` or `!=` compares an `int` with a `bool`. | `op`: the operator; `left`: the left side's type; `right`: the right side's type | make both sides of `‹op›` ‹left›s or both ‹right›s (`‹op›` compares ‹left› with ‹right›) |
| `condition-not-bool` | The condition of an `if` or a `while` isn't a `bool`. | `found`: its type | write a bool condition, such as `x != 0` (the condition is a ‹found›) |
| `let-type-differs` | A `let` names a type, and its value has another. | `declared`: the type it names; `found`: the value's type | give the let a value of type ‹declared›, or name ‹found› (the value is ‹found›, and the let says ‹declared›) |
| `assignment-changes-type` | An assignment gives a variable a value of another type. | `name`: the variable; `has`: its type; `found`: the value's type | assign ‹name› a value of type ‹has› (‹name› is ‹has›, and the value is ‹found›) |
| `argument-count` | A call gives a function more or fewer arguments than it takes. | `name`: the function; `wants`: how many it takes; `found`: how many the call gives | call ‹name› with ‹wants› arguments (‹name› takes ‹wants›, and the call gives ‹found›) |
| `argument-type` | An argument's type differs from its parameter's. | `name`: the function; `index`: the argument, counted from 1; `wants`: the parameter's type | give ‹name› a ‹wants› as argument ‹index› (argument ‹index› of ‹name› has the wrong type) |
| `return-type` | A `return` gives a value of a type other than the function's result. | `wants`: the result type | return a ‹wants› (the function returns ‹wants›, and this value isn't one) |
| `end-reachable` | Some path through a function reaches its end without a `return`. | `name`: the function | end ‹name› with a `return` (‹name› can reach its end without returning) |

## compiler だけが検査するもの

| コード | 見つけたこと | フィールド | 表示 |
|---|---|---|---|
| `constant-overflow` | An operation on constants overflows. The reference doesn't check this. | — | keep the constant between -2147483648 and 2147483647 (this constant overflows) |
| `constant-division-by-zero` | A division or remainder by the constant 0. The reference doesn't check this. | — | divide by something other than 0 (this divides by zero) |
| `unreachable-statement` | A statement follows a `return`, or a loop that never ends. The reference doesn't check this. | — | take the unreachable statements out (no path reaches this statement) |

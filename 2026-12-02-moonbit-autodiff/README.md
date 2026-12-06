# moonbit-autodiff: Rust `std::autodiff` 風の自動微分を MoonBit で

関数に属性を付けると、その導関数が**ソース変換で**生成される仕組みを MoonBit で作る実験。

概要・この方式にした理由・再現手順は [OVERVIEW.md](OVERVIEW.md) にまとめてある。

```moonbit
#autodiff.forward(d_f_dx, Dual, Const, Dual)
#autodiff.reverse(d_f, Active, Active, Active)
pub fn f(x : Double, y : Double) -> Double {
  let z = x * x + @math.sin(y)
  z * @math.exp(x) / y
}

// 生成される関数:
//   pub fn d_f_dx(x : Double, x__d : Double, y : Double) -> (Double, Double)   // (f, ∂f/∂x·dx)
//   pub fn d_f(x : Double, y : Double, __seed : Double) -> (Double, Double, Double) // (f, ∂f/∂x, ∂f/∂y)
let (v, gx, gy) = d_f(0.7, 1.3, 1.0)
```

## 既存ライブラリの調査 (2026-12)

MoonBit の autodiff は、どれも実行時に計算グラフ（テープ）を作る方式で、PyTorch の autograd に近い。

- [MoonGrad](https://www.gitlink.org.cn/lyjttio/MoonGrad): テンソルと autograd。動的グラフ上で逆伝播する
- [moonxi-net](https://www.moonbitlang.com/pearls/moonxi-net): `Grad[T]` と `loss.backward()` を持つ DL フレームワーク
- [MoonTensorLite](https://www.gitlink.org.cn/Qlc67800/moontensorlite): 教育用
- [MoonBit textbook 12 章 Autodiff](https://moonbitlang.github.io/moonbit-textbook/autodiff): 解説記事

Rust の `std::autodiff`（Enzyme）は、属性を付けた関数をコンパイル時に変換して `df` を生やす。
これに相当するものは無かったので自作した。MoonBit には proc macro が無いため、次の 2 つを組み合わせている。

- **名前空間付き属性** `#autodiff.xxx(...)`: コンパイラは未知の名前空間付き属性を警告なしで無視する
- **`moon.pkg` の `rule` / `dev_build`（pre-build）**: `moon check/build/test` の前に変換器を走らせ、`*.g.mbt` を生成する

## 構成

```
adgen/      変換器 (MoonBit 製)。lexer → parser → IR への lowering → forward / reverse codegen
  cmd/main/   CLI: adgen <input.mbt> <output.mbt>
examples/   利用側モジュール。moon.pkg の pre-build で funcs.mbt → funcs.g.mbt を生成
  funcs.mbt         属性付きの関数
  funcs.g.mbt       生成物 (コミット済み。依存先では pre-build が走らないため)
  funcs_wbtest.mbt  生成された導関数を有限差分と比較するテスト
  edge.mbt          エッジケース (FixedArray, ..<=, else if, ブロック式, 多段呼び出し) と edge_wbtest.mbt
  nested.mbt        二階微分 (生成された導関数をもう一度微分する) と nested_wbtest.mbt
  syntax.mbt        構文の網羅 (break/continue/早期 return/guard/for-each/再帰/構造体/グローバル定数…) と syntax_wbtest.mbt
  structs.mbt       構造体の値 (リテラル・ローカル変数・戻り値・入れ子・フィールドへの書き込み) と structs_wbtest.mbt
  closures.mbt      クロージャ (lambda・アロー関数・ローカル関数・map / fold / eachi / makei) と closures_wbtest.mbt
  higher_order.mbt  関数を値として扱う (高階関数・クロージャを返す関数・if / match で選ぶ関数・関数の配列)
  methods.mbt       メソッド定義 `fn V::m(self, ..)` と `v.m(..)` 呼び出し。属性を付けたメソッドの導関数もメソッドになる
  enums.mbt         ユーザ定義 enum と `match`（ペイロード・ラベル付き引数・ガード）
  generics.mbt      ジェネリック関数（単相化）
  matrix.mbt        入れ子の配列 `Array[Array[Double]]`（行の参照・行の入れ替え・行への書き込み）
  particles.mbt     構造体の配列 `Array[Particle]` と配列を持つ構造体
  recursion.mbt     再帰するローカル関数、配列引数に書き込む関数を reverse から呼ぶ
  second_order.mbt  構造体・構造体の配列を受け取る導関数をもう一度微分する（Hessian-vector product）
fuzz/       ランダムな関数を生成し、forward / reverse を有限差分と突き合わせる差分テスト
bench/      reverse モードの速度とメモリの計測
```

`examples/moon.pkg`:

```
rule(name: "autodiff", command: "./adgen.sh $input $output")
dev_build(rule: "autodiff", input: "funcs.mbt", output: "funcs.g.mbt")
```

## 動かし方

```bash
cd examples && moon test     # pre-build で funcs.g.mbt を再生成 → 有限差分テスト
cd adgen && moon test        # 変換器のスナップショット / エラー系テスト
fuzz/run.sh <seed> <count>       # ランダムな関数 count 個で差分テスト (fuzz/work/ に生成)
fuzz/run.sh <seed> <count> ext   # 拡張構文 (break/continue/早期 return/for-each/配列リテラル…) も混ぜる
fuzz/run.sh <seed> <count> full  # さらにクロージャ・関数値・構造体の値も混ぜる
cd bench && moon build --target native --release && python3 measure.py _build/native/release/build/adgen_bench.exe
```

pre-build は入力ファイルの変更しか見ない。変換器（`adgen`）だけを変えたときは、`examples/*.g.mbt` を消してから実行する。

## 属性とアクティビティ (Rust との対応)

並びは Rust と同じで、`(出力名, 引数ごとのアクティビティ..., 戻り値のアクティビティ)`。戻り値が `Unit` の関数では、戻り値のアクティビティを省く。

| 属性 | 引数 `Double` | 引数 `Array[Double]` | 戻り値 `Double` |
|---|---|---|---|
| `#autodiff.forward` | `Const` / `Dual` (直後に `x__d` を追加) | `Const` / `Dual` (接ベクトル配列を追加) | `Const` → `y`, `Dual` → `(y, dy)`, `DualOnly` → `dy` |
| `#autodiff.reverse` | `Const` / `Active` (勾配を戻り値に追加) | `Const` / `Duplicated` (shadow 配列に `+=` で蓄積) | `Active` → 末尾に `__seed` を取り `(y, 勾配...)`, `ActiveOnly` → `勾配...`, `Const` → seed なし |
| `#autodiff.differentiable` | – | – | 他の微分対象から呼べるようにするだけ（公開関数は生成しない） |

Duplicated な出力配列の挙動も Enzyme に合わせた。
- 呼び出し後、primal の書き込み結果は配列に残る
- `ys__b` に置いた seed は、書き込み前の値に対する勾配に置き換わる

例は `axpy_sq` を参照。

## 変換の中身

1. **lowering**: ローカル変数を α 変換して一意な名前にし、関数先頭へ巻き上げる。`for in` / C 形式の `for` / `for x in xs` は `while` に、`if` 式は一時変数への代入に直す。結果として IR は「代入・配列ストア・構造体フィールドへのストア・`if`・`while`・関数呼び出し（複数の戻り値を変数に受ける文）」だけになる。
   - `break` / `continue` / 途中の `return` / `guard` は Bool のフラグ（`__brk` / `__cont` / `__done`）に直す。ジャンプしうる文より後ろは `if (!__done) { ... }` で囲み、ループ条件には `!__brk && ...` を足す。こうすると IR に goto が要らず、forward / reverse の変換はそのまま使える。
   - `&&` / `||` は短絡評価を保ったまま `if` に直す。ループ条件の中の関数呼び出しは、反復の終わりに計算し直すフラグにする。
   - **構造体はフィールドごとの変数に分解する**（scalar replacement）。`p : Body` は `p_pos_x`, `p_pos_y`, … になり、構造体を返す関数は各フィールドを戻り値として返す。構造体の引数に書き込む関数は、書き込みうるフィールドを追加の戻り値として返し、呼び出し側がそれを受け取る。これで IR にも forward / reverse にも構造体が現れない。
     - 公開する導関数だけが、入口で構造体（とその接ベクトル・shadow）を分解し、出口で組み立て直すラッパーになる。
     - 内部で呼ぶ構造体付きの関数は、分解版 `__ad_flat_f` を必要なときだけ出力する。
   - **クロージャは呼び出し箇所ごとにインライン展開する**。定義時点のスコープを覚えておくので、後から同じ名前を宣言しても、捕捉した変数は変わらない。可変変数の捕捉は同じ変数を指すので、クロージャの中からの書き換えも反映される。クロージャ内の `return` は、そのクロージャ専用のフラグになる。
     - `xs.map(f)` / `mapi` / `fold(init=.., f)` / `each` / `eachi` / `Array::makei(n, f)` は、`f` をインラインしたループに直す。
     - **再帰するローカル関数**は、捕捉した変数を追加の引数にしたトップレベル関数 `__ad_lift_<外側>__<名前>` に持ち上げ（lambda lifting）、普通の再帰関数として微分する。
     - **関数を値として扱う**場合も、最終的にはすべて呼び出し箇所でのインライン展開になる。
       - 関数を受け取る・返すトップレベル関数（高階関数）は、ローカルなクロージャと同じく呼び出し箇所に展開する。クロージャを返す関数を呼ぶと、返されたクロージャ（とその捕捉変数）が手に入る。
       - 実行時に選ばれる関数（`if c { f } else { g }`、`match`、`fs[i]`）は「タグ（Int の変数）と候補のクロージャの組」になる。呼び出し箇所では `if tag == 0 { f を展開 } else if ..` に直す。
       - 関数の配列 `[f, g, h]` は IR の変数を持たず、候補のリストとしてだけ存在する。`fs[i](x)`、`fs.length()`、`for f in fs` に対応する。
       - トップレベル関数の名前（`sq`）を値として渡すと、`fn(a0) { sq(a0) }` 相当のクロージャになる。
   - **メソッド** `fn T::m(self : T, ..)` は普通の関数 `T::m` として扱い、`x.m(..)` は `x` の型から `T::m(x, ..)` に直す。
   - **enum** は構造体と同じく分解する。タグ（Int）と、全ヴァリアントのペイロードを 1 変数ずつ持つ。`match` はタグとペイロードの条件を並べた `if` の連鎖になる（ガード、ラベル付き引数、ネストしたパターンも可）。
   - **ジェネリック関数**は単相化する。使われた型の組み合わせごとに `__ad_mono_<f>_<型>` を作り、型引数を代入してから普通の関数として lowering する。`T::default()` / `Default::default()` などは具体的な型の値になる。
   - **入れ子の配列** `Array[Array[Double]]`: 行 `let r = m[i]` は MoonBit と同じく行への参照で、接ベクトル・随伴も shadow の同じ行を指す。行への代入（`m[i] = r`）はテープに古い行と古い随伴の行を積む。
   - **構造体の配列** `Array[P]` は、フィールドごとの配列（SoA）に分解する。`ps[i].x` は `ps_x[i]` になる。公開する導関数のラッパーが、入口で `Array[P]` をフィールド配列に射影し、出口で書き込まれたフィールドと勾配を要素に書き戻す。構造体のフィールドに配列を持たせることもできる（そのフィールドは配列への参照になる）。
   - forward / reverse はどちらも「IR の関数 → IR の関数」の変換で、最後に一度だけ MoonBit のコードへ印字する。生成した導関数も IR のまま覚えておくので、それをもう一度変換できる（下の「二階微分」）。
2. **forward**: Double の変数と配列すべてに接ベクトル `v__d` を持たせ、各代入の直前で接ベクトルを計算する。制御フローは元の関数の構造をそのまま使う。
3. **reverse**（Tapenade 風の store-all 方式）
   - forward sweep:
     - 上書きされうる変数（静的に 2 回以上代入されるか、ループ内で代入されるもの）は、上書き前の値を push する
     - 配列ストアは古い要素を push する
     - `if` は分岐ビットを、`while` は反復回数を push する
   - reverse sweep: 文を逆順にたどる。各文でテープから値を読んで代入前の状態に戻し、その状態で偏微分を評価して随伴変数 `v__b` に蓄積する。
   - 部分式の値は、reverse sweep 内で文ごとに必要な分だけ再計算する（CSE 付き）。
   - これにより、ループの中の値の書き換えや、ループ回数がデータに依存する場合（Newton 法など）も微分できる。
   - テープを減らす最適化を 3 つ入れている（下の「性能」を参照）。
     - **カウンタの逆算**: `Int` の `v = v ± 定数` はテープに積まず、reverse sweep で `v ∓ 定数` と逆算する。
     - **再計算**: ループ内で 1 回だけ代入される変数（ループ本体の `let` など）は、次の 2 条件を満たせばテープに積まない。満たす場合は、reverse sweep で最後の使用の直前に計算し直す。
       - 定義から最後の使用までの間に、入力のどれも書き換えられない
       - 入力に別の再計算変数を含むなら、そちらが先に計算し直される
     - **テープの読み出し**: `pop().unwrap()` ではなく、読み出し位置の変数を減らしながら添字で読む。テープは縮めない。
4. **関数呼び出し**: 微分対象の関数から別の微分対象の関数を呼ぶと、内部ヘルパ `__ad_fwd_g` / `__ad_rev_g` を、呼び出しグラフをたどって必要な分だけ生成する。再帰・相互再帰でも、ヘルパは 1 つずつしか作らない。
   - `__ad_fwd_g`: Double・Double 配列・構造体の引数をすべて `Dual` にし、`(値..., 接ベクトル...)` を返す。
   - `__ad_rev_g`: Double は `Active`、Double 配列と（Double フィールドがすべて `mut` の）構造体は `Duplicated`。戻り値ごとに seed を 1 つ取り、Double 引数の勾配を返す。
   - 属性の無い普通の関数も、Double を返さず配列・構造体を受け取らないもの（`Int` の添字計算など）は、そのまま呼べる。微分は流れない。

## 二階微分

生成された導関数を呼ぶ関数（ラッパー）に、もう一度属性を付ける。Enzyme / `std::autodiff` で導関数を入れ子にするのと同じ書き方。

```moonbit
#autodiff.reverse(grad_g, Active, Active, Active)
pub fn g(x : Double, y : Double) -> Double {
  x * x * y + @math.sin(x * y)
}

/// ∇g。forward モードで微分すると Hessian-vector product になる
#autodiff.forward(hvp_g, Dual, Dual, Dual)
pub fn grad_g_xy(x : Double, y : Double) -> (Double, Double) {
  let (_, gx, gy) = grad_g(x, y, 1.0)
  (gx, gy)
}
// 生成: hvp_g(x, vx, y, vy) -> (gx, gy, (Hv)x, (Hv)y)
```

ラッパーは導関数より前に書いてもよい。変換器が依存順に処理する。

構造体・enum・構造体の配列を引数や戻り値に持つ導関数も、もう一度微分できる（`examples/second_order.mbt`）。公開される導関数は構造体を受け取るラッパーなので、微分対象のコードから呼ぶときは、それを分解済みの形 `__ad_flat_<名前>` に戻したものを呼ぶ。

- 構造体の引数・戻り値は、フィールドごとの引数・戻り値になる
- shadow のように書き込まれる構造体の引数は、書き込みうるフィールドを追加の戻り値として返す
- 構造体の配列はフィールド配列をそのまま共有するので、出口での書き戻しは不要になる

| 組み合わせ | 例 (`examples/nested.mbt`) | 用途 |
|---|---|---|
| forward-over-reverse | `hvp_g`, `hvp_rosen` (配列版。勾配を書き込む Unit 関数をラップ) | Hessian-vector product。おすすめ |
| reverse-over-forward | `hvp_rosen_rev` (方向微分 ∇f·v の勾配) | Hessian-vector product |
| forward-over-forward | `d2k` (k'' を求める) | 1 変数の高階微分 |
| reverse-over-reverse | `hess_row_x` (Hessian の 1 行) | 内側の reverse がテープを使わない場合だけ可 |

forward-over-reverse では、テープ（`__sd`）にも接ベクトルのテープ（`__sd__d`）が付く。ループを含む reverse の勾配も、そのまま微分できる。

reverse-over-reverse で内側がテープを使う場合は、エラーにする。テープへの push を巻き戻す仕組みが無いため。代わりに forward-over-reverse を使う。

## サポートしている範囲

- 型
  - `Double`, `Int`, `Bool`, `Array[Double]`, `FixedArray[Double]`（Int の値・配列は微分対象外として扱う）
  - 入れ子の配列 `Array[Array[Double]]`（何段でも）
  - 構造体: 引数・ローカル変数・戻り値・入れ子の構造体。フィールドは Double / Int / Bool / 構造体 / 配列
  - 構造体の配列 `Array[P]`: 引数（`Duplicated` / `Active` / `Dual`）、ローカル（配列リテラル・`Array::make`）、`ps[i].x` の読み書き、`for p in ps`
  - ユーザ定義 enum（ペイロード付き・ラベル付きも可）: 引数・ローカル・戻り値・構造体のフィールド。`Active` の勾配は同じ enum の値で返る
  - 関数型 `(Double) -> Double` など: 高階関数の引数・戻り値、ローカル変数、関数の配列
    - リテラル `P::{ a: e, .. }`、`{ a: e, .. }`、`{ ..p, a: e }`、フィールドの読み書き `p.q.a += e`、構造体を値とする `if` / ブロック
    - 引数の構造体への書き込みも可（呼び出し元に反映される）。reverse の `Duplicated` では、配列と同じく shadow は入口で seed、出口で勾配になる
    - `Duplicated` にするには、Double のフィールドが書き込み可能（`mut` か、`mut` なフィールドの中）である必要がある。勾配を shadow に蓄積するため
    - forward では接ベクトル用の構造体 `p__d` を取り、構造体の戻り値は `(値, 接ベクトル)` の構造体の組で返す。reverse では構造体の seed `__seed : P` を取る
- 戻り値: `Double` / `Int` / `Bool` / 構造体、それらのタプル、`Unit`
- 文
  - `let` / `let mut`、`let (a, _, b) = f(...)`、`let (u, v) = (e1, e2)`
  - `=`、`+=` などの複合代入、`a[i] = e`
  - `if`（文・式の両方、`else if`）、`guard c else { ... }`
  - `while`、`for i in a..<b`、`for i in a..<=b`（旧 `..=` も可）、C 形式の `for`、`for x in xs`、`for i, x in xs`
  - `break`、`continue`、`return`（途中・ネストしたループの中からでも可）
- 式: `&&` / `||`（短絡評価）、ブロック式、配列リテラル `[a, b, c]`、`xs.copy()`、`Array::make(n, v)` / `FixedArray::make(n, v)`（ループの中でも可。初期値が active でもよい）
- トップレベルの `const` / `let`（Double・Int・Double 配列）。読むだけ（微分対象外）
- 関数呼び出し: 微分対象同士の呼び出し、再帰・相互再帰、属性の無い Int / Bool の helper
  - 配列引数に書き込む関数も、reverse モードから呼べる（呼び出しの前後で書き込まれる配列のスナップショットを取る）
- メソッド: `fn T::m(self : T, ..)` の定義と `x.m(..)` の呼び出し。属性を付けたメソッドの導関数は `T::d_m` というメソッドになる
- `match`: enum・Int・Bool・タプル・構造体のパターン、範囲 `0..<3`、or パターン `A | B`、`p as x`、ガード `if`、ワイルドカード、`match` を値として使う式
- ジェネリック関数 `fn[T : Add + Mul] f(..)`: 使われた型ごとに単相化。属性を付ける場合は型引数を文字列で渡す（`#autodiff.reverse(d_f, Active, Active, "T=Vec2")`、省略した型引数は `Double`）
- クロージャ: `fn(x) { .. }`、`fn(x : Double) -> Double { .. }`、`x => e`、`(a, b) => e`、ローカルな `fn g(..) { .. }`
  - 外側の変数の捕捉と書き換え、途中の `return`、クロージャを受け取るクロージャ、再帰するローカル関数
  - `xs.map(f)` / `xs.mapi(f)` / `xs.fold(init=e, f)` / `xs.each(f)` / `xs.eachi(f)` / `Array::makei(n, f)`
  - 関数を値として: 関数を受け取る・返すトップレベル関数、`let g = if c { f } else { h }`、`match` で選ぶ関数、関数の配列と `fs[i](x)` / `for f in fs`、トップレベル関数の名前を値として渡す
- 組み込み関数
  - `@math` の `sin cos tan asin acos atan sinh cosh tanh asinh acosh atanh exp expm1 ln ln_1p log2 log10 cbrt pow atan2 hypot floor ceil round trunc minimum maximum`、`@math.PI`
  - `@cmp.minimum` / `@cmp.maximum`
  - `x.sqrt()`、`x.abs()`、`x.pow(y)`、`x.min(y)`、`x.max(y)`、`x.signum()`、`x.floor()` などのメソッド形式、`Double::sqrt(x)` などの関数形式
  - `i.to_double()`、`x.to_int()`、`Double::from_int`、`a.length()`

## 制限

- 対応していないもの
  - タプルの一般的な使い方（戻り値・`let (..) = ...`・`match` のパターンだけ対応）
  - 値付きの `break`、ラベル付きループ、`loop`、Option / Result、trait object
  - 関数値の制限
    - 微分する関数そのものの引数・戻り値に関数型を使うこと（その関数を呼ぶ側を微分する）
    - 実行時に選ばれた関数（`if` / `match` / `fs[i]` の結果）が、さらに関数を返す場合
    - 構造体のフィールドに関数を持つこと、関数の配列を書き換えること
  - 再帰するローカル関数から、別のローカル関数を使うこと・捕捉した変数に代入すること（トップレベル関数にする・引数と戻り値で渡す）
  - 構造体の戻り値に配列フィールドを持たせること（引数の構造体の配列フィールドに書き込む形にする）
  - 構造体の配列を「戻り値として」返す導関数を、微分対象のコードから呼ぶこと（`Active` な構造体の配列の勾配がこれに当たる。`Duplicated` にすれば呼べる）
  - 配列のエイリアス（`let ys = xs` のような共有。`xs.copy()` は可）
  - グローバル変数への代入
- 構造体の別名は近似している。`let q = p` は同じフィールドを共有するが、`let mut q = p` はコピーになる。追跡できない別名（クロージャの引数など）を通じて引数の構造体に書き込むと、エラーにする。
- 構造体の配列の要素を `let p = ps[i]` で取り出すとコピーになる。それを通じた書き込みはエラーにする（`ps[i].x = ..` と書く）。
- 型推論は簡易的なので、整数リテラルは文脈から Double か Int かを決める。
- reverse モードで配列引数に書き込む関数を呼ぶと、書き込まれる配列を呼び出しのたびに丸ごとコピーしてテープに積む。大きな配列を何度も書き換えるループでは重くなる。
- 関数値の呼び出しはすべてインライン展開なので、同じ関数値を多くの箇所で呼ぶとコードが大きくなる。実行時に選ばれる関数は、候補の数だけ展開される。
- テープは関数ごとに `Array` を使う。checkpointing や activity analysis はしていない。そのため、定数にも随伴変数を割り当てる。
- ループ内の Double の累積（`s = s + ...`）は、浮動小数点では逆算できないので毎反復テープに積む（1 反復 8 バイト）。
- 二階微分のラッパーは、呼び出す導関数と同じファイルに書く。変換器はファイル単位で動くため。
- reverse-over-reverse は、内側の reverse がテープを使う場合はできない（上の「二階微分」を参照）。

## 結果

`examples` で 25 件のテストがすべて通る。

- `f`: forward と reverse の値・勾配が有限差分と一致する。seed は線形にスケールする。
- `rosenbrock`: 配列の勾配が有限差分と一致し、最小点では勾配が 0 になる。forward の JVP は ⟨grad, dir⟩ と一致する。
- `my_sqrt`: Newton 法 30 反復を通して微分すると、`0.5/√a` に一致する（forward・reverse とも）。
- `piecewise`: `if` 式の両方の分岐で正しい。
- `logreg_loss`: `#autodiff.differentiable` な `sigmoid` を経由した勾配（reverse）と、b 方向の微分（forward）が一致する。この勾配で勾配降下すると loss が下がる。
- `axpy_sq`: Unit を返す in-place 関数で、出力配列の shadow を seed にした reverse と、forward が正しい。
- `smooth`: 局所配列・C 形式のループ・各種の組み込み関数を組み合わせても、有限差分と一致する。
- `edge`: FixedArray と `..<=`、反復回数が引数で決まる `while`（0 回を含む）、`else if` の連鎖、ブロック式、末尾の `return`、2 段の differentiable 呼び出しで、forward・reverse とも有限差分と一致する。
- `nested`（二階微分）
  - `hvp_g` の H·v、`hess_row_x` の Hessian の行が、解析解と一致する。
  - `d2k` が k'' = 2eˣcos x に一致する。
  - Rosenbrock (5 次元) の H·v が、forward-over-reverse・reverse-over-forward とも、勾配の中心差分と一致する。
- `syntax`（構文の網羅）: 次の関数すべてで、forward・reverse とも有限差分と一致する。
  - `search`: `for x in xs` / `for i, x in xs`、`continue`、`break`、`guard`、途中の `return`、`max`
  - `shrink`: `xs.copy()`、関数を呼ぶループ条件と `&&`（データ依存の反復回数）
  - `conv`: 配列リテラル、ループの中での配列確保（初期値が active）、グローバル配列、`@math.PI`
  - `first_big`: 二重ループの中からの `return`
  - `power` / `odd_part`: 再帰と相互再帰
  - `model`: 構造体引数（`Duplicated` / `Dual`）、タプルの `let`、`min` / `@cmp.maximum` / `signum`、`floor().to_int()`、属性の無い Int helper
- `structs`（構造体の値）: forward・reverse とも有限差分と一致する。
  - `simulate`: 入れ子の構造体 `Body { pos : Vec2, .. }` の引数、ループ内で再代入される構造体のローカル変数、構造体を返す `vadd` / `vscale`
  - `polar`: 構造体を返す関数（forward は値と接ベクトルの `Vec2`、reverse は `Vec2` の seed）
  - `step`: 引数の構造体の入れ子のフィールドと部分構造体への書き込み。primal の副作用と、shadow の「seed → 勾配」の置き換えを確かめる
  - `mixed`: ローカル構造体に書き込む callee、構造体を値とする `if`、`{ ..w, y: e }`
- `closures`（クロージャ）: forward・reverse とも有限差分と一致する。
  - `poly`: lambda とアロー関数、捕捉（後から同名を宣言しても元の変数を見る）、`map` / `fold` / `eachi`、捕捉した変数の書き換え
  - `softmax_dot`: `fold` による最大値、`map`、`Array::makei` で書いた安定な softmax
  - `soft_clip`: 途中で `return` するローカル関数、クロージャを受け取るクロージャ

生成コードの例は `examples/funcs.g.mbt`、または `adgen/adgen_test.mbt` のスナップショットを参照。

### fuzz（差分テスト）

`fuzz/gen.py` は、ランダムな関数 `fN(x, y, xs)` を生成する。中身は次の要素の組み合わせ。

- `let` / `let mut` / 複合代入
- `for`（`..<` と `..<=`）、反復回数 0〜3 の `while`
- `if` 文と `if` 式、ブロック式
- 配列の読み書きと局所配列
- 末尾の `return`
- `#autodiff.differentiable` な helper の呼び出し
- 13 種類の数学関数

各関数で次の 3 点を確かめる。

- reverse の勾配 6 成分が、中心差分と相対誤差 1e-4 以内で一致する
- reverse を呼んだ後も、`Const` 扱いでない入力配列が元の値のままである
- forward の JVP が ⟨勾配, 方向⟩ と一致する

`ext` を付けると、さらに次の構文も混ぜる（`full` はその上にクロージャと構造体も混ぜる）。

- `continue` / `break`、`if .. { return e }`、`guard`
- `for x in xs` / `for i, x in xs`
- 配列リテラル、`xs.copy()`、ループの中の `Array::make`
- `max` / `min` / `@cmp.minimum` / `abs`、グローバルの `const` / `let` 配列、`@math.PI`
- `full` のみ
  - クロージャ: `fn(t : Double) { .. }` / `(t : Double) => ..` / `fn(t : Double) -> Double { .. }`、型注釈の無い `t => ..` / `(acc, t) => ..`（`map` / `fold` の引数として）、途中で `return` するローカル `fn`、`xs.map` / `xs.fold` / `xs.eachi`（捕捉した変数の書き換えを含む）
  - 構造体: リテラル、`{ ..s, b: e }`、構造体を返す関数、フィールドの読み書き、引数の構造体に書き込む関数
  - 関数値: 高階関数 `hof_apply(f, x)`、クロージャを返す `hof_scale(k)` / `hof_compose(f, g)`、`if` / `match` で選ぶ関数、関数の配列と `fs[i](e)` / `for fe in fs`、トップレベル関数の名前 `fn_sq` を値として渡す

結果:

- 関数値を加えた `full` で、seed 1〜30 で各 100 件、計 3,000 関数がすべて通る。同じ変換器で、オプションなしと `ext` も seed 1〜10 で各 100 件すべて通る。
  - fuzz で見つかった変換器のバグは 1 件。クロージャを返す関数の結果（`hof_compose(..)` が返すクロージャ）の戻り値の型を、クロージャ自身のスコープではなく呼び出し側のスコープで推論していたため、`Double` の値が `Int` の変数に入っていた。修正した。
- 関数値を加える前の `full` でも、seed 1〜59 で各 100 件、計 5,900 関数がすべて通る。
  - fuzz で見つかった変換器のバグは 1 件。ブロックの末尾に置いた `xs.eachi(..)` が文として扱われずエラーになっていたので、修正した。
  - 残りは fuzz 側の問題だった。型注釈の無いクロージャ引数を MoonBit が推論できないことがあるので、注釈を付けた。また、値が 10¹² 程度になる関数では有限差分そのものが丸めで 0 になるので、許容誤差に丸め誤差（≈ eps·|f| / h）を加えた。
- `ext` 付きでも、seed 1〜59 で各 100 件、計 5,900 関数がすべて通る。fuzz で見つかった不一致は 1 件で、`guard` の境界がちょうど評価点に乗っていた（微分不可能な点での有限差分）。fuzz 側の定数を変えて回避した。
- seed 1〜59 で各 100 件、計 5,900 関数がすべて通る。最適化を入れた版と、二階微分のために変換を IR → IR に作り直した最終版の両方で確かめた。
- 不一致は 2 件あった。
  - 1 件は数値微分側の誤差だった。`sin` の中身が約 10⁴ の関数で、解析解と AD は一致していた。チェック側は h=1e-8 でも測り直すようにした。
  - もう 1 件は、下記の再計算最適化を入れたときのバグだった。入力に別の再計算変数を含む場合の条件が漏れていた。修正後はすべて通る。

### 性能

`bench/` で計測した。対象は native の release ビルド、ms/call。RSS はプロセス全体のピークで、入力配列と勾配配列も含む。

| 関数 | n | primal | forward | reverse（最適化前） | reverse（最適化後） | RSS 前→後 |
|---|---|---|---|---|---|---|
| `rosen`（Rosenbrock） | 10⁶ | 2.9 | 3.7 | 40.5（14×） | 7.6（2.6×） | 80→40 MB |
| `rosen` | 10⁷ | 85.7 | – | 543（6.3×） | 210（2.4×） | 535→423 MB |
| `layer`（n×n 行列・ベクトル積 + tanh） | 1000 | 1.1 | – | 12.4（11×） | 4.4（4×） | 39→33 MB |
| `layer` | 3000 | 40.0 | – | 240（6×） | 144（3.6×） | 396→331 MB |

最適化後の reverse は primal の 2.4〜4 倍で、reverse モードの理論的な目安の範囲に入った。最適化前のコストの内訳は次のとおり。

- `pop().unwrap()` の Option 経由の読み出し: 約 2 倍
- ループ内の `let` の保存: さらに約 2 倍

`layer` のテープは、内側ループの累積 `z` が支配的で、1 反復 8 バイトかかる。

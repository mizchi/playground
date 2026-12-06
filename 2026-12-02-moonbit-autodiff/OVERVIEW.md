# MoonBit のソース変換型自動微分: 概要と再現手順

細かい仕様・内部実装・計測値は [README.md](README.md) にある。このファイルは、何を作ったか、なぜこの方式か、どう再現するかをまとめる。

## 一言で

Rust の `std::autodiff`（Enzyme）のように、関数に属性を付けるだけで導関数のコードが生成される仕組みを、MoonBit で作った。

```moonbit
#autodiff.reverse(d_f, Active, Active, Active)
#autodiff.forward(t_f, Dual, Const, Dual)
pub fn f(x : Double, y : Double) -> Double {
  x * x * y + @math.sin(x * y)
}
// ビルド前に自動生成される:
//   pub fn d_f(x, y, __seed) -> (f, ∂f/∂x, ∂f/∂y)   // reverse モード
//   pub fn t_f(x, x__d, y)   -> (f, ∂f/∂x · x__d)    // forward モード
```

## 背景

- 既存の MoonBit 製ライブラリ（MoonGrad、moonxi-net など）は、どれも実行時に計算グラフ（テープ）を作る方式で、PyTorch の autograd に近い。
- コンパイル時に導関数のコードを作る「ソース変換型」は無かった。
  - ソース変換型では、生成された導関数が普通の MoonBit コードとしてコンパイル・最適化される。
  - 実行時のグラフ構築や動的ディスパッチが要らない。

## 仕組み

```
model.mbt ──(moon の pre-build)──> adgen ──> model.g.mbt ──> 普通にコンパイル
```

`adgen` は MoonBit で書いた変換器で、次の 4 段階で動く。

1. **パース**: MoonBit のサブセットを読み、`#autodiff.*` 属性と関数本体を取り出す。
2. **lowering**: 高水準の構文を、単純な IR（代入・配列ストア・`if`・`while`・関数呼び出し）に落とす。
   - `break` / `continue` / 途中の `return` → Bool のフラグ
   - 構造体・enum → フィールドごとの変数（scalar replacement）
   - 構造体の配列 → フィールドごとの配列
   - クロージャ・高階関数 → 呼び出し箇所でインライン展開
   - ジェネリクス → 使われた型ごとに単相化
   - 再帰するクロージャ → トップレベル関数に持ち上げ（lambda lifting）
3. **微分**（IR → IR の変換）
   - forward: 各変数に接ベクトルを持たせる。
   - reverse: 上書きされる値・分岐・ループ回数をテープに積み、逆順にたどって勾配を蓄積する（Tapenade 風の store-all 方式）。
4. **印字**: IR を MoonBit のコードとして書き出す。公開する導関数は、構造体を分解・組み立て直すラッパーで包む。

微分の結果も IR として残すので、それをもう一度微分できる。これで二階微分（Hessian-vector product など）が得られる。

## なぜ MoonBit の構文を自前でパースしているのか

一言で言うと、MoonBit でソースを変換する手段が「外部ツールでソースのテキストを読む」以外に無かったから。

1. **proc macro もコンパイラプラグインも無い**
   - Rust では、マクロや Enzyme（LLVM のプラグイン）がコンパイラの中で関数本体を受け取れる。MoonBit にはそれに当たる仕組みが無い。
   - 使えたのは次の 2 つだけ。
     - **名前空間付きの属性** `#autodiff.xxx(...)`: コンパイラは未知の名前空間付き属性を警告なしで無視する。目印として書いておける。
     - **`moon.pkg` の `rule` / `dev_build`（pre-build）**: `moon check/build/test` の前に任意のコマンドを走らせ、ファイルを生成できる。
   - つまり変換器が受け取れるのはソースファイルのテキストだけで、属性も関数本体も自分で読むしかない。
2. **ソース変換には関数本体の構造が要る**
   - 実行時にテープを作る方式なら、`Dual` 型と演算子オーバーロードだけで済み、パースは要らない。ただし、それは既存ライブラリと同じ方式で、実行時のコストがかかる。
   - 「属性を付けると導関数が生える」には、`if` やループ、代入を構文として理解し、書き換える必要がある。
3. **型の情報も自分で持つ必要がある**
   - 微分には「この変数は Double か Int か」「この構造体のフィールドは何か」が要る。
   - コンパイラの型付き AST を取り出す公開 API は見当たらなかったので、変換器が簡易的な型推論も持っている。
   - 公式のパーサをライブラリとして使えるかどうかは詳しく調べていない。使えたとしても、型の部分は別に必要になる。

この方式には代償がある。

- 読めるのは MoonBit のサブセットだけで、範囲外の構文はエラーになる（属性の無い関数は本体を読まずに飛ばす）。
- 型推論が簡易的なので、整数リテラルを Double として扱うか Int として扱うかは文脈から決める。
- 変換はファイル単位。

将来、型付き AST を扱えるマクロやコンパイラフックが MoonBit に入れば、パーサと型推論をそちらに置き換えられる。lowering 以降（IR と微分変換）はそのまま使える設計にしてある。

## 何ができるか

- **モード**: forward / reverse。アクティビティは Rust と同じ並び（`Const` / `Dual` / `DualOnly` / `Active` / `ActiveOnly` / `Duplicated`）。
- **二階微分**
  - forward-over-reverse、reverse-over-forward、forward-over-forward
  - 構造体・enum・構造体の配列を受け取る導関数も、もう一度微分できる
- **型**
  - `Double` / `Int` / `Bool`
  - 配列（入れ子も可）
  - 構造体（入れ子、配列フィールドも可）、構造体の配列
  - enum、関数型
- **制御フロー**
  - `if` / `match` / `while` / `for` / `for .. in`
  - `break` / `continue` / 途中の `return` / `guard`
  - ループ回数がデータで決まる処理（Newton 法など）も微分できる
- **関数**
  - 微分対象どうしの呼び出し、再帰・相互再帰
  - メソッド、ジェネリクス
  - クロージャ（再帰するもの、値として渡す・返すものも含む）、`map` / `fold` など
- **性能**: 最適化後の reverse は primal の 2.4〜4 倍。例えば Rosenbrock（n=10⁶）で約 2.6 倍。

## 検証

| 対象 | 内容 | 結果 |
|---|---|---|
| `examples/` | 機能ごとの例（14 ファイル）を有限差分・解析解と照合 | 46 件すべて通過 |
| `adgen/` | 変換器のスナップショット・エラー系・出力形のテスト | 16 件すべて通過 |
| `fuzz/` | ランダムに生成した関数を、forward / reverse の両方で有限差分と照合 | 関数値を含む `full` モードで 3,000 件、通常と `ext` で各 1,000 件、すべて通過（それ以前の版で各モード 5,900 件も通過） |

## 制限（主なもの）

- Option / Result、`loop`、値付きの `break`、タプルの一般的な使い方には対応していない。
- 微分する関数そのものの引数・戻り値に関数型は使えない（その関数を呼ぶ側を微分する）。
- 内側の reverse がテープを使う場合、reverse-over-reverse はエラーにする（forward-over-reverse を使う）。
- 関数値の呼び出しはインライン展開なので、多用するとコードが大きくなる。

一覧は [README.md の「制限」](README.md#制限) にある。

## 再現手順

### 1. 環境

確認した環境:

- Linux x86_64
- moon 0.1.20261126、moonc v1.0.0-rc1
- C コンパイラ（`cc`）: native ターゲットのビルドに使う

MoonBit のツールチェインを入れる。

```bash
curl -fsSL https://cli.moonbitlang.com/install/unix.sh | bash
```

```bash
export PATH="$HOME/.moon/bin:$PATH"
```

```bash
moon version --all
```

### 2. 取得

```bash
git clone https://github.com/mizchi/playground.git
```

```bash
cd playground/2026-12-02-moonbit-autodiff
```

以降のコマンドは、すべてこのディレクトリから実行する。

### 3. 変換器のテスト

```bash
(cd adgen && moon test)
```

期待する出力: `Total tests: 16, passed: 16, failed: 0.`

### 4. 例のテスト（導関数の生成 → 有限差分との照合）

```bash
(cd examples && moon test)
```

期待する出力: `Total tests: 46, passed: 46, failed: 0.`

生成物 `examples/*.g.mbt` はコミット済み。生成から再現するには、それを消してから実行する。pre-build が `adgen` を走らせ、14 個の `*.g.mbt` を作り直す。

```bash
(cd examples && rm -f *.g.mbt && moon test)
```

pre-build は入力ファイルの変更しか見ない。`adgen` を書き換えたときも、同じように `*.g.mbt` を消してから実行する。

### 5. fuzz（ランダムな関数での差分テスト）

`fuzz/run.sh <seed> <件数> [ext|full]` の形で実行する。生成物は `fuzz/work/` に出る（`FUZZ_WORK` で変えられる）。

```bash
sh fuzz/run.sh 1 100
```

```bash
sh fuzz/run.sh 1 100 ext
```

```bash
sh fuzz/run.sh 1 100 full
```

期待する出力: どれも `Total tests: 100, passed: 100, failed: 0.`

### 6. ベンチマーク（任意）

```bash
cd bench && moon build --target native --release && python3 measure.py _build/native/release/build/adgen_bench.exe
```

### 7. 自分のパッケージで使う

`examples/` と同じ形のモジュールを、`adgen/` の隣に作る。例として `mypkg/` を作る。`adgen.sh` は `../adgen` を参照するので、別の場所に置く場合はその中のパスを書き換える。

```bash
mkdir mypkg && cp examples/adgen.sh mypkg/
```

`mypkg/moon.mod`:

```
name = "me/mypkg"

version = "0.1.0"

preferred_target = "native"
```

`mypkg/moon.pkg`:

```
import {
  "moonbitlang/core/math",
}

rule(name: "autodiff", command: "./adgen.sh $input $output")

dev_build(rule: "autodiff", input: "model.mbt", output: "model.g.mbt")
```

`mypkg/model.mbt`:

```moonbit
///|
#autodiff.reverse(d_f, Active, Active, Active)
#autodiff.forward(t_f, Dual, Const, Dual)
pub fn f(x : Double, y : Double) -> Double {
  x * x * y + @math.sin(x * y)
}
```

`mypkg/model_wbtest.mbt`:

```moonbit
///|
test "gradient" {
  let (_, gx, gy) = d_f(0.7, 1.3, 1.0)
  let h = 1.0e-6
  let fdx = (f(0.7 + h, 1.3) - f(0.7 - h, 1.3)) / (2.0 * h)
  let fdy = (f(0.7, 1.3 + h) - f(0.7, 1.3 - h)) / (2.0 * h)
  assert_true((gx - fdx).abs() < 1.0e-6)
  assert_true((gy - fdy).abs() < 1.0e-6)
  let (_, dx) = t_f(0.7, 1.0, 1.3)
  assert_true((dx - gx).abs() < 1.0e-12)
}
```

```bash
cd mypkg && moon test
```

期待する出力: `Total tests: 1, passed: 1, failed: 0.` テストの前に `model.g.mbt` が生成され、`d_f` と `t_f` が定義される。

変換器だけを直接実行することもできる。

```bash
moon -C adgen run --target native cmd/main -- path/to/model.mbt path/to/model.g.mbt
```

## ディレクトリ

```
adgen/      変換器（パーサ・lowering・forward / reverse・印字）
examples/   利用例と有限差分テスト（pre-build で *.g.mbt を生成）
fuzz/       ランダムな関数による差分テスト
bench/      reverse モードの速度とメモリの計測
README.md   仕様・内部実装・計測結果の詳細
OVERVIEW.md このファイル
```

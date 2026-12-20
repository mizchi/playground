# ベンチマーク: Lean 直接・inlean・Verus・MoonBit・手書き Rust

## 目的

同じ題材を 5 通りで書いて、速さと証明の手間を比べる。

| 実装 | 中身 |
|---|---|
| `lean-native` | `lean/Bench.lean` を Lean 4.36.0 でそのままコンパイルしたもの (`lake build`) |
| `inlean` | 同じ `lean/Bench.lean` を [inlean](https://docs.rs/inlean/latest/inlean/) 0.2.1 の `inlean::lean_file!` で Rust に変換したもの |
| `verus` | 同じアルゴリズムを [Verus](https://github.com/verus-lang/verus) で書き、仕様と証明を付けたもの (`verus/bench.rs`) |
| `moonbit` | 同じアルゴリズムを MoonBit で書き、`moon prove` で証明を付けたもの (`moonbit/`)。ネイティブ出力 (C 経由) |
| `rust-hand` | 同じアルゴリズムを、手で普通の Rust に書いたもの (基準) |

問いは 3 つある。

- inlean で Lean を Rust に変換すると、「Lean の出力は遅い」が解決するか。
- Verus で証明を付けた Rust は、手書きの Rust と同じ速さか。証明にどれくらい手間がかかるか。
- MoonBit prove はどこまで証明でき、どれくらい速いか (まとめは [../MOONBIT.md](../MOONBIT.md))。

## 題材

すべての関数は仕事を最後までして、検算用の値を 1 つ返す。計測側との境界を越えるのは 1 回だけにしている。

| 題材 | 内容 | 見たいもの |
|---|---|---|
| collatz | 1〜100 万の Collatz の手数の合計。64 ビット整数だけを使う | スカラーだけのコード |
| sieve | 1000 万までのエラトステネスのふるい (Lean は `Array Bool`、Rust は `Vec<bool>`) | 配列の破壊的更新 |
| sieve-bytes | 同じふるいを Lean の `ByteArray` で書いたもの | 要素を詰めた配列 |
| sieve-vec | 同じふるいを inlean の `Vec UInt8` (Rust の `Vec`) で書いたもの。inlean のみ | Rust のコレクションを Lean から使う |
| tree | 深さ 20 の二分木を作って合計し、捨てる。10 回 | ヒープ上の小さなオブジェクト |
| search | 100 万要素の配列に 300 万回の二分探索 | 配列の読み出し |
| search-vec | 同じ探索を inlean の `Vec UInt64` で書いたもの。inlean のみ | 箱に入れない配列 |
| sort | 100 万個の乱数を、Lean の `Array.qsort` と同じ手順の quicksort で整列 | クロージャと多相 (Lean)、in-place 更新 |
| sort-std | Rust の `sort_unstable`。rust-hand のみ | 参考 |
| collatz-u64 | collatz を、他の実装と同じ `UInt64` で書いた MoonBit 版。証明なし。moonbit のみ | 証明のための型の変更 (`Int64`) が速さに効くか |

## 各実装が証明していること

| | Lean (lean-native と inlean で共通) | Verus | MoonBit |
|---|---|---|---|
| 停止性 | collatz の 2 つの関数 (`termination_by` と手で書いた証明)。そのほかは構造的再帰か、`for` で自明 | すべてのループと再帰 (`decreases`) | 契約を付けた関数のループと再帰 (ループの尺度は自動、再帰は `proof_decrease`)。木の再帰は検査していない |
| 桁あふれ | 中点 `lo + (hi - lo) / 2` が `lo` 以上 `hi` 以下であることを `grind` で証明。ほかの `UInt64` の演算は剰余算として定義されているので、証明の対象にならない | **すべての算術が桁あふれしないこと** (既定で必須)。wrap させたいところは `wrapping_*` と明示した。collatz では、和が `1000 * n` 以下であることまで証明した | 証明の対象外 (整数を数学の整数として扱う)。collatz の和が `1000 * n` 以下であることは証明したが、32 ビットに収まることは示していない |
| 添字 | `a[i]!` は範囲外なら既定値を返すので、証明の対象にならない | すべての添字が範囲内であること (既定で必須) | 契約を付けた関数の中の添字 (既定で必須) |
| 関数の正しさ | なし | 二分探索の結果が lower bound であること (左はすべて `key` より小さく、右はすべて `key` 以上)。quicksort の結果が整列していて、元の列の並べ替え (多重集合が同じ) であること | 二分探索の結果が lower bound であること。作った配列が整列していること |
| 証明していないこと | ふるいの結果、ソートの結果、木の合計 | ふるいが素数を数えること、木の合計の値 | ソートの結果 (仕様に書けない)、木、`search_bench` (型変換を証明の中で使えない)、`xorshift` (ビット演算。契約を仮定にした) |

Verus の `main` と計測部分は `verus!` の外にあり、検証しない。MoonBit の計測部分 (`moonbit/main/`) も、`moon prove` を有効にしていないパッケージなので検証しない。題材の関数の事前条件 (`n` の範囲など) も、`main` から呼ぶ所では確かめていない。

## 動かし方

Lean 4.36.0 (elan) と Rust 1.88 以上が要る。

```bash
elan toolchain install leanprover/lean4:v4.36.0
```

```bash
./run.sh        # ビルドして走らせ、results.md に表を書く
```

```bash
./run.sh 2      # 問題の大きさを 2 倍にする
```

Verus は、環境変数 `VERUS` が `verus` の実行ファイルを指していれば使う。指していなければ飛ばす。Z3 は `PATH` に置くか、`VERUS_Z3_PATH` で指す。

```bash
VERUS=/path/to/verus VERUS_Z3_PATH=/path/to/z3 ./run.sh
```

MoonBit は、環境変数 `MOON` が `moon` を指していれば使う。指していなければ `PATH` の `moon` を使い、それも無ければ飛ばす。証明は `moonbit/` で `moon prove kernels` を実行する。ソルバ (Z3 など) が `PATH` に無ければ、`Z3PATH` で指す。

```bash
cd moonbit && Z3PATH=/path/to/z3 moon prove kernels
```

今回は moon 0.1.20261207 (moonc v1.0.0-rc2+ca74ebe6d) を使った。

この環境では github.com のリリースをダウンロードできなかったので、Verus をソースからビルドした (2026-12-20 の main、`7c69201`)。手順は次のとおり。

- Rust 1.100.1: `rust-toolchain.toml` が指定している。`rustup toolchain install` で入れる。
- Z3 4.16.0: PyPI の `z3-solver==4.16.0.0` に入っている `z3` を `source/z3` に置く。
- ビルド: `cargo install cargo-make` のあと、`source/` で `cargo make build` を実行する。vstd の検証を含めて約 7 分かかった。

## 結果

計測条件:

- 4 コアの共有 VM (Intel Xeon 2.30GHz)
- Rust 1.97 (`--release`, `codegen-units = 1`)
- Verus は検証後に rustc 1.100.1 で `-C opt-level=3 -C codegen-units=1` を付けてコンパイルした
- Lean 4.36.0 (`lake build` の既定)

計測の方法:

- 各題材を 10 回呼んだうちの最速値を取った。
- `run.sh` を 6 回走らせた (Verus を入れる前に 3 回、入れた後に 3 回。Verus の列は後の 3 回だけ)。MoonBit の列は、MoonBit を入れた後にさらに 3 回走らせたときのもの。
- 表には、rust-hand との時間の比の幅を示す。
- 共有 VM なので、同じ題材でも回によって最大 2 倍ほどぶれた。
- 結果の値は、すべての実装で一致した。

| 題材 | lean-native | inlean | verus | moonbit | rust-hand (ms) |
|---|---:|---:|---:|---:|---:|
| collatz | 1.0〜1.1x | 1.0〜1.1x | 1.0〜1.1x | 1.4x | 138〜149 |
| collatz-u64 | — | — | — | 1.3〜1.4x | (collatz と比べた) |
| sieve | 3.5〜6.6x | 4.7〜7.3x | 0.9x | 1.4〜1.9x | 30〜56 |
| sieve-bytes | 1.3〜2.6x | 1.9〜3.6x | — | — | (sieve と比べた) |
| sieve-vec | — | 6.2〜11.4x | — | — | (sieve と比べた) |
| tree | 0.4〜0.5x | 0.5〜0.6x | 0.9〜1.0x | 0.5〜0.7x | 409〜580 |
| search | 1.9〜2.7x | 2.7〜4.0x | 0.9〜1.1x | 0.9x | 497〜636 |
| search-vec | — | 1.2〜1.6x | — | — | (search と比べた) |
| sort | 2.5〜2.8x | 3.2〜3.9x | 1.0x | 1.1〜1.2x | 75〜79 |
| sort-std | — | — | — | — | 0.2x (16〜19 ms) |

最後に 1 回走らせたときの生の表は [results.md](results.md) にある。

### 証明の手間 (Verus)

行数は `verus/count_lines.py` で数えた。数え方はおおまかで、次の行を「仕様と証明」に入れている。

- `requires` / `ensures` / `invariant` / `decreases` の句
- `spec fn` / `proof fn`、`proof { }`、`assert`
- `let ghost` と、`Ghost(..)` の引数

| 版 | 実行されるコード | 仕様と証明 | うち sort の部分 (実行 / 仕様と証明) | 検証時間 |
|---|---:|---:|---:|---:|
| 安全性と停止性だけ (ac6230f) | 199 行 | 123 行 | 45 / 20 行 | 約 1.2 秒 (28 項目) |
| quicksort の正しさまで (今の版) | 217 行 | 256 行 | 64 / 153 行 | 約 1.6 秒 (33 項目) |

- 同じ題材の手書き Rust は 136 行 (`main` を除く)。Verus 版は、反復子 (`map`, `fold`) の代わりに `while` で書いたので、実行部分も長くなっている。
- sort の実行部分が 45 行から 64 行に増えたのは、入口の `quicksort` を足したことと、`swap` の引数を 1 行に 1 つずつ書いたことによる。実行される処理は変わっていない (計測でも 77 ms で同じ)。
- 最初に検証したときは 5 件のエラーが出た。どれも、手書きの Rust では黙って通っていた桁あふれと停止性の問題だった。
  - collatz: 和の上界を示すには、不変条件に `i <= n + 1` が要った。
  - ふるい: `j + step` と `i * i` が桁あふれしうる。`step` と `n` に上界を付け、`i * i` には非線形算術の補題 (`by (nonlinear_arith)`) を足した。
  - ふるい: `n as usize` は、usize が 64 ビットだと宣言する (`global size_of usize == 8;`) まで、値が保たれることを示せなかった。
  - ふるい: 内側のループの `decreases` は、`j` が `n` を飛び越える分を考えて `n + step - j` にした。
- 二分探索の lower bound の証明は、整列の性質を 2 か所で使う `assert forall ... by` を足すだけで通った。

### quicksort の正しさの証明

実行されるコードは Lean の `Array.qsort` と同じ手順のまま変えず、仕様と証明だけを足した。仕様と証明は 20 行から 153 行に増え、約 7.6 倍になった。証明の組み立ては次のとおり。

- **`rearranged(s1, s2, lo, hi)`:** 「s2 は s1 の `[lo, hi]` の中だけを並べ替えたもの」を表す述語。次の 3 つからなる。
  - 多重集合が同じ。
  - 範囲の外は変わらない。
  - 範囲の中の値は、どれも元の範囲の中にあった。

  3 つ目が要点だ。分割したあと左半分を整列し直しても、その値がまだ軸以下であることを、多重集合を部分列に分けずに示せる。
- **補題は 4 つ:** 反射律、推移律、範囲を広げる補題、入れ替えが `rearranged` を保つ補題。
  - 入れ替えが多重集合を保つことは、vstd の `to_multiset_update` を 2 回使って示した。
- **`swap` には証明専用の引数 `Ghost(..)` を 3 つ渡す。** これらは実行時には消える。
- **`partition` は、軸の位置 `m` について `lo <= m < hi` を保証する。**
  - Lean の `qsort` には `if mid ≥ hi then as` (ここで止める) という枝がある。整列を証明するには、この枝に来ないことを示す必要があった。
  - 理由は、3 つの中央値を軸に選ぶので `a[mid]` が軸以上になり、分割のループがそこを越えると `i < k` になるからだ。これをループの不変条件で示した。
  - Lean のソースのコメントには「これは `hi ≤ lo` のときだけ起こる」とあり、それを機械的に確かめたことになる。
- **最初の検証でのエラーは 1 件だけだった。** 範囲を広げる補題に、新しい範囲が列の中に収まるという前提が抜けていた。
- `assume` や `external_body` のような、検証を省く抜け道は使っていない。

### 証明の手間 (MoonBit)

- 実行コード 171 行に対して、`.mbt` の中の契約と不変条件が 64 行、`.mbtp` の述語が 23 行。
- 9 つの関数 (9 ゴール) が約 1.4 秒で通った。
- 証明を通すまでに、型やループの書き方を何度も変えた。詳しくは [../MOONBIT.md](../MOONBIT.md)。
  - collatz を `UInt64` から `Int64` にした (`UInt64` の割り算が証明できない)。
  - ループの条件を `&&` や `i * i < m` で書かず、`continue m` で抜けるようにした (停止性の尺度が自動で作られない)。
  - ふるいの内側のループを関数に分けた。

## 分かったこと

1. **スカラーだけのコードは、4 つとも同じ速さになる。**
   - `UInt64` と、燃料つきの構造的再帰で書いた collatz は、どれも 1.0x だった。
   - inlean が出す Rust は、`u64` の `loop` に `continue` を回す形になる。末尾再帰もループに直っている (`cargo rustc -- -Zunpretty=expanded` で確認した。要 `RUSTC_BOOTSTRAP=1`)。
   - Lean 自身の C 出力も、この部分では十分に速い。つまり「Lean が遅い」のはスカラーのコードではない。
2. **Verus は、すべての題材で手書きの Rust と同じ速さ (0.9〜1.1x)。**
   - 仕様と証明はコンパイル時に消え、残るのは普通の Rust で、rustc がコンパイルする。
   - 証明を付けても、実行時のコストは増えない。逆に、添字の範囲を証明しても境界検査が消えるわけではない。Verus は生成するコードを変えないので、`a[i]` の検査を残すか消すかは、手書きの Rust と同じく rustc 次第になる。
3. **`Nat` と `Array` が絡むと、inlean は Lean と同じか、それより遅い。**
   - inlean は Lean の中間表現を忠実に翻訳する。そのため、`Array` の要素は箱に入ったオブジェクト (`rt::Obj`) のままで、参照カウントの増減も `Nat` の演算も残る。
   - `Array UInt64` の要素は 1 つずつ箱に入っているので、読むたびに箱を開ける (`rt::unbox_uint64`)。
   - Lean のランタイムを C から Rust に移しただけなので、速さは Lean と同程度になる。lean-native と比べると、多くは 1.3〜1.9 倍の時間だった。
4. **速さを決めるのは、コンパイラよりもデータの表現。**
   - `Array Bool` を `ByteArray` に替えると、Lean では 2.5〜3 倍、inlean では 1.6〜2.6 倍速くなった。
   - `Array UInt64` を inlean の `Vec UInt64` (Rust の `Vec<u64>` そのもの) に替えると、Rust の 1.2〜1.6 倍まで近づいた。
   - ただし `Vec UInt8` のふるいは速くならなかった。添字が `Nat` なので、1 回の書き込みごとに `Nat` の比較・加算・参照カウント、さらに信頼する Rust 関数の呼び出しが入るからだ。
5. **小さなオブジェクトをたくさん作るなら、Lean の方式が素朴な Rust に勝つ。**
   - tree では、`Box` で書いた Rust と Verus より、Lean が約 2〜2.5 倍、inlean が 1.7〜2 倍速かった。
   - Lean と inlean のランタイムは、スレッドごと・大きさごとに解放済みのブロックをつないだリストを持っている (inlean-runtime の `object.rs`)。Rust の `Box` は、毎回 glibc の `malloc` / `free` を呼ぶ。
   - アリーナや別のアロケータを使った Rust は試していない。
6. **Lean の多相の標準ライブラリ (`Array.qsort`) は 2.5〜3.9 倍遅い。**
   - 同じ手順の Rust と比べた数字。
   - Rust の `sort_unstable` は、その手書きの quicksort よりさらに 4〜5 倍速い。
7. **MoonBit は、速さは Rust に近いが、証明はまだ浅い。**
   - 配列を使う search と sort は Rust と同じか 1.2 倍以内。tree は Lean と同じく Rust の `Box` より速い。collatz だけ 1.4 倍遅く、証明しない `UInt64` 版も同じなので、コード生成の差と考えられる。
   - 証明できたのは、添字の範囲、ループの事後条件、二分探索の正しさまで。quicksort の正しさは、書き換え前の状態を仕様に書けないので証明できなかった。
   - 整数は数学の整数として扱われ、`x + 1 > x` のような事後条件が「証明済み」のまま実行時に破れる。
8. **桁あふれの扱いが、Lean と Verus で正反対。**
   - Lean の `UInt64` は剰余算として定義されているので、wrap は仕様どおりの振る舞いになる。桁あふれを防ぎたければ、自分で定理を書く必要がある (中点の定理がその例)。
   - Verus では、桁あふれしないことが既定の証明責務になる。wrap させたいところは、`wrapping_*` と書いて明示する。
   - 「速いコードに証明を付ける」用途では、Verus の既定のほうが見落としが少ない。

## 結論

- **Verus は「Rust の速さのまま証明する」をそのまま満たした。** 速さは手書きの Rust と同じで、桁あふれ・添字・停止性は既定で証明させられる。
  - 関数の正しさも示せた。二分探索は少ない注釈で済み、quicksort (整列と並べ替え) も実行コードを変えずに証明できた。
  - 代償は注釈の量。安全性と停止性だけなら実行コードの 6 割ほどで済む。quicksort の正しさまで入れると、sort の部分では実行コードの 2.4 倍になった。
  - もう 1 つの代償は書き方の制約で、反復子より `while` と不変条件を使うことになった。
- **inlean で速くなるのは、Lean の中で低水準のスタイルで書いた部分だけ。** 具体的には、スカラーを `UInt64` で扱い、配列には `ByteArray` か inlean の `Vec` を使うコードだ。
  - そう書けば、Rust と同じか 1.5 倍程度に収まり、証明も同じブロックに書ける。
  - これは F\* の Low\* と同じ考え方で、証明できる言語の中に低水準のサブセットを作ることに当たる。
  - 普通の Lean (`Nat`、`Array`、帰納型、多相) で書いたコードは、inlean を通しても Lean と同程度で、Rust 並みにはならない。
  - inlean の価値は速さではなく、配りやすさにある。Lean の証明を `cargo build` に組み込め、利用する側は Lean も C のツールチェーンも要らない。
- 次に試すなら、次の 2 つが考えられる。
  - 添字を `Nat` から固定幅の整数に替えた、inlean 向けの `Vec` の API。今の inlean の `Vec` は添字に `Nat` を取るので、ここが残りの差の主な原因だと考えられる (推測)。
  - Verus で、ふるいが素数を正しく数えることまで証明する (ソートは済んだ)。

## ファイル

- `lean/Bench.lean`: 題材 (Lean)。lean-native と inlean が共有する。停止性の証明と、中点の定理を含む
- `lean-native/`: Lake のプロジェクト (`Main.lean` が計測する)
- `rust/src/bin/inlean.rs`: inlean の版。`Vec` を使う変種もここに書いた
- `rust/src/bin/hand.rs`: 手で書いた Rust
- `rust/src/lib.rs`: 計測の共通部分 (inlean と hand)
- `verus/bench.rs`: Verus の版。計測部分は `verus!` の外
- `verus/build.sh`: Verus で検証してコンパイルする
- `moonbit/kernels/`: MoonBit の版の題材 (`kernels.mbt`) と述語 (`kernels.mbtp`)。`moon prove` を有効にしている
- `moonbit/main/`: MoonBit の計測部分 (検証しない)
- `verus/count_lines.py`: Verus のソースの行を、実行されるコードと仕様・証明に分けて数える
- `run.sh`: ビルド・実行・表の生成

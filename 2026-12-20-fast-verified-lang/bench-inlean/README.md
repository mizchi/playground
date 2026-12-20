# inlean のベンチマーク: Lean で書いたものは Rust に変換すると速くなるか

## 目的

[inlean](https://docs.rs/inlean/latest/inlean/) 0.2.1 は、Rust のソースに書いた Lean のブロックをビルド時に検査し、Lean コンパイラの中間表現を Rust に翻訳する。

これで「Lean の出力は遅い」が解決するかを確かめるため、同じ Lean のコードを次の 3 通りで動かして比べる。

| 実装 | 中身 |
|---|---|
| `lean-native` | `lean/Bench.lean` を Lean 4.36.0 でそのままコンパイルしたもの (`lake build`) |
| `inlean` | 同じ `lean/Bench.lean` を `inlean::lean_file!` で Rust に変換したもの |
| `rust-hand` | 同じアルゴリズムを、手で普通の Rust に書いたもの (基準) |

## 題材

すべての関数は仕事を最後までして、検算用の値を 1 つ返す。Lean と Rust の境界を越えるのは 1 回だけにしている。

| 題材 | 内容 | 見たいもの |
|---|---|---|
| collatz | 1〜100 万の Collatz の手数の合計。`UInt64` だけを使い、停止性は `termination_by` で証明 | スカラーだけのコード |
| sieve | 1000 万までのエラトステネスのふるい (`Array Bool`) | 配列の破壊的更新 |
| sieve-bytes | 同じふるいを `ByteArray` で書いたもの | 要素を詰めた配列 |
| sieve-vec | 同じふるいを inlean の `Vec UInt8` (Rust の `Vec`) で書いたもの。inlean のみ | Rust のコレクションを Lean から使う |
| tree | 深さ 20 の二分木を作って合計し、捨てる。10 回 | ヒープ上の小さなオブジェクト |
| search | 100 万要素の `Array UInt64` に 300 万回の二分探索。中点 `lo + (hi - lo) / 2` は桁あふれしないことを `grind` で証明 | 配列の読み出し |
| search-vec | 同じ探索を `Vec UInt64` で書いたもの。inlean のみ | 箱に入れない配列 |
| sort | 100 万個の乱数を標準ライブラリの `Array.qsort` で整列。rust-hand は `Array.qsort` を同じ手順で書き写したもの | クロージャと多相 |
| sort-std | Rust の `sort_unstable`。rust-hand のみ | 参考 |

## 動かし方

Lean 4.36.0 (elan) と Rust 1.88 以上が要る。

```bash
elan toolchain install leanprover/lean4:v4.36.0
```

```bash
./run.sh        # ビルドして 3 つを走らせ、results.md に表を書く
```

```bash
./run.sh 2      # 問題の大きさを 2 倍にする
```

## 結果

計測条件: 4 コアの共有 VM (Intel Xeon 2.30GHz)、Rust 1.97 (`--release`, `codegen-units = 1`)、Lean 4.36.0 (`lake build` の既定)。

- 各題材を 10 回呼んだうちの最速値を取った。
- これを 3 回繰り返し、rust-hand との比の幅を示す。
- 共有 VM なので、同じ題材でも回によって最大 2 倍ほどぶれた。
- 結果の値は、すべての実装で一致した。

| 題材 | lean-native | inlean | rust-hand (ms) |
|---|---:|---:|---:|
| collatz | 1.0x | 1.0〜1.1x | 141〜145 |
| sieve | 3.5〜6.6x | 4.7〜7.3x | 31〜48 |
| sieve-bytes | 1.3〜2.6x | 2.8〜3.6x | (sieve と比べた) |
| sieve-vec | — | 8.0〜11.4x | (sieve と比べた) |
| tree | 0.4x | 0.5〜0.6x | 503〜538 |
| search | 2.1〜2.2x | 2.7〜4.0x | 509〜522 |
| search-vec | — | 1.2〜1.6x | (search と比べた) |
| sort | 2.5〜2.8x | 3.7〜3.9x | 76〜78 |
| sort-std | — | — | 0.2x (16〜18 ms) |

最後に 1 回走らせたときの生の表は [results.md](results.md) にある。

## 分かったこと

1. **スカラーだけのコードは、3 つとも同じ速さになる。**
   - `UInt64` と、燃料つきの構造的再帰で書いた collatz は、どれも 1.0x だった。
   - inlean が出す Rust は、`u64` の `loop` に `continue` を回す形になる。末尾再帰もループに直っている (`cargo rustc -- -Zunpretty=expanded` で確認した。要 `RUSTC_BOOTSTRAP=1`)。
   - Lean 自身の C 出力も、この部分では十分に速い。つまり「Lean が遅い」のはスカラーのコードではない。
2. **`Nat` と `Array` が絡むと、inlean は Lean と同じか、それより遅い。**
   - inlean は Lean の中間表現を忠実に翻訳する。そのため、`Array` の要素は箱に入ったオブジェクト (`rt::Obj`) のままで、参照カウントの増減も `Nat` の演算も残る。
   - `Array UInt64` の要素は 1 つずつ箱に入っているので、読むたびに箱を開ける (`rt::unbox_uint64`)。
   - Lean のランタイムを C から Rust に移しただけなので、速さは Lean と同程度になる。lean-native と比べると 0.9〜2.2 倍の時間で、多くは 1.3〜1.9 倍だった。
3. **速さを決めるのは、コンパイラよりもデータの表現。**
   - `Array Bool` を `ByteArray` に替えると、Lean では 2.5〜3 倍、inlean では 1.6〜2.6 倍速くなった。
   - `Array UInt64` を inlean の `Vec UInt64` (Rust の `Vec<u64>` そのもの) に替えると、Rust の 1.2〜1.6 倍まで近づいた。
   - ただし `Vec UInt8` のふるいは速くならなかった。添字が `Nat` なので、1 回の書き込みごとに `Nat` の比較・加算・参照カウント、さらに信頼する Rust 関数の呼び出しが入るからだ。
4. **小さなオブジェクトをたくさん作るなら、Lean の方式が素朴な Rust に勝つ。**
   - tree では、`Box` で書いた Rust より、Lean が約 2.5 倍、inlean が 1.7〜2 倍速かった。
   - Lean と inlean のランタイムは、スレッドごと・大きさごとに解放済みのブロックをつないだリストを持っている (inlean-runtime の `object.rs`)。Rust の `Box` は、毎回 glibc の `malloc` / `free` を呼ぶ。
   - アリーナや別のアロケータを使った Rust は試していない。
5. **多相の標準ライブラリ (`Array.qsort`) は 2.5〜3.9 倍遅い。**
   - 同じ手順の Rust と比べた数字。
   - Rust の `sort_unstable` は、その手書きの quicksort よりさらに 4〜5 倍速い。

## 結論

- inlean で速くなるのは、**Lean の中で低水準のスタイルで書いた部分**だけ。具体的には、スカラーを `UInt64` で扱い、配列には `ByteArray` か inlean の `Vec` を使うコードだ。
  - そう書けば、Rust と同じか 1.5 倍程度に収まり、証明も同じブロックに書ける。
  - これは F\* の Low\* と同じ考え方で、証明できる言語の中に低水準のサブセットを作ることに当たる。
- 普通の Lean (`Nat`、`Array`、帰納型、多相) で書いたコードは、inlean を通しても Lean と同程度で、Rust 並みにはならない。
  - inlean の価値は速さではなく、配りやすさにある。Lean の証明を `cargo build` に組み込め、利用する側は Lean も C のツールチェーンも要らない。
- 次に試すなら、添字を `Nat` から固定幅の整数に替えた `Vec` の API が考えられる。今の inlean の `Vec` は添字に `Nat` を取るので、ここが残りの差の主な原因だと考えられる (推測)。

## ファイル

- `lean/Bench.lean`: 題材 (Lean)。lean-native と inlean が共有する。停止性の証明と、中点の定理を含む
- `lean-native/`: Lake のプロジェクト (`Main.lean` が計測する)
- `rust/src/bin/inlean.rs`: inlean の版。`Vec` を使う変種もここに書いた
- `rust/src/bin/hand.rs`: 手で書いた Rust
- `rust/src/lib.rs`: 計測の共通部分
- `run.sh`: ビルド・実行・表の生成

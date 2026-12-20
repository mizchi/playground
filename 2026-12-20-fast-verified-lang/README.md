# 証明できて速い言語を探す

## 目的

Rattle を参考に、証明でき、しかもコンパイルしたコードが Rust や C に匹敵する言語がほしい。

Lean と Rocq の出力は遅い。そこで Idris2、F\*、Agda、MoonBit prove、OCaml + Why3 などを比べ、どれが候補として残るかを整理する。

## 中身

- [CANDIDATES.md](CANDIDATES.md): 候補の比較、速さを決める条件、Rattle 型の言語を自作する場合の順序
- [bench-inlean/](bench-inlean/): 同じ Lean のコードを、Lean で直接コンパイルしたもの・inlean で Rust に変換したもの・手書きの Rust で比べたベンチマーク

## 動かし方

inlean のベンチマークは `bench-inlean/run.sh` で動く (Lean 4.36.0 と Rust が要る)。詳しくは [bench-inlean/README.md](bench-inlean/README.md)。

ほかの候補 (Verus、F\* など) のベンチマークはまだない (CANDIDATES.md §6)。

## 結果 (2026-12-20 時点)

残った候補:

- **Verus:** Rust の速さのまま、SMT で証明する
- **F\* + Pulse:** 依存型で証明し、C か Rust に抽出する
- **Rust + Aeneas + Lean:** Rust で書き、Lean で証明する
- **SPARK:** Ada。産業で使える
- **Dafny → Rust:** 条件付き。最大 22% 遅い

まだ若いが追う価値が高いもの:

- **Anneal:** Rust の MIR を Lean で証明する。Rattle に一番近い設計だが alpha 版
- **inlean:** Rust の中に Lean を書き、ビルド時に証明を検査して Rust に変換する。測った結果:
  - `UInt64` だけのコードは Rust と同じ速さ。
  - `Nat` と `Array` を使うコードは、Lean と同じかそれより遅い。
  - inlean の `Vec` を使うと、Rust の 1.2〜1.6 倍まで近づく。

外れたもの:

- Lean / Rocq / Agda / Idris2 をそのままコンパイルする道: 値を箱詰めする表現と GC / RC から抜けられない
- OCaml + Why3: 速さは OCaml 止まり
- MoonBit prove: まだ実験段階。整数は無限精度で、可変状態は関数の中に限られる
- ATS: ATS3 が未リリース

残ったものは、どれも「証明する言語」と「実行する言語」を分けるか、低水準の言語そのものを証明の対象にしている。

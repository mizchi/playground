# Rattle: まずこれを読め

[anthropics/rattle](https://github.com/anthropics/rattle) を読み始める人のための読む順番リスト。リンクは初回リリースのコミット `3237c14` に固定してある。行数は 2026-12-18 時点のもの。全体の要約は [README.md](README.md) を参照。

リポジトリは約 5.9 万ファイルあるが、**最初に読むのは 3 ファイル (約 500 行) で足りる**。あとは目的別に選んで読めばよい。

## Step 1: 必読の 3 本 (30 分〜1 時間)

| 順 | ファイル | 行数 | ここで分かること |
|---|---|---|---|
| 1 | [`README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/README.md) | 111 | 3 つの目標 (正しさ・速いビルド・速いバイナリ)、成果物の全体像、デモ一覧、セキュリティ上の注意、オープンクエスチョン |
| 2 | [`rattle/docs/GUIDE.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/GUIDE.md) | 285 | **一番重要**。Rust との違い、契約 (`requires`/`ensures`/`#[total]`)、ghost フィールドとモデル、証明の書き方、線形型、panic=abort、足りない機能 |
| 3 | [`rattle/examples/exprc/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/examples/exprc/README.md) | 134 | 一番小さい end-to-end の例。「インタプリタを仕様にし、コンパイラの定理を 1 行の契約で書く」流れと、AnTT の twin・生成される証明責務・証明の実物が一通り見られる |

ここまで読めば、Rattle が何をする言語で、何を証明するのかは一通り説明できる。

## Step 2: 実際のコードを見る (1 時間)

| ファイル | 見どころ |
|---|---|
| [`rattle/tests/programs/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/README.md) | 小さな検証済みプログラムの一覧表。各プログラムが何を示すか、**どう書き換えると証明が通らなくなるか**が並んでいて、言語機能のカタログとして読める |
| [`rattle/tests/programs/cat/src/main.rt`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/cat/src/main.rt) | 約 50 行。IO の契約 (`requires io` / `always io` / `ensures io`) の実例 |
| [`rattle/tests/programs/counter/src/main.rt`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/counter/src/main.rt) | スレッド・アトミック・レベル付き `Mutex` で「カウントが失われず、デッドロックしない」を証明する例 |
| [`rattle/tests/programs/vec/vec/src/lib.rt`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/vec/vec/src/lib.rt) | unsafe を含む `Vec` 実装。境界チェックを `requires` に置き換える例 |
| [`rattle/tests/first_programs/`](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/first_programs) | 先頭に `#![dialect(Rust)]` を付けただけの普通の Rust プログラム集 (ライフゲーム・迷路など)。**契約も手書き証明もなしでメモリ安全性の証明が通る**ことが見られる |
| [`rattle/library/core/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/library/core/README.md) の "Reading a contract" 節 | `x.now` / `x.old` / `x.new`、`total_if`、`io.log` などの記法の対応表。契約を読むときの辞書代わりになる |

## Step 3: 目的別

### 「何をどこまで信用していいか」を知りたい

1. [`rattle/docs/THREAT_MODEL.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/THREAT_MODEL.md) (67 行): 何が保証され、何を信頼する必要があるか。既知の穴。**Step 1 の次に読むならこれ**
2. [`rattle/compiler/backend/refinement/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/refinement/README.md) (45 行): バックエンドの定理 `IsCompiledFrom` が何を言っていて、どんな環境を仮定しているか
3. [`rattle/bootstrap/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/bootstrap/README.md) (31 行): AnTT からのブートストラップの各段階で何を信頼しているか
4. 詳細: `rattle/docs/THREAT_MODEL_DETAILS.md`、`antt/docs/overview.md`、`x86-model/x86-user/docs/CLAIM.md`

### Rattle のプログラムと証明を書きたい

1. [`skills/rattle/SKILL.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/skills/rattle/SKILL.md) (248 行): 本来は AI 向けのスキルだが、作業ループ (`bazel run //PKG:NAME.dev` → 残ったゴールを潰す) やつまずきやすい所がまとまっていて、人間にとっても一番実践的
2. [`rattle/docs/REFERENCE.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/REFERENCE.md) (528 行): GUIDE の詳細版。ループ不変条件の完全な例 ("A loop" 節) など
3. [`rattle/compiler/proving/statements/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/proving/statements/README.md) (614 行): 契約の全ての節とプレリュード。必要な節だけ引く
4. [`rattle/docs/BY_HAND.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/BY_HAND.md) (483 行): 生ポインタを使うコードの分離論理による手書き証明。上級者向け
5. [`rattle/tests/dialect/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/dialect/README.md) (340 行): 既存の Rust を持ち込むときの Rust ダイアレクトの仕様

### AnTT (証明言語) を学びたい

1. [`antt/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/README.md): 特徴、`Bag` (高次帰納型) の例、信頼ベース
2. [`antt/docs/primer.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/docs/primer.md) (1279 行): 冒頭の §1 "What AnTT is, and what it lacks" だけでもよい。**Lean / Agda / Rocq のどの機能が AnTT では何に当たるか**の対応表になっている。全部読む必要はなく、目次表から引く
3. [`skills/antt/SKILL.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/skills/antt/SKILL.md): 実践向けのまとめ

### 「どれだけのことができるか」を見たい (デモ)

- [`rattle/examples/zlib/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/examples/zlib/README.md): 500 行の仕様に対する 3 実装と AVX-512 アセンブリの証明、性能比較
- [`rattle/examples/ray_tracer/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/examples/ray_tracer/README.md): 実数上のレンダリング方程式から浮動小数点まで。3 層の仕様の組み立て方が参考になる
- [`antt/mathlib/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/mathlib/README.md): Mathlib と一般化リーマン予想の翻訳
- [`x86-model/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/README.md): Linux や Doom が動く x86 の形式モデル

### 背景・関連研究

- [`rattle/RELATED_WORK.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/RELATED_WORK.md) (318 行): Rust / RustBelt / Iris / CompCert / Polonius / MiniRust などとの関係

## 読まなくていいもの (最初は)

- `antt/docs/` の大きなファイル (`packaging.md`, `tooling.md`, `soundness-record.md` など、各 10〜23 万バイト): AnTT 実装者向け
- `rattle/compiler/` 以下の各パスの README: コンパイラを改造する人向け
- `antt/mathlib/src/`: 約 600 万行の翻訳結果

## 手を動かす場合の注意

- Rattle 本体のビルド (`rattle/bootstrap.sh`) には x86-64 + AVX2、32 GiB のメモリ、4〜6 時間が必要。Bazel 前提
- AnTT 単体なら `cd antt && cargo build --release -p antt` で約 15 分 / 9 GiB。primer の例は `antt check --allow-holes` で試せる
- テストは検証されていないプログラムを走らせるので、サンドボックスで実行することが推奨されている

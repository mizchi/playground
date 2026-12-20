# Rattle 調査メモ

[anthropics/rattle](https://github.com/anthropics/rattle) (2026-12-17 公開, commit `3237c14` "Initial release") を読んで調べたメモ。読む順番のガイドは [READ_FIRST.md](READ_FIRST.md)、リポジトリから読み取れるエンジニアリングプラクティス (Bazel / Skill / テスト / ゲート / ドキュメント) の整理は [PRACTICES.md](PRACTICES.md)、仕様の書き方・AI エージェントの活用・エラーと開発体験・性能・設計記録・言語設計・資産の取り込み・形式モデルの整理は [PRACTICES-2.md](PRACTICES-2.md)、プログラム論理・標準ライブラリ・アロケータ・ツール・小さな検証済みバックエンドから学べることは [PRACTICES-3.md](PRACTICES-3.md)、言語設計の視点で見た工夫は [LANGUAGE_DESIGN.md](LANGUAGE_DESIGN.md)、証明系 AnTT と Agda の比較は [ANTT.md](ANTT.md)、x86 と Linux の形式モデルは [X86_MODEL.md](X86_MODEL.md)、2 つ目のフロントエンド `reference/` の作りとそれを真似た小さな見本は [REFERENCE_FRONTEND.md](REFERENCE_FRONTEND.md)、mizchi/skills との比較は [SKILLS_COMPARISON.md](SKILLS_COMPARISON.md)、その P1 提案「ズルの禁止」ブロックの草案は [ANTI_CHEAT_DRAFT.md](ANTI_CHEAT_DRAFT.md)。

- 目的: Rattle という言語が何で、どう動き、何を保証し、何ができないのかを把握する
- 方法: リポジトリを shallow clone してドキュメント・サンプル・ソース構成を読んだ
- 結果: 下記。**ビルドと実行はしていない** (Rattle 本体のブートストラップは 32 GiB / 4〜6 時間が必要で、この環境は 4 コア / 15 GiB。AnTT 単体のビルドも試みたが今回は実行できなかった)。コード例はすべてリポジトリからの引用。

## 一言でいうと

**Rust 風の構文を持つ依存型付き・検証可能なシステムプログラミング言語**。関数に `requires` / `ensures` の契約を書き、その証明を Anthropic 製の証明支援系 **AnTT** (Cartesian cubical type theory) で書く。証明は MIR (コンパイラ中間表現) 上で行われ、**検証済みバックエンド**が x86-64 Linux の実行バイナリまで意味保存を証明する。つまり「ソースの契約 → 実行ファイルのバイト列が x86/Linux のモデル上で満たす性質」まで end-to-end でつながる。

README が掲げる 3 つの目標:

| 目標 | 内容 |
|---|---|
| Correctness | メモリ安全はデフォルト、関数的正しさの証明まで。前提 (環境の仮定) を明示 |
| Fast compilation | Rust の 10 倍速いデバッグビルド、インクリメンタルで編集→バイナリ 100ms 未満が目標 |
| Fast binaries | Rust 並みの表現力。完全に検証済みでセルフホストの O3 バックエンドが LLVM O3 と競合 |

背景の動機として「LLM がほとんどのコードを書く時代に、形式検証が正しく安全なソフトウェア開発の鍵になる」「賢いモデルほど複雑な実装の証明を機械化できる」と明言している。AnTT も「エージェントが書くコードが主体の大規模検証」を想定した設計で、リポジトリには AI 向けの Agent Skills (`skills/rattle`, `skills/antt`) が同梱されている。

ステータスは **Research preview**。メンテナンスされず、コントリビュートも受け付けない。セキュリティ監査なし。

## リポジトリ構成

| フォルダ | 中身 | 規模 (おおよその行数) |
|---|---|---|
| `rattle/compiler` | Rattle 自身で書かれたコンパイラ (+ 証明) | 約 320 万行 (`.rt` 約 105 万行) |
| `rattle/library` | `core` / `alloc` / `std` / アロケータと証明 | 約 58 万行 |
| `rattle/logic` | MIR の形式意味論とプログラム論理 (AnTT) | 約 39 万行 |
| `antt/crates` | 証明支援系 AnTT 本体 (Rust 製) | 約 112 万行 |
| `antt/mathlib` | Lean Mathlib のほぼ全体を AnTT に翻訳したもの | 約 595 万行 |
| `x86-model` | x86 プロセッサと Linux プロセスの形式モデル (Lean と AnTT) | |
| `skills` | AI エージェント向けの Rattle / AnTT スキル | |

ビルドは Bazel 前提 (monorepo 想定、パッケージレジストリなし)。ライセンスは Apache-2.0。

## 言語としての Rattle

Rust に慣れていれば読める。所有権・`&`/`&mut`・struct/enum・パターンマッチ・ジェネリクス・trait・クロージャ・`async` がある。違いは「型システムで安全性を示せない所では証明を要求する」こと。

### 契約

```rattle
#[total]
pub fn max(x: u8, y: u8) -> u8
    ensures { result ≡ specs.larger x y }
{
    if x < y { y } else { x }
}
```

`{ ... }` の中は AnTT の命題で、実行されない。`specs` はクレートの `specs/` フォルダ (AnTT) で定義した仕様用の語彙。契約からは Rattle 関数を呼べないので、仕様側に「twin」(AnTT 版の同等関数) を書くことが多い。

| 構文 | 意味 |
|---|---|
| 契約なし | 未定義動作なし、引数か static 経由以外の IO なし。ただし panic や無限ループはありうる |
| `requires { P }` | 呼び出し側が `P` を証明する (実行時チェックはしない) |
| `ensures { Q }` | 返るなら `Q` が成り立つ |
| `#[never_panics]` | panic しない |
| `#[total]` | panic せず、スレッドが飢餓状態にならない限り停止する (IO はしない) |
| `#[unconfined]` | exit や任意の IO (`println!` など) をしてよい |

参照は `x.now` (共有参照の指す値)、`x.old` / `x.new` (`&mut` の呼び出し前 / 借用終了時の値) で語る。

```rattle
pub fn push(&mut self, value: T)
    ensures { self.new ≡ self.old ++ [ value ] }
```

境界チェックを証明で消す例 (`Vec::at`):

```rattle
#[total]
pub fn at(&self, index: usize) -> &T
    requires { index < length self.now }
    ensures { specs.IsAt self.now index result.now }
{
    unsafe { &*self.buffer.as_ptr().add(index) }
}
```

IO も契約で書ける (`tests/programs/cat`)。ロック順序によるデッドロック自由 (`Mutex<T, Leveled>`)、`total_if` / `panics_only_if` といった節もある。

### 不変条件とモデル

```rattle
#[derive(Drop)]
pub struct Even {
    n: u8,
    ghost even: { n % 2 ≡ 0 },   // 証明にだけ存在する ghost フィールド = 不変条件
}

impl Model for Even {
    ghost Value = { ℕ };          // 契約からは自然数に見える
    ghost Even = { λ n. n };
}
```

### 証明

コンパイラが各関数を「満たすべきゴールのレコード型」(`needs.max-needs` など) に変換し、証明はその値を AnTT で書く。ルーチンなゴールは借用チェッカーやデフォルトタクティク (`auto`, `grind_qf` 等) が片付け、残りを手書きする。

```antt
pub max {𝓁} : needs.max-needs {𝓁}
max = record { returns = λ known. elim known.if-x-y.branch [ inl way ↦ grind_qf | inr way ↦ grind_qf ] }
```

- 本体中で `prove! { left + right < 256 };` と書くと中間事実をゴールとして追加できる
- ループ不変条件や停止性の measure は `proofs/Invariants.antt` に書く
- 生ポインタを使うコードは分離論理 (Iris/RustBelt 系) で手書き証明 (`docs/BY_HAND.md`)
- `unsafe` ブロックも含めて検証されるので、外部コードなしの検証済みプログラムには UB がない
- 公理はデフォルト禁止。排中律・選択公理は Bazel ファイルで opt-in し、依存側も同じ宣言が必要

### Rust との主な違い

| 項目 | Rattle |
|---|---|
| 算術・添字・キャスト | 実行時チェックなし。`a + b` はオーバーフローしないこと、`a[i]` は範囲内であることを証明する。浮動小数演算は NaN にならないことを証明 |
| 型の破棄 | **デフォルトは線形型** (ちょうど 1 回消費)。`Drop` を実装すると affine (Rust 相当)、`Copy` は複製可。ジェネリクスで drop するなら `T: Drop` 境界が必要 |
| panic | unwind なし。`SIGILL` で即 abort、デストラクタは走らない |
| 単相化 | 任意 (Swift 風)。ジェネリック関数はサイズやメソッドを実行時に渡して 1 回だけコンパイルしてもよい。検証は 1 回で済む |
| 動的サイズ型 | `str` / `[T]` / `dyn Trait` は型ではなく、`&[T]` などは 2 ワードのライブラリ構造体 |
| Pin | 言語組み込み (`&pin mut`)。withoutboats の Pinned Places に基づく |
| trait | 手書きの `PartialEq` / `Ord` は法則 (推移律など) の証明が必要。名前付き impl (`impl Ord for Point as ByX`) で同じ trait を複数通り実装できる |
| クロージャ | 契約を持てる。`F: Unconditional` で常に呼べるものに限定 |
| インラインアセンブリ | `asm fn` の機械語が契約に対して検証される (zlib 例では AVX-512 まで証明) |
| 借用チェッカー | Polonius 系。分岐ごとに loan を追跡 |

### Rust ダイアレクト

`#![dialect(Rust)]` または `.rs` ファイルでは、オーバーフローや範囲外アクセスは panic (→ abort)、NaN 可、型は暗黙に drop 可。**契約なしの普通の Rust コードでもメモリ安全性の証明が手書き証明なしで得られることが多い**。ダイアレクトは脱糖でしかなく、借用チェッカーや MIR 以降からは見えない。

```rattle
fn normalize(word: &str) -> String {
    word.chars()
        .filter(|c| c.is_alphabetic())
        .collect::<String>()
        .to_lowercase()
}
```

### 欠けているもの

`static mut`, `union`, `repr(packed)`, `asm!`, `core::arch`, `include_bytes!`、手続きマクロ、ビルドスクリプト、パッケージマネージャ。標準ライブラリは大半が「安全性は証明済み」だが関数的な契約はまだ少ない (イテレータが何を yield するかに依存する証明はできない等)。デバッグ情報なし。ターゲットは x86-64 Linux (glibc なし) のみ。

## AnTT (証明支援系)

- 述語的 **Cartesian cubical type theory** + 高次帰納型 + 計算内容を持つ univalence。Cubical Agda / cooltt 由来、ライブラリは Lean/Mathlib に倣う
- Agda 風構文 (`λ x. e`, `elim e [ p ↦ a | q ↦ b ]`, `from M use a, b`)。`sorry` はなく穴 `?` で goal を表示。`by` ブロックのような可変ゴール状態はなく、タクティク (`rw`, `simp`, `omega`, `grind` …) は項として書く
- 定義はデフォルトで不透明 (`unfolding f` で開く)。Gratzer らの controlled unfolding
- 宣言単位で並列・キャッシュされた型検査。Mathlib 翻訳版を 16 コアで約 6 分でチェック (preliminary)
- 小さいカーネルでエラボレータ出力を再検査。高速カーネルと、Aeneas で検証した低速カーネルの 2 つ
- Rust ライブラリとして提供され、ホストがモジュール・構文・タクティクをプラグインできる (Rattle はこれを使う)
- 実験として Mathlib のほぼ全体 (230,940 定理中 88 個を除く) と、Lean で書かれた一般化リーマン予想の証明 (Levent Alpöge の証明を Claude と形式化したもの, 1.4 GB の証明項。未査読) を翻訳・検査している

```antt
data Bag : Type 0 where
  [] : Bag
  ◌∷◌ : ℕ → Bag → Bag
  swap : (x y : ℕ) (xs : Bag) → x ∷ y ∷ xs ≡ y ∷ x ∷ xs   -- パス構成子 (順序を無視)
```

## コンパイルと検証のパイプライン

1. フロントエンドがソースを MIR に下ろす (**信頼される部分**。メモリ安全は証明済みだが正しさは証明されていない)
2. 各関数の契約が MIR 上の証明責務に持ち上げられ、自動 or 手書きで証明され、AnTT が検査する (借用チェッカーや証明生成器は信頼不要)
3. 検証済みバックエンド (dev / O3) が MIR を x86 Linux 実行ファイルに下ろし、意味保存 (refinement) を証明。CompCert 系の手法
4. 最終的な定理は `x86-model` の x86 プロセッサ + Linux プロセスのモデルに対して述べられる

ブートストラップ: Cargo で AnTT をビルド → AnTT 上で動く AnTT 製の小さな Rattle コンパイラ (参照フロントエンド + 単純な検証済みバックエンド) で本物のコンパイラをコンパイル → 自己再ビルドを 4 回、最後の 2 つの O3 ビルドがバイト一致することを確認。最終的な `rattle` バイナリは AnTT と musl を静的リンクするので、それ自体は検証済みではない (バックエンドの証明は AnTT 単体で再検査できる)。

## デモ

| デモ | 内容 |
|---|---|
| `examples/exprc` | 小さな式言語 → x86 実行ファイルの検証済みコンパイラ。定理は 1 行: `ensures { Prints result (twin.interpret expr) }` = 出力バイナリを Linux が実行するとインタプリタの結果を印字する |
| `examples/zlib` | 約 500 行の参照デコーダを仕様に、3 実装 (lean-zip 移植 / 高速版 / AVX-512 インラインアセンブリ版) が同じ定理を証明。解凍は libdeflate の約 1.5 倍速 (preliminary) |
| `examples/ray_tracer` | 実数上のレンダリング方程式から浮動小数点・SIMD・スレッドまで証明。仕様がレンダリング方程式に収束することも証明。Embree と同程度の性能 (preliminary) |
| `x86-model` | モデル上で Linux が 4 CPU でシェルまでブート、VM 内で 2 個目の Linux も起動。GCC, Python, Java (JIT), nginx, Doom、さらに Lean も動く |

## 信頼ベースと既知の穴 (THREAT_MODEL)

検証済みビルドが保証するもの: 任意の入力・スレッドスケジュールで UB なし、`main` の契約を満たす、`main` が total なら停止する。

信頼するもの: AnTT のカーネル・エラボレータ・キャッシュ / フロントエンド (ソース→MIR) / MIR 意味論とプログラム論理の定義・定理の主張 / x86・Linux モデル (テストはされているが実機との一致は未証明) / ドライバ / `rattle` 実行ファイルとブートストラップ / Bazel・SHA-256。

保証しないもの・既知の問題:

- スタック / ヒープ枯渇による abort は排除できない (スタックオーバーフローはどの呼び出しでも許される → 即オーバーフローするプログラムは任意の契約を自明に満たす)
- 実行時間・メモリ使用量・サイドチャネル・liveness は対象外
- FFI の契約は公理扱いで、実行ファイルを覆う定理はない
- 古い AnTT キャッシュで偽の命題が受理された事例、独自公理の推論部分が順序依存になる問題、誤解を招く契約 (`Some LIMIT` がパターンで新変数を束縛する等)
- フロントエンドは一部プログラムを黙ってミスコンパイルする (証明は MIR についてなので検証は通ってしまう)
- AI エージェントによる攻撃・監査では、検証済みバックエンドにミスコンパイルは見つからなかったが、フロントエンド・FFI・契約まわりに数十のバグが見つかった

## オープンクエスチョン (README より)

エフェクトシステムでの契約統一、AnTT を知らない人にも読める契約、スタック / ヒープ上限の証明、liveness と定数時間性、FFI の検証、カーネル開発用の freestanding ターゲット、他アーキテクチャ・OS、分散システムへのスケール、既存 Rust クレートグラフへの段階的導入、パッケージ管理。

## 所感

- 「Rust の構文と型システム + RustBelt/Iris 系のプログラム論理 + CompCert 系の検証済みバックエンド + 新しい cubical 型理論の証明支援系 + x86/Linux の形式モデル」を一式まとめて自前で作った、非常に野心的な研究成果。全体で数百万行規模
- Verus / Creusot / Prusti / Aeneas のような「既存 Rust に検証を足す」系と違い、言語・コンパイラ・バックエンド・証明系・機械モデルまで縦に全部持つことで「実行ファイルのバイト列まで」の主張を可能にしている
- デフォルトで線形型、実行時チェックの代わりに証明責務、panic=abort、単相化が任意、DST がライブラリ型、という設計は「証明しやすさ」と「コンパイル速度」寄りの割り切りに見える
- Rust ダイアレクトで「普通の Rust → 手書き証明なしでメモリ安全の証明」が得られる点は、段階的導入の入口として面白い
- 一方で契約・証明を書くには AnTT (cubical 型理論、`≡` はパス型) の理解が必要で、README 自身が「契約の可読性」をオープンクエスチョンに挙げている。twin を手で書く重複も「a little ugly」と認めている
- 明確に AI エージェントが証明を書く前提の設計 (Agent Skills 同梱、AnTT の予測可能性重視の solver 設計、primer が「proof を書くエージェント向け」)
- 実際に触るには Bazel、16〜32 GiB メモリ、4〜6 時間のブートストラップが必要で、気軽に試せるものではない

## 次に試すなら

- 十分なマシン (x86-64 + AVX2, 32 GiB) で `rattle/bootstrap.sh` → `bazel run //tests/programs/cat`
- AnTT 単体 (`cargo build --release -p antt`, 約 15 分 / 9 GiB) を作って `antt/docs/primer` の例を `antt check --allow-holes` で動かす
- `rattle build --unproved` で Rust ダイアレクトの小さなプログラムを書いてみる

## 主な参照先 (リポジトリ内)

- `README.md`, `rattle/README.md`, `rattle/docs/GUIDE.md`, `rattle/docs/REFERENCE.md`, `rattle/docs/THREAT_MODEL.md`
- `antt/README.md`, `antt/docs/primer.md`
- `rattle/examples/{exprc,zlib,ray_tracer}/README.md`, `rattle/tests/dialect/README.md`
- `x86-model/README.md`, `antt/mathlib/README.md`

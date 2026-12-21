# 証明できて、Rust / C 並みに速いコードを出す言語の候補

問い: Lean の出力も Rocq の出力も遅い。複雑なコードを書きつつ証明もでき、Rust や C に匹敵するコードを生成できるものとして、何が候補に残るか。

調べた日: 2026-12-20。出典は末尾にまとめた。Web で確かめていない記述には「(記憶による)」と付けた。

## 0. 結論

| 条件 | 候補 | 速度の根拠 |
|---|---|---|
| Rust をそのまま書いて、Rust の速さのまま証明したい | **Verus** | 検証したコードは普通の Rust で、rustc がコンパイルする。計測でも手書きの Rust と同じ速さだった |
| 依存型の表現力を最大限ほしい。出力は C か Rust | **F\* + Pulse (旧 Low\*)** → KaRaMeL で C、または Rust 抽出 | HACL\* は手書き C の暗号ライブラリと同等 (Low\* の論文) |
| 証明は Lean で書きたい | **Rust + Charon/Aeneas (または hax)** | 実行するのは元の Rust。Lean は証明にだけ使う |
| 産業で使える成熟度がほしい | **SPARK (Ada)** | 実行時エラーがないと証明したあと実行時検査を外せる。C と同程度とする利用者の報告 (AdaCore) |
| 書きやすさ優先で、少し遅くてよい | **Dafny → Rust** | 10 本中 9 本でネイティブ Rust の 22% 以内の遅さ、2 本は同等 (POPL 2025 の Dafny ワークショップ論文) |

まだ若いが追う価値が高いもの (§3.10, §3.11):

- **Anneal (google/anneal):** Rust の MIR を Lean に書き写し、MIR の意味論の上で証明する。Rattle に一番近い設計だが、alpha 版で、今はスカラーのコードしか扱えない。
- **inlean:** Rust の中に Lean を書くと、ビルド時に証明を検査し、Lean のコードを Rust に変換する。スカラーのコードは Rust の速さになりうる。

ここから外れるもの:

- **Lean / Rocq / Agda / Idris2 をそのままコンパイルする道**は、どれも「一様な箱詰め表現 + GC か RC」から抜けられない。
  - 速くなる余地はある。それでも Rust 並みには届かない。
- **MoonBit prove** は有望だが、まだ実験段階にある。速さは Rust に近い (測った。0.5〜1.9x) が、証明が浅い。
  - 既定では整数を無限精度で扱うので、オーバーフローは証明の外になる。証明済みの事後条件が実行時に破れる例を作れた。
    - 同梱の機械整数の prelude に差し替えれば、オーバーフローも証明の中に入る。ただし、ドキュメントに無い隠し機能である。
  - 書き換え前の状態を仕様に書けないので、in-place の quicksort の正しさは書けなかった。
    - 結果と証明書を返し、検査器を証明する形なら、ソートの正しさまで証明できた ([MOONBIT.md](MOONBIT.md) の「現状」)。
- **OCaml + Why3** の速さは OCaml 止まりになる。
  - Why3 から C への抽出は、C に近い部分集合でしか使えない (WhyMP)。
- **ATS** は設計としては理想に近いが、ATS3 はまだリリースされていない。

一言でまとめると、「証明する言語」と「実行する言語」を分けたものが残る。

- 同じ言語で両方をやるのは Verus、SPARK、Rattle。どれも、証明の対象が低水準の言語そのものになっている。
- F\* は 1 つの言語の中に、低水準のサブセット (Low\* / Pulse) を持っている。

## 1. 何が速さを決めるか

C や Rust に並ぶには、次の 5 つが要る。

1. **値の表現が型ごとに決まる。** 構造体を箱に入れず、ジェネリクスを単相化し、配列は要素を詰めて並べる。
2. **メモリ管理が安い。** 所有権かリージョンで管理し、GC も RC もない状態が理想。
3. **破壊的更新ができる。** 永続データ構造をコピーせずに書き換えられる。
4. **機械整数がそのまま使える。** オーバーフローしないことを証明して、実行時の検査を消す。
5. **成熟した最適化器を通る。** gcc / clang / LLVM / rustc。

依存型の証明系 (Lean, Rocq, Agda, Idris2) は、核が「型の付いた純粋な λ 計算」になっている。そのため 1〜3 を満たせない。

| 言語 | 実行の仕組み | 遅くなる主な理由 |
|---|---|---|
| Lean 4 | C に出力し、RC で管理する。一意参照なら in-place 更新 (reset/reuse) | 多相の値は `lean_object*` に箱詰めされる。特殊化は `@[specialize]` を付けた場所だけ。`Nat` は多倍長 (記憶による)。新しい LCNF バックエンドは 4.30 で完成したが、改善は「バイナリが約 15% 小さく、全体にわずかに速い」程度 |
| Rocq | OCaml へ抽出する | 証明を消しても、データ構造は Rocq の帰納型のまま残る (`nat` や `positive` など)。両端キューの論文では、抽出したコードが手書きの約 300 倍遅く、計算量も崩れた |
| Agda | MAlonzo が Haskell へ出力する | `unsafeCoerce` だらけの Haskell になり、GHC が最適化しにくい。agda2hs の出力のほうが速いという 2026 年の比較がある |
| Idris2 | 既定は Chez Scheme。C (RefC) もある | GC がある。RefC は公式文書が「Scheme 版より遅い」と書いている |

Lean の遅さは、コンパイラの出来ではなく値の表現に原因がある。新しいコンパイラが完成しても、この差は埋まらない。

## 2. 4 つの戦略

| 戦略 | 実行するもの | 証明するもの | 例 |
|---|---|---|---|
| A. 速い言語そのものを検証する | Rust / Ada / C | 同じソースに書いた仕様と証明 | Verus, SPARK, Creusot, Frama-C, VeriFast |
| B. 速い言語を証明系へ翻訳して証明する | Rust | 翻訳した純粋関数 (Lean / Rocq / F\*) | Aeneas (Charon 経由), hax |
| C. 証明系の中の低水準サブセットを抽出する | 抽出した C / Rust / アセンブリ | 証明系の中の低水準プログラム | F\* の Low\* / Pulse, Why3 → C, Rocq の Bedrock2 / Rupicola / Fiat Crypto, Jasmin |
| D. 証明できる言語をそのままコンパイルする | その言語の出力 | その言語の中の証明 | Lean, Idris2, Agda, ATS, CakeML, Dafny, MoonBit prove |

Rust や C の速さが出るのは、A・B・C の 3 つだ。D で例外的に速いのは、線形型を持つ ATS と、Rust に出力する Dafny くらいだ。

Rattle は A と同じ形をしている。証明の対象が MIR で、MIR から機械語までのバックエンドも検証されている。A の信頼基盤から、コンパイラ (rustc / gcc) を外したものと言える。

## 3. 候補ごとの評価

### 3.1 Verus (Rust + SMT)

- **仕組み:** Rust のソースに `requires` / `ensures`、ゴーストコード、`tracked` (線形なゴースト権限) を書く。SMT で検証したあと、仕様を消した普通の Rust を rustc でコンパイルする (`verus --compile` で確認した)。
- **速さ:** Rust そのもの。
- **証明の力:**
  - 関数の正しさは SMT で自動的に示す。
  - 桁あふれしないこと、添字が範囲内であることは、何も書かなくても証明責務になる。
  - 複雑なポインタ構造や並行性は、ゴースト権限で扱う (記憶による)。
  - 2024 年の論文は、既存の方法より 3〜61 倍速く検証できると報告している。
- **状況:**
  - Microsoft と Amazon が産業で使い始めている (FMCAD 2026 チュートリアル)。
  - Microsoft の SymCrypt は、C から Rust への移植で Verus と Aeneas を併用している。
  - LLM で証明を生成する研究も多い。VeruSyn は 690 万本の検証済みプログラムを合成し、VeruSAGE はエージェントがシステム検証タスクの 80% 以上を完了すると報告している。
- **弱み:**
  - 使える Rust は部分集合で、trait や closure まわりに制限がある (記憶による)。
  - 数学を深く使う証明は SMT に向かない。
- **計測 (2026-12-20、[bench/](bench/README.md)):** 5 つの題材すべてで、手書きの Rust と同じ速さ (0.9〜1.1x) だった。
  - 証明させたこと: すべての算術が桁あふれしないこと、添字が範囲内であること、停止すること。二分探索では、結果が lower bound であることまで示した。
  - 安全性と停止性だけなら、注釈は実行コードの 6 割ほどで済み、検証は約 1.2 秒で終わる。
  - quicksort では、結果が整列していて元の列の並べ替えであることまで、実行コードを変えずに証明した。sort の部分の注釈は 20 行から 153 行に増え、実行コードの 2.4 倍になった。検証は約 1.6 秒。
  - 最初の検証で、手書きの Rust では黙って通っていた桁あふれ (`i * i`、`j + step`) が 5 件見つかった。
- **判定: 残る。** 「複雑なコードを書きつつ、Rust の速さ」に一番素直に答える。

### 3.2 F\* (Low\* / Pulse → C / Rust)

- **仕組み:**
  - F\* は依存型 + SMT + タクティクの言語。
  - その中に C に近いサブセットとして、Low\*、さらにその後継で分離論理を持つ Pulse がある。
  - KaRaMeL で C に出力する。Pulse には Rust への抽出もある。
- **速さ:** 手書きの C と同等 (Low\* の論文)。
  - 実例に、暗号ライブラリ HACL\* (10 万行超) と、CBOR パーサ EverCBOR (C 版と Rust 版。CCS 2025 の distinguished artifact) がある。
- **証明の力:** 候補の中で最大。依存型で高水準の仕様を書き、低水準のコードがそれを満たすことを示せる。
  - PulseCore は、並行の分離論理を F\* の中で証明したものだ (PLDI 2025)。
- **弱み:**
  - Low\* のコードは書くのがつらい。Pulse はかなり改善している。
  - Pulse から Rust を出すときは、すべての参照が `&mut` になる (チュートリアルが今後の改善点として挙げている)。
  - 抽出器 (KaRaMeL) と C コンパイラは信頼する部品になる。
- **判定: 残る。** 証明の力が最も強い。暗号やパーサのように、仕様が数学的で、速さが必須のものに強い。

### 3.3 Rust + Charon / Aeneas (証明は Lean)

- **仕組み:**
  - Charon が safe Rust を LLBC (MIR から作った型付き IR) に変換する。
  - Aeneas が LLBC を、Lean の純粋関数に翻訳する。借用は、値を返す関数として表す。
  - hax 0.4 は Lean バックエンドを持ち、Charon と Aeneas を同梱している。
- **速さ:** 実行するのは元の Rust なので、Rust そのもの。
- **証明の力:** Lean と Mathlib をそのまま使える。
  - 2026 年には、Linux の Binder の Rust デシリアライザを Lean で証明した例がある (`sorry` なし。`size_of` についての公理 1 つだけを仮定)。
  - Rust の暗号コードを ArkLib の仕様に対して証明した報告もある。
- **弱み:**
  - safe Rust の部分集合に限られ、内部可変性などは扱いが難しい (記憶による)。
  - 翻訳器 (Charon / Aeneas) が信頼する部品になる。
  - 「Lean で書いたものが速くなる」のではない。Rust で書いて Lean で証明する。
- **判定: 残る。** Lean で証明したい人には一番近い道だ。Lean が遅い問題は、Lean のコードを実行しないことで回避している。

### 3.4 SPARK (Ada)

- **仕組み:** Ada のサブセットに契約を書き、GNATprove が Why3 経由で SMT に投げる。
  - 段階が決まっている: 初期化 → データフロー → 実行時エラーがないこと (Silver) → 関数の正しさ (Gold)。
- **速さ:** 実行時エラーがないことを証明したら、実行時検査を外せる。AdaCore は「C と同程度という利用者の報告」を挙げている。
- **証明の力:** SMT が中心で、所有権に基づくポインタも扱える (記憶による)。
  - 2026 年には、AI エージェントが書いた SPARK コードで 49,280 個の証明責務を自動で片付けた報告がある。
- **弱み:**
  - Ada のエコシステムは小さい。
  - 依存型はない。
  - `Storage_Error` (メモリ不足) は保証の外。
- **判定: 残る。** 産業での実績は一番ある。ただし、新しい言語を作る参考としての面白さは小さい。

### 3.5 Why3 / Creusot

- **Why3 → C:** WhyMP は、GMP と互換で同程度の速さの多倍長整数ライブラリを、WhyML から C に抽出したものだ。
  - 抽出器は、C に近い WhyML の部分集合しか受け付けない。
  - 証明は約 2 万行、C は約 5000 行。
- **Why3 → OCaml:** 速さは OCaml 止まりになる。「OCaml + Why3」の組み合わせはここに当たる。
- **Creusot:** safe Rust を Why3 (Coma) に翻訳する検証器。速さは Rust そのもの。
  - まだ実験的なソフトウェアで、1.0 は出ていない。
- **判定:**
  - Creusot は Verus の代わりとして残る。
  - Why3 → C は特定の用途向け。
  - OCaml + Why3 は外れる。

### 3.6 Dafny → Rust

- **仕組み:** Dafny は検証つきの言語で、いくつかの言語に出力できる。Rust バックエンドは IR を経由して Rust を出す。
- **速さ:** 10 本のベンチマーク中 9 本で、ネイティブ Rust の 22% 以内の遅さ。2 本は同等 (POPL 2025 の Dafny ワークショップ論文。著者自身の測定)。
- **証明の力:** SMT が中心で、書きやすい。
- **弱み:** 「最大 22% 遅い」が許せるかどうか。ヒープ上のデータの扱いは Rust の所有権とずれる。
- **判定: 条件付きで残る。** 速さよりも書きやすさを取るなら。

### 3.7 MoonBit prove

試した結果は [MOONBIT.md](MOONBIT.md) にまとめた。

- **仕組み:**
  - `.mbt` に実行するコード、`.mbtp` に述語・補題・モデルを書く。
  - `proof_require` / `proof_ensure` / `proof_invariant` / `proof_decrease` を使う。
  - `moon prove` が Why3 に下ろし、z3 / cvc5 / alt-ergo で証明する。MoonBit 0.9 (2026-04) で入った。Why3 はツールチェーンに同梱されている。
- **速さ (測った):** ネイティブ出力は C を経由する (`cc -O2`)。手書きの Rust と比べて次のとおり。
  - 配列を使う二分探索とソート: 0.9〜1.2x
  - ふるい: 1.4〜1.9x
  - collatz: 1.4x
  - 木: 0.5〜0.7x (Rust の `Box` より速い)
- **証明の力 (試した):**
  - 通ったもの: 添字の範囲、ループの事後条件、二分探索の正しさ、整列した配列を作ること。9 ゴールで約 1.4 秒。
  - 書けなかったもの: quicksort の整列と並べ替え。書き換え前の状態 (`old`) が無く、`proof_let` はコンパイラの内部エラーで落ちた。再帰する論理関数も書けない。
  - 整数は無限精度で扱う。`x + 1 > x` が証明でき、実行すると破れる。機械整数で検証する prelude はツールチェーンに入っているが、ドキュメントには無い。
  - ループの停止性の尺度は自動推論だけで、自分では書けない。`Int64` の数え上げ、`<=` や `&&` を含む条件などで、証明が通らなかった。推論される書き方の規則は、veri の [docs/loops.ja.md](https://github.com/mizchi/veri/blob/main/docs/loops.ja.md) にまとめた。
    - `UInt64` の割り算が通らなかったのは、範囲を書いていなかったからだった (既定の prelude は `UInt64` を上限の無い整数として扱う)。
  - 契約付きの関数の本体で使えないもの (moonc v1.0.0-rc2、2026-12-21 に確認): `return`、ビット演算、整数の型変換 (`Byte`→`Int` を除く)、`Array[T]` と `ArrayView` (長さも読めない)、core のコレクション、浮動小数点の算術。
  - 証明集の状況: moonbit-proof は 140 パッケージ、970 ゴールを証明している。ただし探索と数式が中心で、ソートは無い。
- **判定: 今は候補の手前。** 速さの条件は満たした。MoonBit を使い続けるなら、追う価値は高い。
  - 足りないのは証明の側で、機械整数の検証を正式な機能にすること、`old` と証明専用の変数、再帰する論理関数の 3 つ。
  - mizchi/veri (0.3.0、2026-11) が、ライブラリで埋められる穴の多くを埋めている。
    - 証明の中で整数の型をまたぐ射影 (`@integer.from_int` / `from_int64` / `from_uint64`) がある。
    - 整数・ビットベクトル・配列・実行時 (`runtime/*`) のパッケージを、既定の整数モデルと機械整数の prelude の両方で証明している。
    - `UInt` / `UInt64` の wrap する加減乗算・符号なしの除算と剰余・比較は、ビットベクトルとの一致まで証明済み。シフトは、コンパイラがビット演算を扱えないので無い。
    - 証明書付きのソート (`runtime/sort`) がある。元の配列を変えずに、整列した値と添字の並べ替えを返す。検査器を証明してあるので、受理した結果は元の並べ替えで整列済みだと言える。
    - 並べ替えや枠の条件を書く語彙 (`seq` の `Permut`、`bag`、`arrays/range` の `unchanged_outside` / `exchange`) がある。
    - ただし、`old` が無いことと `proof_let` の内部エラーは veri でも越えられない。配列を書き換える関数の前後の対応は、QuickCheck の差分検査に留まっている。`old` が入ったときのために、`FixedArray` を `Seq` として読み、交換が並べ替えになるという補題は用意してある。
  - 足りないものは [mizchi/veri#7](https://github.com/mizchi/veri/issues/7) にまとめた。veri の側で埋められるもの (上の証明書付きのソート、wrap する演算、ループの書き方の指針など) は 2026-12-21 までに入れ、issue を閉じた。
    - コンパイラ側の制限 (`old`、配列と `return`、ビット演算と型変換、機械整数を正式な機能にすること、ループの尺度の構文、失敗の表示) は残っている。veri の capability プローブが追跡していて、コンパイラが対応すれば検査が失敗して分かる。
  - Rattle 型の設計 (機械整数、所有権、検証済みのバックエンド) に近づくかどうかは、今後の拡張次第だ。

### 3.8 ATS

- **仕組み:** 依存型と線形型を持ち、C に出力する。GC なしでも書ける。
- **速さ:** C と同等という主張と、昔の Benchmarks Game の結果がある。
- **弱み:**
  - ATS2 の開発はほぼ止まっている (記憶による)。
  - ATS3 (Xanadu) は README で「まだリリースできる状態ではない」と書いている。
  - 学習曲線が急で、エコシステムも小さい。
- **判定:** 設計の参考としては一番近い。道具として使うのは難しい。

### 3.9 Lean / Idris2 / Agda / Rocq / CakeML

- **Lean:** 証明系としては一番使いやすい。
  - 実行時の表現が §1 の 1〜3 を満たさない。
  - 速さが要る部分を `@[extern]` で C に出すと、そこは証明の外になる。
- **Idris2:** Chez Scheme が既定。GC があり、箱詰め表現になる。
- **Agda:** MAlonzo の出力は遅い。agda2hs を使っても Haskell の速さが上限。
- **Rocq:** 抽出すると OCaml の速さになり、データ構造によってはもっと遅い。
  - 速いコードが必要なら、Rocq の中に低水準言語を作るのが本筋だ。
  - その例が Bedrock2、Rupicola (手書き C と同程度)、Fiat Crypto (Chrome の暗号コードを生成。記憶による)、Jasmin (アセンブリまで検証。記憶による)。
  - どれも特定の用途向けで、一般のアプリを書く道具ではない。
- **CakeML:** コンパイラ全体が検証されていることが価値。
  - 速さは「許容できる程度」が目標で、OCaml や MLton との直接の比較は見つからなかった。
- **判定:** どれも外れる。ただし Rocq と Lean は、「証明の中に低水準言語を作る」(C) か、「Rust を翻訳して証明する」(B) の土台としては残る。

### 3.10 Anneal (google/anneal): Rust の MIR を Lean で証明する

- **仕組み:** rustc の借用検査後の MIR を取り出し、Lean のデータ定義に機械的に書き写す。
  - Lean の中に MIR の意味論を持ち、すべての検証責務を Lean の定理として述べる。
  - 仕様は Lean のモジュールに書く。Rust 構文から仕様を作るツールもあるが、信頼しない部品という扱い。Rust のソースに直接書く構文は今後の予定。
  - `cargo anneal verify` が「何を証明し、何を仮定したか」を領収書 (receipt) として出す。
  - Charon / Aeneas は使わない。Aeneas との連携は予定にとどまる。
- **速さ:** 実行するのは普通の Rust で、rustc がコンパイルする。
- **Aeneas との違い:**
  - Aeneas は Rust を純粋関数に翻訳する。`unsafe` は扱えない。
  - Anneal は MIR の操作的意味論の上で証明する。そのため、未定義動作がないことと `unsafe` の契約を示すことを狙える。その分、証明は重くなる。
  - Anneal の MIR 意味論は、外部の参照モデル (lean-miri, MiniRust) を refine することも示そうとしている。
- **信頼する部品:**
  - MIR の取り出し、仕様の監査、領収書の整合性、MIR の意味論 (`trusted/` 以下)。
  - rustc と Lean のカーネル。
  - 独立した TCB 監査はまだ受けていない。
- **状況:** 「alpha quality」と自称する `0.2.0-alpha`。
  - 既定の Profile v1 は x86-64 Linux 上で、ポインタを使わないスカラーのコードだけを扱う。参照、スライス、構造体、ジェネリクスは拒否する。
  - 実験的な Profile v2 は、スライス、生ポインタ、`Vec`、`Box`、ペイロード付きの enum を足す。ただし Stacked / Tree Borrows はまだモデル化していない。
  - Starnix の eBPF コードや zerocopy の証明が例にある。
- **判定:**
  - 設計は Rattle の「MIR を証明する」に一番近い。違いは、バックエンドの証明がなく rustc を信頼する点だ。
  - 今は複雑なコードを書ける段階ではないが、追う価値は一番高い。
  - Lean で証明したい人には、Aeneas (書きやすいが safe Rust のみ) と Anneal (unsafe まで扱えるが今は小さい) の 2 本立てになる。

### 3.11 inlean: Lean のコードを Rust に変換して埋め込む

- **仕組み:**
  - Rust のソースに `inlean::lean! { ... }` で Lean のコードを書く。
  - `cargo build` が Lean 4.36.0 を呼び、証明を検査し、定義をコンパイルする。
  - Lean コンパイラの中間表現を Rust に翻訳し、そのブロックと置き換える。
  - `sorry`、追加の公理、`native_decide` はコンパイルエラーになる。
  - 結果は `.inlean/` にコミットできる。そうすれば、利用する側の環境に Lean は要らない。
- **方向:** Aeneas や Anneal とは逆で、**Lean で書いて Rust として実行する**。
- **速さ:**
  - 固定幅のスカラーだけを扱うブロックは、安全な Rust に展開される。そのため、数値計算の核は Rust と同じ速さになりうる。
  - それ以外のブロックは、Lean のランタイム (`lean.h`) を Rust に移植した小さなランタイムを呼ぶ。つまりヒープ上の値は、Lean と同じ箱詰め + RC の表現のままになる (展開した生成コードで確認した)。§1 の 1〜3 は、スカラー部分にしか効かない。
  - `import Inlean` を使うと、Lean の中から Rust の `Vec` / `VecDeque` / `HashMap` / `HashSet` をモデル付きで使い、そのモデルについて証明できる。コレクションの表現を Rust 側に逃がす手段になっている。
  - 公開されている速さの数字は、「`u64` を受けて返す呼び出しが Apple M1 Pro で 0.4 ns」の 1 つだけ。
- **例:** 二分探索の中点 `lo + (hi - lo) / 2` を `UInt32` で書き、`lo <= midpoint lo hi` を `grind` で証明する。
  - `(lo + hi) / 2` と書くと、和が wrap するので証明が通らず、ビルドが失敗する。
  - Lean の `UInt32` は剰余算なので、MoonBit prove の既定と違ってオーバーフローが証明の中に入る。
- **信頼する部品:**
  - Lean のコンパイラ、inlean の翻訳器とランタイム、境界での値の変換、`import Inlean` のコレクションのモデル。
  - 約 35,000 件の結果を本物の Lean と突き合わせて試験し、ランタイムは Miri で試験している。
- **状況:**
  - 0.2.1 (2026-12-16)。0.1.0 は 2026-12-05 で、公開から約 2 週間。
  - 作者は 1 人 (shergin)。MIT OR Apache-2.0。
- **計測 (2026-12-20、[bench/](bench/README.md)):** 同じ Lean のコードを、Lean で直接コンパイルしたもの・inlean・手書きの Rust で比べた。
  - `UInt64` だけのコード (collatz) は、3 つとも同じ速さ。
  - `Nat` と `Array` を使うコードは、Lean で直接コンパイルしたものと同じかそれより遅く (多くは 1.3〜1.9 倍の時間)、Rust の 2〜7 倍の時間がかかった。
  - `Array UInt64` を inlean の `Vec UInt64` に替えると、Rust の 1.2〜1.6 倍まで近づいた。
  - 小さなオブジェクトを大量に作る木は、Lean も inlean も、`Box` で書いた Rust より速かった。
- **判定:** 「Lean で書いたものを速くしたい」という最初の問いに、一番直接に答える。
  - スカラーと配列が中心の核なら有望だ。
  - 木やリストのように、Lean の帰納型をヒープに置くコードは、Lean より速くはならない。計測では Lean の 1.1〜1.6 倍の時間がかかった (それでも `Box` で書いた Rust よりは速い)。
  - 計測では、速くなるのは Lean の中で低水準のスタイル (`UInt64`、`ByteArray`、inlean の `Vec`) で書いた部分だけだった。F\* の Low\* と同じ構図になる。

## 4. 比較表

5 段階。◎ がもっとも良い。

| 候補 | 速さ | 証明の表現力 | 自動化 | 複雑なコード | 信頼基盤の小ささ | 成熟度 |
|---|---|---|---|---|---|---|
| Verus | ◎ (Rust) | ○ | ◎ (SMT) | ◎ | △ (rustc を信頼) | ○ |
| F\* + Pulse | ◎ (C / Rust) | ◎ | ○ (SMT + タクティク) | ○ | △ (KaRaMeL + cc) | ○ |
| Rust + Aeneas + Lean | ◎ (Rust) | ◎ | △ (手で証明) | ○ (safe Rust) | △ (翻訳器 + rustc) | △ |
| SPARK | ◎ (Ada) | ○ | ◎ | ○ | △ (GNAT) | ◎ |
| Creusot | ◎ (Rust) | ○ | ○ | ○ | △ | △ |
| Dafny → Rust | ○ (≤22% 遅い) | ○ | ◎ | ○ | △ | ○ |
| MoonBit prove | ○ (0.5〜1.9x) | △ (`old` なし。整数は既定で無限精度、機械整数は隠し機能) | ○ | △ (in-place 更新の正しさが書けない。証明書方式なら可) | △ | △ (実験的) |
| ATS | ◎ (C) | ○ | △ | ○ | △ | △ |
| Lean (直接) | △ | ◎ | ○ | ◎ | ○ | ◎ |
| Anneal | ◎ (Rust) | ◎ (Lean + MIR 意味論) | △ | △ (今はスカラーのみ) | ○ (rustc と MIR の取り出しを信頼) | △ (alpha) |
| inlean | ◎ (スカラー) / △ (`Nat`・`Array`。Lean 並み) | ◎ (Lean) | ○ | ○ | △ (Lean コンパイラ + 翻訳器) | △ (0.2) |
| Rattle | ◎ (O3) | ◎ (AnTT) | ○ | ◎ | ◎ (バックエンドまで証明) | △ (x86-64/Linux のみ) |

## 5. Rattle を参考に自分で作るなら

既存の候補は、どれも Rattle の一部分を持っている。

| Rattle の部品 | 既存の近いもの |
|---|---|
| Rust に近い表層と所有権 | Verus, Creusot, Aeneas (Rust そのもの) |
| 証明の対象を MIR にする | Anneal (MIR をそのまま Lean へ)、Aeneas の LLBC、Verus の VIR (記憶による) |
| 仕様を消して、普通のコンパイラに渡す | Verus → rustc、F\* → KaRaMeL → cc |
| 検証済みのバックエンド | CompCert, CakeML, Jasmin |
| 探索は信頼せず、検査器だけを証明する | CompCert のレジスタ割り当て検査 (Rideau & Leroy) |

作る順の案 (推測):

1. **表層 + 証明用 IR + 仕様の消去 + 既存コンパイラへの出力** から始める。
   - IR から Rust か C を出し、rustc や clang を信頼する。
   - これは Verus や F\* と同じ水準で、速さはすぐ手に入る。
2. **IR のインタプリタを意味論にして、出力したコードと差分テストする。**
   - Tiny Rattle の differential と同じ形 (mizchi/tiny-rattle)。
3. **最適化は「信頼しない変換 + 検査器」で足していく。**
4. **バックエンドの証明は最後に置く。**
   - Rattle は x86-64/Linux に絞ってこれをやり切った。
   - 一般のプロジェクトでは、最初からは狙わないほうがよい。

既存の道具で一番近い組み合わせは、**Rust を書く + Verus (SMT で済むところ) + Aeneas / Lean (数学が要るところ)** だ。SymCrypt がこれに近い。

## 6. 次にやること

同じ問題をいくつかの候補で書き、速さと証明の手間を測る。

- **題材:**
  - 二分探索 (オーバーフローの扱いを見る)
  - 平衡二分木 (ヒープと所有権)
  - 配列のソート (in-place 更新)
- **比較するもの:** 手書きの Rust (基準)、Verus、F\* + Pulse → C、Rust + Aeneas + Lean、Dafny → Rust、MoonBit prove、Lean (直接)、inlean (同じ Lean のコードを Lean 直接と inlean で比べる)
- **測るもの:**
  - 実行時間 (Rust との比)
  - 仕様と証明の行数
  - 検証にかかる時間
  - 証明できなかったこと

2026-12-20 に、Lean (直接)、inlean、Verus、MoonBit prove、手書きの Rust の 5 つを [bench/](bench/README.md) で測った。F\*、Aeneas、Dafny はまだ測っていない。

## 出典

2026-12-20 に Web 検索で確認した。

- MoonBit
  - [Formal Verification (MoonBit docs)](https://docs.moonbitlang.com/en/latest/language/verification.html)
  - [MoonBit 0.9 リリース](https://www.moonbitlang.com/blog/moonbit-0-9-release)
  - [moonbit-proof](https://github.com/moonbitlang-community/moonbit-proof)
  - [mizchi/veri](https://github.com/mizchi/veri)
- Verus
  - [Verus: A Practical Foundation for Systems Verification](https://www.microsoft.com/en-us/research/publication/verus-a-practical-foundation-for-systems-verification/)
  - [Practical, High-Performance Verification in Rust](https://www.microsoft.com/en-us/research/project/practical-system-verification/)
  - [Verifying Rust code with Verus (FMCAD 2026 tutorial)](https://repositum.tuwien.at/bitstream/20.500.12708/230444/1/Hance-2026-Verifying%20Rust%20code%20with%20Verus-vor.pdf)
  - [VeruSyn](https://arxiv.org/abs/2602.04910v2)
  - [VeruSAGE](https://arxiv.org/abs/2512.18436)
- Lean
  - [Lean 4.30.0 リリースノート](https://lean-lang.org/doc/reference/latest/releases/v4.30.0/)
  - [Lean 4.36.0 リリースノート](https://lean-lang.org/doc/reference/latest/releases/v4.36.0/)
- F\* / Pulse
  - [KaRaMeL](https://github.com/FStarLang/karamel)
  - [Verified Low-Level Programming Embedded in F\* (Low\*)](https://arxiv.org/pdf/1703.00053v4)
  - [Pulse extraction (F\* tutorial)](https://fstar-lang.org/tutorial/book/pulse/pulse_extraction.html)
  - [EverCBOR](https://www.microsoft.com/en-us/research/wp-content/uploads/2025/10/evercbor.pdf)
  - [PulseCore](https://www.microsoft.com/en-us/research/?p=1141099)
- Dafny
  - [Performant, Readable and Interoperable Rust from Dafny](https://popl25.sigplan.org/details/dafny-2025-papers/14/Performant-Readable-and-Interoperable-Rust-from-Dafny)
  - [Dafny の IR と Rust バックエンド](https://arxiv.org/pdf/2501.05111)
- Aeneas / hax
  - [Aeneas](https://github.com/AeneasVerif/aeneas)
  - [A Rust-to-Lean Verification Pipeline with AI Provers](https://arxiv.org/abs/2605.30106)
  - [Verifying Linux's Rust Code: From Binder To Lean 4](https://runtimeverification.com/blog/verifying-linux-rust-code-from-binder-to-lean4)
  - [hax blog 2026](https://hax.cryspen.com/blog/archive/2026/)
  - [SymCrypt の検証](https://www.microsoft.com/en-us/research/?p=1178355)
- Anneal
  - [google/anneal](https://github.com/google/anneal)
  - [How Anneal earns trust](https://github.com/google/anneal/blob/main/docs/how-anneal-earns-trust.md)
  - [Alpha guide](https://github.com/google/anneal/blob/main/docs/alpha.md)
- inlean
  - [inlean (docs.rs)](https://docs.rs/inlean/latest/inlean/)
  - [shergin/inlean](https://github.com/shergin/inlean)
- Idris2
  - [Chez Scheme Code Generator](https://idris2.readthedocs.io/en/latest/backends/chez.html)
  - [C with Reference Counting](https://idris2.readthedocs.io/en/latest/backends/refc.html)
- Why3
  - [How to Get an Efficient yet Verified Arbitrary-Precision Integer Library (WhyMP)](https://hal.archives-ouvertes.fr/hal-01519732)
- Creusot
  - [creusot-rs/creusot](https://github.com/creusot-rs/creusot)
- ATS
  - [ATS-Xanadu (ATS3)](https://github.com/qcfu-bu/ATS-Xanadu)
  - [ATS (Wikipedia)](https://wikipedia.com/wiki/ATS_(programming_language))
- Agda
  - [Adapting the MVVM pattern to C++ frontends and Agda-based backends (agda2hs と MAlonzo の比較)](https://arxiv.org/pdf/2603.24199)
  - [MAlonzo performance (メーリングリスト)](https://lists.chalmers.se/pipermail/agda/2014/006605.html)
- Rocq
  - [Verified Purely Functional Catenable Real-Time Deques (抽出したコードの速さ)](https://arxiv.org/pdf/2505.07681)
  - [Rocq extraction](https://rocq-prover.org/doc/v9.3/refman/addendum/extraction.html)
- SPARK
  - [Applying SPARK in Practice](https://docs.adacore.com/spark2014-docs/html/ug/en/usage_scenarios.html)
  - [The Prover Is the Judge](https://arxiv.org/pdf/2607.14340)
- CakeML
  - [The Verified CakeML Compiler Backend](https://resolve.cambridge.org/core/services/aop-cambridge-core/content/view/E43ED3EA740D2DF970067F4E2BB9EF7D/S0956796818000229a.pdf/the-verified-cakeml-compiler-backend.pdf)

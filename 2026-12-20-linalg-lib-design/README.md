# 2026-12-20 linalg-lib-design

## 目的

BLAS/LAPACK と同じくらい速い線形代数ライブラリを 2026 年末の今から設計するとしたら、どの言語で、どんな工夫をするか。
cuda-oxide を含む Rust エコシステム、GPGPU 前提の設計、Zig などを比較し、最近の研究を下敷きに方針を決める。

このディレクトリはまず調査ノートを置く。実装の実験は「次の実験」に挙げたものから始める。

## 結論 (暫定)

- **言語は Rust を主にする。** ただし「Rust でカーネルを手書きする」のではなく、**Rust は host 側の骨格 (API、ブロッキング、スケジューラ、ディスパッチ) を担い、マイクロカーネルは生成物にする**。
- **GPU は SIMT (cuda-oxide) より Tile モデル (cuTile Rust / Tile IR、CuTe 系) を主軸にする。** 今の GEMM 性能は Tensor Core / TMA / 非同期パイプラインで決まり、それを素直に表せるのはタイル単位の抽象だから。cuda-oxide は補助カーネル (pivot 探索、reduction、要素ごとの処理) に向く。
- **Zig は CPU 専用のマイクロカーネル研究には魅力がある** (comptime + `@Vector`)。それでも 1.0 前で言語が変わること、GPU バックエンドが未成熟なこと (NVPTX は Tier 4、SPIR-V は実験段階) から、主軸にはしない。
- 言語選びよりも効くのは次の 4 点。
  1. **マイクロカーネルの自動生成** (Exo 2 のような scheduling language、または JIT)
  2. **CPU と GPU で共通のタイル / レイアウト代数** (CuTe 流)
  3. **精度を設計の第一級要素にする** (混合精度反復改良、Ozaki 方式による FP64 エミュレーション)
  4. **LAPACK 層をタイル DAG と実行時スケジューラで組む** (PLASMA / SLATE の系譜)

## 2026 年末時点の状況

### CPU

| 項目 | 状況 |
|---|---|
| BLIS | 「マイクロカーネルだけを差し替えれば移植できる」という枠組み (5 重ループ + packing)。今でも設計の基準点。2020 年の SIAM SIAG/SC Best Paper、2023 年の Wilkinson Prize を受賞 |
| faer (Rust) | 外部 BLAS に頼らず、純 Rust の GEMM マイクロカーネルを持つ。作者は「OpenBLAS とは同等か上、MKL には負けることがある」と述べている。分解系 (LU、QR) は再帰アルゴリズムで強い。ただしベンチマークの多くは作者自身によるもの |
| Zig `gemm` (Codeberg) | 純 Zig で BLIS 流の GEMM、LU、混合精度ソルバを実装。dsgesv より 1.1〜1.6 倍速いと自己申告 |
| 行列ユニット | x86 は AMX (BF16 / INT8 / FP16 タイル)、Arm は SME/SME2 (Apple M4 は streaming mode のみ)。M4 の SME は 1 コアあたり FP32 で約 1.8 TFLOPS 出るという報告がある。小さい GEMM では JIT 生成カーネルがベンダ BLAS に勝つ例があり (Hello SME!)、大きい GEMM はまだ詰め切れていない (MpGEMM) |
| Rust `std::simd` | まだ nightly 限定 (tracking issue #86656)。stable では `core::arch` の intrinsics と `target_feature` による multiversioning を使う |

### GPU

| 項目 | 状況 |
|---|---|
| CUTLASS / CuTe | レイアウト代数 (CuTe) が事実上の標準語彙になった。CUTLASS 4 で Python の CuTe DSL (MLIR 経由) が登場し、性能は C++ 版にほぼ並ぶ (K が小さい場合はまだ遅い) |
| NVIDIA CUDA Rust | 2 本立て。**cuda-oxide** は SIMT カーネルを rustc バックエンドで PTX にする (alpha、nightly と LLVM 21 が必須)。**cuTile Rust (cutile-rs)** はタイルカーネルを Tile IR 経由で JIT コンパイルする (stable Rust で動き、mistral.rs などが既に採用) |
| CubeCL (Rust) | CUDA / ROCm / Metal / WebGPU (wgpu) に対応するマルチバックエンド。matmul などのカーネル群は cubek に分離。autotune と comptime 特殊化あり。WebGPU では Tensor Core を使えない |
| Mojo | ORNL の SC'25 論文によると、メモリ律速のカーネルは CUDA/HIP と同等、演算律速のカーネルでは差が残る。Modular は「CUTLASS と同等の matmul を少ないコードで書ける」と主張 |
| LLM によるカーネル生成 | KernelBench 系の研究が急増。ただし「GEMM や FlashAttention の最先端実装はまだ人手」という評価 (2026 年の preprint)。テンプレートのパラメータ探索に LLM を使う方向は現実的 |

### 数値手法

- **Ozaki 方式 (FP64 エミュレーション)**: 行列を低精度片に分割する、あるいは剰余系 (CRT) を使い、INT8/FP8 (さらに FP4) の Tensor Core で DGEMM を組み立てる。2025〜2026 年に論文が急増している (Ozaki II、Ozaki 2.5、FP4 版、EmuGEMM、RIKEN の GEMMul8)。FP64 演算器が細っていく GPU の流れに対する本命の答え。一方で限界を論じる論文 (arXiv 2611.13332) もある。cuBLAS のエミュレーション DGEMM が B200 で約 150 TFLOPS という数字は二次情報で、未検証。
- **混合精度反復改良**: 低精度で LU を取り、FP64 で残差を反復改良する。HPL-MxP はこれをベンチマークにしたもの。LAPACK 層は「精度の異なる GEMM を差し替えられる」前提で設計すべき。

### LAPACK 層の組み方

- LAPACK 本来の blocked アルゴリズムはパネル分解が逐次的で、並列性に限りがある。
- PLASMA → DPLASMA / SLATE は、タイルアルゴリズムと DAG スケジューラ (QUARK、OpenMP task、PaRSEC、StarPU) で CPU と GPU を混ぜて使う。
- 未解決の問題:
  - 小さい L3 演算では DAG 構築のコストが目立つ。
  - CPU と GPU に同じタイルサイズを使うと不利。
  - GPU の速度は一定ではない。
- faer のような再帰 (cache-oblivious 寄り) のアルゴリズムは、共有メモリ CPU では単純で強い。

## 言語比較

| 観点 | Rust | Zig | C++ (+CUTLASS) | Mojo |
|---|---|---|---|---|
| CPU マイクロカーネル | intrinsics は stable、`std::simd` は nightly。マクロや build.rs で生成できる | comptime と `@Vector` が最も素直。インライン asm も扱いやすい | 定番。テンプレート地獄 | SIMD 型と parametric 機能は強い |
| GPU | NVIDIA 公式 (cuda-oxide、cutile-rs)、CubeCL でマルチベンダ | SPIR-V バックエンドは実験段階、NVPTX は Tier 4 | CUTLASS、HIP。最も成熟 | NVIDIA と AMD の両方に対応。言語と処理系の持続性に不安 |
| 安全性 / API | 借用で行列ビューのエイリアスを静的に排除できる (BLAS の典型的なバグ源) | 手動 | 手動 | 中間 |
| C ABI / 既存資産との互換 | `extern "C"` で BLAS/LAPACK ABI を出せる | 最も楽 | 楽 | 弱い |
| 言語の安定性 | 安定 | 0.x で破壊的変更あり | 安定 | まだ変化中 |
| エコシステム | faer、ndarray、burn、candle が使い手になる | 小さい | 最大 | Modular 中心 |

Rust を選ぶ理由は次の 3 つ。

1. host 側の複雑さ (ビュー、ストライド、スケジューラ、エラー処理) を安全に書ける。
2. NVIDIA が公式に Rust で GPU を書く道を用意した。
3. faer が「純 Rust でも BLAS 級に届く」ことを実証済み。

カーネルの中身は、どの言語を選んでも最終的に「生成されたもの」になるので、そこで言語の差は小さい。

## 設計案

```
┌──────────────────────────────────────────────────────────┐
│ API 層: 型付きビュー (shape/stride/layout 型) + BLAS/LAPACK C ABI 互換 shim │
├──────────────────────────────────────────────────────────┤
│ LAPACK 層: タイルアルゴリズム (LU/QR/Cholesky/固有値)                     │
│   - 共有メモリ: 再帰分割 / 異種環境: タイル DAG + work-stealing          │
│   - 精度ポリシー: 低精度分解 + FP64 反復改良を標準経路に                 │
├──────────────────────────────────────────────────────────┤
│ L3 層: BLIS 流 5 重ループ + packing (CPU) / CTA タイル + パイプライン (GPU) │
│   - ブロッキングパラメータはインストール時か初回実行時に autotune         │
│   - batched / small-GEMM は JIT 経路 (LIBXSMM / Hello SME 流)             │
├──────────────────────────────────────────────────────────┤
│ レイアウト代数: CuTe 流の (shape, stride) 合成を CPU/GPU 共通で持つ       │
├──────────────────────────────────────────────────────────┤
│ マイクロカーネル (生成物)                                                │
│   AVX-512 / AMX / NEON / SME2 / cuTile(Tile IR) / HIP / SPIR-V           │
│   + Ozaki エミュレーション (INT8/FP8 → FP64) を DGEMM バックエンドの一つに │
└──────────────────────────────────────────────────────────┘
```

### 主な工夫

1. **マイクロカーネルを手書きしない。** BLIS が「ISA × 精度 × タイル形状」ごとに書いているアセンブリを、Exo 2 のような scheduling 記述から生成する。Rust なら `build.rs` か proc-macro で生成する。LLM はテンプレートのパラメータ探索や新 ISA への移植の補助に使う。
2. **レイアウトは型で持つ。** row-major / col-major / 転置 / ストライドを型と実行時値の両方で表し、「BLAS の column-major 前提」から解放する。そのうえで、互換 shim として cblas / LAPACKE の ABI を出す。
3. **行列ユニット (AMX、SME、Tensor Core) を主経路として扱う。** SIMD FMA は fallback と見なす。タイルレジスタの形 (例: AMX の 16×64B) から逆算して packing フォーマットを決める。
4. **精度を API に出す。** `gemm::<f64>().accuracy(Faithful)` のように「要求精度」を指定させ、実装側がネイティブ FP64 と Ozaki のどちらを使うか (Ozaki なら剰余の数 N も) を選ぶ。混合精度反復改良は行列積ではなく `AX = B` の解き方なので、GEMM ではなくソルバ (`solve` / `gesv`) 側の精度方針として同じように選ばせる。
5. **LAPACK 層は 2 系統持つ。** CPU 単体では再帰アルゴリズム (シンプルで速い)、CPU と GPU の異種環境ではタイル DAG を使う。DAG のオーバーヘッドが効く小さい問題は、batched カーネルに逃がす。
6. **検証を設計に組み込む。** 参照実装との一致だけでなく、後退誤差 `‖PA - LU‖ / (‖A‖ u n)` (P は行置換) を全経路で自動チェックする。`‖A‖ = 0` のときは比を使わず、`‖PA - LU‖ = 0` かどうかで判定する。Ozaki や混合精度のように「速いが壊れうる」経路の安全網になる。

## 次の実験候補 (このコンテナ: Xeon、AVX-512 + AMX あり、GPU なし)

1. **Rust による BLIS 流 DGEMM/SGEMM**。AVX-512 マイクロカーネル + packing を書き、OpenBLAS と faer に対して GFLOPS を比べる。 → [`dgemm/`](dgemm/README.md) で実施。1 スレッドでは n ≤ 2048 で faer・OpenBLAS とほぼ同等 (小行列は packing なし経路で上回る)。大きい n では OpenBLAS に 0.8〜0.95 倍。マルチスレッドは専用スレッドプールに替えて、rayon 版の 1.2〜1.9 倍、OpenBLAS と同等 (中規模) 〜 0.85 倍 (大きい n)。
2. **AMX BF16/INT8 GEMM マイクロカーネル**を Rust の intrinsics かインライン asm で書く。 → INT8 版を [`ozaki/`](ozaki/README.md) の `src/amx.rs` で実施 (stable のインライン asm)。L1 に載るとピークの 82%、L2 からは 55% 前後。
3. **CPU 版 Ozaki DGEMM**: AMX-INT8 で FP64 GEMM をエミュレートし、ネイティブ AVX-512 FP64 と速度・精度を比べる。GPU 論文の発想を CPU の行列ユニットで試す。 → [`ozaki/`](ozaki/README.md) で実施。n ≥ 2048 で N=14 (log2 M = 110) がネイティブの 1.3〜1.9 倍、N=12 なら 4 スレッドの n=4096 で 2.2 倍。小さい n では前処理と CRT が残る。前処理の剰余計算を AVX512-VNNI の積和に、CRT を AVX512-IFMA の積和にし、C への書き込みを転置 + non-temporal store にして、N=14 (1 スレッド) は n=512 で 0.83〜0.92 倍、n=1024 で 1.3〜1.4 倍、n=2048 で 1.6〜1.7 倍。INT8 GEMM は、B のブロックを L2 に置いて A をストリップで流す GotoBLAS 流のブロッキングにして、ピークの 3 割から 45% (2.5〜2.9 TOPS) に上げた。精度は指数の幅が狭い入力なら N=15 でネイティブ並みだが、幅が広い入力 (phi=4) では N=16 でも 3 桁悪い。続けて設計方針 4 の「精度を API に出す」を試作した。入力から要素ごとの誤差上界を厳密に評価し、目標精度を満たす最小の N かネイティブを選ぶ。|A||B| の下界は AMX で求める (指数の幅が狭ければ 7 bit INT8、広ければ BF16 で、厳密な値の 0.99 倍以上)。選ぶ N は後知恵の最小より 1〜2 多い。n ≥ 2048 では判定の費用込みでネイティブの 1.25〜1.9 倍 (幅が狭い入力)。幅が広い入力 (phi=2) も N=15〜16 を選び、n=4096 で 1.2〜1.5 倍。 OpenBLAS 0.3.26/0.3.34、MKL 2026.3、BLIS 0.9 / 2.0、faer と比べると、最速は MKL (1 スレッド 79〜84 GFLOPS) と OpenBLAS (4 スレッド 300〜330) で、dgemm クレートより 1〜2 割速い。その最速と比べても、自動選択は n=2048 で 1.2 倍、n=4096 で 1.45〜1.6 倍 (phi=2 では 0.95 倍と 1.17 倍)。 自動選択のネイティブ経路を差し替えられるようにし (`NativeGemm`)、MKL を入れてコストモデルもそれで較正すると、ネイティブを選ぶ小さい n でも MKL と同じ速さ (0.96〜1.06 倍) になった。 phi=2 の n=2048 のような僅差は、A と B を全部読む前に 32×32 の部分だけで r と指数の幅を見積もって決める (判定 0.4 ms でネイティブ、MKL と同等)。 BLIS は Ubuntu の 0.9.0 がこの CPU を判定できず AVX2 構成に落ちて半分の速さだったが、2.0 を skx 構成でビルドすると 1 スレッドで OpenBLAS / MKL 並み、4 スレッドで OpenBLAS の 94〜98%。 正方形以外の形では、Ozaki が最速のライブラリに勝つのは m と n がともに 2048 以上で k ≥ 1024 のときだけ (1.07〜1.42 倍)。k = 256 の更新や片側が 256〜512 の細長い形は自動選択がネイティブを選び、その判定は全部正しかった。最速のライブラリ自体が形で入れ替わる (4 スレッドの細長い形では MKL が最速の 0.72〜0.87 倍)。 そこでネイティブ経路に複数のライブラリを候補として持たせ、形のクラスごとに実際の呼び出しで試して最速のものに決めるようにした (`Auto::add_native`)。細長い形で最速のライブラリに対して、MKL に固定した版の幾何平均 0.89〜0.91 倍が 1.02 倍になった。そのためには Ozaki の時間も測って予測を補正し、負けた経路を 8・16・32 … 回目に測り直す必要があった。 ブロック LU の更新の列では、隣り合う形がノイズの範囲で別のライブラリに決まって毎回切り替わり、切り替えのたびに前のライブラリのスレッドの分を払って 1.34〜1.36 倍遅くなった。直前のライブラリが 1.1 倍以内なら使い続け、近くの形の測定も使うと、形ごとに最速のライブラリの和の 0.97〜1.00 倍 (4 スレッド) になり、2 回目以降に試す回数も 1/4〜1/5 になった。
4. **LAPACK 層: ブロック LU と solve**。差し替え可能な GEMM の上に `getrf` / `getrs` を書き、MKL / OpenBLAS の LAPACK、faer と比べる。設計方針 6 の残差チェックを全構成で回す。 → [`lu/`](lu/README.md) で実施。再帰 LU + MKL の GEMM は 1 スレッドで MKL の `dgetrf` の 0.96〜0.98 倍 (n ≥ 4096) だが、4 スレッドでは 0.4〜0.8 倍。1 スレッドのままの葉と行交換が効き、自前のスレッドで並列にすると GEMM ライブラリの待機スレッドと奪い合って逆に遅くなる (実行系を共有すべき理由)。再帰の分け方で flops の 2/3 が Ozaki 向きの形になるが、U 側の指数の幅 (BF16 の下界) や 1 回きりの形の予測外れで、利得は n = 8192 (lda = n + 8) で 0.97〜1.05 倍、n = 4096 で 0.93〜0.95 倍。lda が 2 のべき乗だと 4 スレッドで 0.80〜0.88 倍に落ちる。HPL 残差は 0.002 から 0.1 に上がる (合格は 16 未満)。続けて、dgemm クレートのプールを `dgemm::par` で外に出し、行交換、代入の葉、パネル分解 (PLASMA 型の行分割) を GEMM と同じスレッドで動かした。dgemm クレートの上の LU は 4 スレッドで 1.2〜1.9 倍になった (n = 4096 で MKL の `dgetrf` の 0.71 倍、MKL の GEMM に載せた版より速い)。MKL の GEMM と組み合わせると、2 つのスピンする実行系がぶつかって逆に遅くなる。
5. **マイクロカーネル生成器**: タイル形状と ISA を入力に Rust コードを吐く小さな generator。1 の手書き版と性能を比べる。
6. (GPU 環境が使えれば) cutile-rs の GEMM と cuBLAS を比べる。cuda-oxide では pivot 探索などの補助カーネルを書く。

## 参考資料

- NVIDIA CUDA Rust (cuda-oxide / cuTile Rust): <https://github.com/NVlabs/cuda-oxide>, <https://developer.nvidia.com/blog/introducing-cuda-rust-two-tracks-for-writing-gpu-kernels/>, <https://nvidia.github.io/cuda-rust/cutile/latest/>
- CuTe DSL: <https://docs.nvidia.com/cutlass/latest/media/docs/pythonDSL/overview.html>
- CubeCL: <https://github.com/tracel-ai/cubecl>
- BLIS: <https://github.com/flame/blis>, <https://www.cs.utexas.edu/users/flame/pubs/blis2_toms_rev2.pdf>
- faer: <https://github.com/sarah-ek/faer-rs/blob/main/paper.md>
- Zig gemm: <https://codeberg.org/TheMaskedSignal/gemm>
- Zig GPU: <https://github.com/ziglang/zig/issues/10397>, <https://ziggit.dev/t/spir-v-backend-progress-devlog/16351>
- Exo 2: <https://arxiv.org/abs/2411.07211>
- SME: Hello SME! <https://arxiv.org/pdf/2409.18779>, MpGEMM <https://arxiv.org/html/2512.21473v1>, <https://github.com/tzakharko/m4-sme-exploration>
- Ozaki: <https://www.alphaxiv.org/abs/2508.00441>, <https://arxiv.org/html/2609.09095v1>, <https://arxiv.org/pdf/2608.06812>, <https://arxiv.org/pdf/2606.25453>, <https://arxiv.org/pdf/2611.13332>
- 混合精度: Acta Numerica survey <https://www.cambridge.org/core/journals/acta-numerica/article/mixed-precision-algorithms-in-numerical-linear-algebra/43CA701BA29251B5790C653E66F46197>, HPL-MxP <https://arxiv.org/html/2509.19618v1>
- Mojo: <https://arxiv.org/abs/2509.21039>, <https://modular.com/blog/structured-mojo-kernels-part-4-portability-and-the-road-ahead>
- LLM カーネル生成: KernelBench <https://arxiv.org/abs/2502.10517>
- SLATE / タイル DAG: <https://icl.utk.edu/workshops/scheduling23/slides/sched23/YarKhan-202305-SLATE-Scheduling-Workshop-YarKhan-final.pdf>
- Rust portable SIMD: <https://github.com/rust-lang/rust/issues/86656>

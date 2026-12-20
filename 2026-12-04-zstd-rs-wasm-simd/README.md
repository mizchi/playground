# 2026-12-04-zstd-rs-wasm-simd

[shiguredo/zstd-rs](https://github.com/shiguredo/zstd-rs) の募集条件のもとで、wasm SIMD128 を前提にしたチューニングでどこまで速くなるかを試した。条件は「圧縮率を維持して性能を改善する、unsafe 禁止 / no_std / 依存 0 / Chromium 上の wasm で計測」。

対象は upstream `a91e2c6` (2026-12-04 時点の develop)。改変は [`patches/0001-wildcopy-and-simd.patch`](patches/0001-wildcopy-and-simd.patch) にまとめた。

## 結論

- upstream の計測記録にも「SIMD128 でマッチ長を 16 バイトずつ比較したら圧縮が約 4% 遅くなった」(旧実装) とある。現行実装で同じことを試すと +1.4% で、ノイズの範囲だった
- **SIMD 命令そのものの寄与は小さい** (圧縮 約 +1.5%、復号 約 +0.5%)。`+simd128` を付けてビルドするだけでは変化がない (自動ベクトル化は効かない)
- **効いたのは「16 バイト固定長の load/store を前提に書き直したこと」**。可変長コピーは wasm では `memory.copy` の呼び出しになり、短いコピーで固定費が大きい。これを wild copy に置き換えると、SIMD を無効にしたビルドでもほぼ同じだけ速くなる
- 差分テスト・fuzz・mutation testing・kani でパッチを調べ、base と結果が食い違うバグは見つからなかった。見つかったのは、実験用の presize ラッパーのメモリ増幅 (修正済み) と、wildcopy の暗黙の前提 `len >= 1` (契約に明記) である (「バグ探し」の章)
- 結果は Chromium で **圧縮 +7.9%、復号 +17.0%** (7 ラウンドすべてで base より速い)。圧縮出力は base と全バイト一致するので、圧縮率は 0.336441 のまま変わらない
- 残りの時間の大半は、Huffman / FSE のビットストリーム復号 (直列処理) と、ハッシュ表のランダムアクセス (マッチ探索) が占める。wasm SIMD には gather がないので、ここを SIMD で速くする余地はほとんどない

## Chromium での結果

HeadlessChrome 158.0.8127.88、Xeon 2.3 GHz (4 vCPU の VM)、Rust 1.95.0、wasm-bindgen 0.2.130、wasm-opt 133 (`-O3`) で計測した。
計測方法は upstream の wasm-bench に合わせた。各ファイルで 2 回ウォームアップしてから 10 回計測し、短い順で 6 番目を代表値とする。圧縮は Silesia 6 ファイル (46,855,742 バイト) の合計で、復号は 6 ファイルを連結して `zstd -1` で圧縮したフレームを使った。
1 ラウンドごとに新しいブラウザーコンテキストを開き、各反復で 4 構成を交互に実行した。合計 7 ラウンド。速度比は同じラウンド内の base との比の中央値である。

| 構成 | 内容 | 圧縮 (MiB/s) | 復号 (MiB/s) | 圧縮の速度比 | 復号の速度比 |
| --- | --- | ---: | ---: | ---: | ---: |
| `base` | upstream そのまま | 125.7 | 308.8 | - | - |
| `base-simd128` | upstream を `-C target-feature=+simd128` でビルド | 125.7 | 310.3 | -0.1% (3/7 勝) | +0.5% (4/7 勝) |
| `simd` | パッチ適用 + `+simd128` | 136.6 | 360.9 | **+7.9%** (7/7 勝) | **+17.0%** (7/7 勝) |
| `simd-nosimd` | パッチ適用、SIMD なし | 133.0 | 359.8 | +6.3% (7/7 勝) | +16.5% (7/7 勝) |

- 圧縮後の合計サイズは全構成とも 15,764,178 バイトで、全バイトが一致した。全構成で 46 MiB の往復と、`zstd -1` フレームの復号結果も照合した
- 線形メモリ (同じインスタンスで圧縮のあと復号) は base 145.00 MiB、simd 141.88 MiB だった。upstream の単独ページ計測とは条件が違う
- `.wasm` のサイズ (辞書 API を含まないラッパー) は base 86,793 B、simd 89,788 B で、+2,995 B だった
- ログ: [`results/chromium-final.log`](results/chromium-final.log)

### 段階ごとの寄与 (圧縮、7 ラウンド)

| 段階 | 変更 | base との速度比 |
| --- | --- | ---: |
| e1 | `common_prefix_len` を `i8x16.eq` + `i8x16.bitmask` で 16 バイトずつ比較する | +1.4% (4/7 勝、ノイズの範囲) |
| e2 | リテラル収集を wild copy にする (可変長の `extend_from_slice` をやめる) | +3.4% (7/7 勝) |
| e3 | 4 ストリームの頻度表を 1 回の走査で作り、ビット数の見積もりを頻度表から求める (2 回目の走査をなくす) | +4.6% (7/7 勝) |
| e4 | `BitWriter::push` で常に 8 バイトを固定長で書いてから切り詰める | +7.7% (7/7 勝) |

### 復号の途中経過

最初の版は、オフセット 16 以上のマッチを `copy_within(src..src+16, dst)` でコピーしていた。この版の復号は +8% だった。
CDP のプロファイラーで見ると、`core::slice::copy_within` が wasm ではインライン展開されておらず (self time の 10.3%)、16 バイトごとに関数呼び出しが入っていた。
16 バイトの固定長配列に読んでから書き込む形に直すと、`v128.load` + `v128.store` になり、+18% まで伸びた。
unsafe を使えない wasm では、生成コードを確かめないと wild copy の効果が出ない。

## パッチの内容

### 復号 (`src/wildcopy.rs` を新設し、`src/decoder.rs` を変更)

1. シーケンス実行の前に、出力 `Vec` を「追記上限 + 32 バイトの余白」まで 0 で広げる。以降は書き込み位置 `op` で管理し、最後に切り詰める (エラー時も切り詰める)
2. リテラルは 16 バイト単位でコピーする (読み出し元のリテラルにも 32 バイトの余白を付ける)
3. マッチのコピー
   - オフセット 16 以上: 16 バイト単位で前から順にコピーする
   - オフセット 16 未満: コピー元の先頭 `offset` バイトを周期とする 16 バイトのパターンを `i8x16.swizzle` 1 命令で作り、`16 - 16 % offset` バイトずつ進めて書き込む。SIMD なしのビルドでは、表引きでパターンを作る
4. unsafe なしで v128 を読み書きする方法: `u64x2(u64::from_le_bytes(..), ..)` で組み立て、`u64x2_extract_lane` を `copy_from_slice` で書き戻す。どちらも LLVM が `v128.load` / `v128.store` の 1 命令にまとめることを wasm-dis で確認した

ゼロ初期化 (`Vec::resize` から呼ばれる `memory.fill`) は、unsafe の `set_len` を使えないことの代償である。ネイティブの callgrind では命令数の 4.9% を占める。

### 圧縮 (`src/encoder.rs`)

上の表の e1 から e4。どれも出力を変えない変更で、圧縮出力は全バイト一致する。

## バグ探し (差分テスト / fuzz / mutation testing / kani)

パッチには unsafe がないので miri は使わず、[Rust で mutation testing / proptest / kani を組み合わせる記事](https://zenn.dev/mizchi/articles/rust-mutants-proptest-kani) の流れで調べた。パッチは「upstream と同じ結果を速く出す」ものなので、**検査の軸は base (upstream) との差分**にした。

### 見つかった問題

| 問題 | 見つけた方法 | 対応 |
| --- | --- | --- |
| **presize ラッパーで、16 バイトの入力が wasm の線形メモリを 1.5 GiB まで膨らませる。** Frame_Content_Size に 1 GiB と書くだけでよく、wasm のメモリは縮まないので残り続ける | 前回の議論 (入力由来のサイズを信じる危険) を実測で確認 | 確保量を min(FCS, ブロックヘッダーから求めた上限) にした (下記)。同じ入力でのメモリは 5.2 MiB (presize なしと同じ) |
| `wildcopy::copy_literals` / `copy_match` は `len = 0` で 16 バイト読み書きする (末尾を越える量が 15 ではなく 16 になる) | kani の反例 | 呼び出し側はリテラル長 > 0、マッチ長 ≥ 3 でしか呼ばないので実害はない。契約に `len >= 1` を明記し、`debug_assert!` を入れた |
| 複数フレームの 2 つ目以降で、フレーム先頭 (`frame_start`) を使う距離計算をどのテストも検査していなかった (upstream のテストにも、最初の差分テストにもない) | cargo-mutants の生存 mutant | 差分テストに 2 つの性質を足した (辞書付きフレームの連結、辞書 ID を省いた辞書参照フレームを別フレームの後ろに置く) |

パッチの復号・圧縮のロジックに、base と結果が食い違うバグは見つからなかった。

### presize の修正: ブロックヘッダーから上限を求める

[`wasm-bench/wasm/src/presize.rs`](wasm-bench/wasm/src/presize.rs)。ブロックヘッダー (3 バイト) を中身を復号せずにたどり、Raw / RLE ブロックはヘッダーのサイズ、Compressed ブロックは 128 KiB として合計する。複数フレームと skippable フレームも扱う。

- 事前確保量は min(FCS, ブロックからの上限)。FCS がないフレームでもブロックからの上限で事前確保できるようになった
- ブロックからの上限は「そのバイト数の入力が正当に展開しうる最大量」なので、嘘の FCS だけでは確保量を増やせない。RLE ブロックを並べれば 4 バイトで 128 KiB を宣言できる (約 32768 倍) ので、増幅が完全になくなるわけではない
- ネイティブの単体テストで、見積もりが実サイズ以上 (FCS があれば正確) であること、事前確保した容量のまま再確保が起きないこと、壊れた入力でパニックしないことを確かめた
- 速度は変わらない (Chromium 5 ラウンドで simd 比 +2.0%、5/5 勝。線形メモリ 62.75 MiB)

### 使った手段と結果

| 手段 | 内容 | 結果 |
| --- | --- | --- |
| 差分 proptest ([`verify/tests/differential.rs`](verify/tests/differential.rs)) | base と simd を別名のクレートとして並べて呼び、成功時の出力・エラーの種類・パニックの有無が一致するかを調べる。入力は公式 C 実装で作ったフレーム (レベル -7〜19、チェックサム・FCS の有無、ウィンドウサイズ、long distance matching をランダム化) と、それをビット反転・書き換え・切り詰め・削除・複製で壊したもの。辞書付き、上限付き・既存内容ありの `decompress`、圧縮出力のバイト一致も見る | 2 万ケース × 10 性質で不一致 0 ([`results/proptest-20000.log`](results/proptest-20000.log)) |
| wasm 上の差分テスト ([`verify/tests/self_differential.rs`](verify/tests/self_differential.rs)) | `i8x16.swizzle` / `i8x16.bitmask` の分岐は wasm32 + simd128 でしかコンパイルされず、ネイティブのテストでは通らない。C 実装を使わない版を wasm32-wasip1 + simd128 で Node の WASI 上で回す。fuzz の種コーパスと Silesia の再生も含む。proptest は wasm32 では `PROPTEST_CASES` を読まないので、設定を自前で読んで渡す | 5000 ケース × 3 性質と再生 842 件で不一致 0 ([`results/self-differential-wasm-simd128.log`](results/self-differential-wasm-simd128.log)) |
| 差分 fuzz ([`verify/fuzz/`](verify/fuzz/)、cargo-fuzz) | 復号 (上限付き `decompress` を含む)、辞書付き復号、圧縮の 3 ターゲット。debug assertion を有効にし、種は upstream のテスト用フレームと Silesia の断片を `zstd` CLI で様々な設定で圧縮したもの | 各 15 分で計 298 万回、不一致・パニック 0 ([`results/fuzz-*.log`](results/)) |
| cargo-mutants | パッチの差分範囲だけを mutate する (`--in-diff`)。upstream のテストと差分テストを同じ workspace に入れて走らせる。wasm 専用の分岐は `CARGO_BUILD_TARGET=wasm32-wasip1` で回す | 下表 |
| kani ([`verify/kani/`](verify/kani/)) | wildcopy の 2 関数が「1 バイトずつのコピー」と一致し、論理的な末尾を越えて読み書きする量が 15 バイト以下であることを有界検証する | 20 ハーネスすべて成功 (下記) |

ハーネス自身が効いているかは、わざと壊した実装で確かめた (記事の「harness 自体の検証」)。短いオフセットの刻み幅を 1 ずらすと 6 性質が失敗し、`SLACK` を 14 にすると正常なフレームでもパニックした (15 では通る。実際に必要な余白は 15 バイトで、32 は安全側の値)。wasm 上でも swizzle の添字を 1 つずらすと失敗した。

### mutation testing の結果

パッチの差分範囲の mutant は 224 個。

| 段階 | CAUGHT | MISSED | TIMEOUT | UNVIABLE |
| --- | ---: | ---: | ---: | ---: |
| upstream のテストと pbt だけ | 154 | 60 | 3 | 7 |
| + 差分テスト (ネイティブ) | 177 | 37 | 3 | 7 |
| + 複数フレームの性質を追加 | 179 | 35 | 3 | 7 |
| + wasm32-wasip1 + simd128 で wasm 専用分岐を検査 | 195 | 16 | 4 | 9 |

wasm 専用分岐の mutant (19 個) は、ネイティブではコンパイルされないので必ず MISSED になる (記事にある「cfg で外れたコードの mutant は MISSED に数えられる」の例)。wasm 上では 16 個 CAUGHT、1 個 TIMEOUT、2 個 UNVIABLE (`v128` に `Default` がない) になった。TIMEOUT と UNVIABLE はループが終わらない・コンパイルできない mutant で、テスト不足ではない。

最後まで残った 16 個 ([`results/mutants-survivors.txt`](results/mutants-survivors.txt)) は次のとおり。

- **等価 mutant (12 個)**: 出力 `Vec` の予約量の条件 (6)、`resize` の長さ (1)、圧縮側のリテラル高速経路の条件 (2、外れても安全な遅い経路で同じ結果になる)、`BitWriter::push` の `bytes > 0` → `>= 0` (0 バイト書いて切り詰めるだけ)、短いオフセットの刻み幅 `16 - 16 % offset` → `offset` (周期の倍数ずつ書くので正しい。遅いだけ)、書き込みループの `i < len` → `i <= len` (1 回多く書くが `SLACK` の範囲内)。最後のものは結果は変わらないが「末尾を越える量は 15 バイト以下」に反するので、kani のハーネスなら検出できる
- **エラーの種類の判定 (4 個)**: 出力上限を超えたときに `OutputTooLarge` と `BadBlockHeader` のどちらを返すかの境界。upstream のロジックをそのまま移動した行で、ブロック上限を超える壊れたブロックと、上限ちょうどの `max_output_size` と、既存内容のある出力が揃わないと区別できない

### kani

kani は CBMC (SAT ソルバ) で有界の全入力を調べる。素直に書いたハーネスは CBMC のメモリ不足で止まったので、次の順で縮めた。

1. バイトの値を記号値にしない。2 関数とも値で分岐しない (どの位置がどこに写るかは位置・長さ・オフセットだけで決まる) ので、全位置に異なる値を入れた具体的な配列で写り方を調べれば、任意のデータについて調べたことになる
2. 調べる位置 `k` を記号値にし (すべての k について成り立つことを示す)、期待値を閉じた式で書く。1 バイトずつのコピーは周期 offset の繰り返しなので `original[dst - offset + (k - dst) % offset]`。ハーネスからループがなくなる
3. `offset` を具体値にしてハーネスを分ける (`16 % offset` の除算回路が重いため)

範囲は位置・長さとも 24 以下 (短いオフセットと長いオフセットの全分岐、複数チャンクを通る)。

結果は 20 ハーネスすべて SUCCESSFUL (copy_literals 1 本、copy_match を offset 1〜17・20・24 で 19 本。1 本あたり 90〜225 秒。[`results/kani-summary.txt`](results/kani-summary.txt))。

- 証明した性質: 出力が 1 バイトずつのコピーと一致する、書き込み先の前は変わらない、論理的な末尾から 15 バイト先以降は変わらない、読み出し側はちょうど 15 バイトの余白で範囲外アクセスしない
- 途中で `len = 0` の反例が出た (上の「見つかった問題」)
- ハーネス自身の検証として、mutation testing で生き残った `while i < len` → `while i <= len` を入れると FAILED になった (`dst + len + 15` 以降が書き換わる。[`results/kani-mutant-check.log`](results/kani-mutant-check.log))。テストでは検出できない「余白の使い方」の退行を kani は検出できる
- kani は x86_64 として検証するので、wasm の swizzle 分岐ではなく表引きの分岐を見ている。swizzle 分岐は wasm 上の差分テストと mutation testing で確かめた

## 検証

| 項目 | 結果 |
| --- | --- |
| upstream のテスト (`cargo test --release --workspace`、公式 zstd C 実装との相互運用と pbt を含む) | すべて成功 |
| `cargo clippy --all-targets -D warnings` (ネイティブ) と `--target wasm32-unknown-unknown` + `+simd128` | 警告なし |
| wasm32-wasip1 + `+simd128` での lib テスト ([`scripts/test-wasm-simd.sh`](scripts/test-wasm-simd.sh)、Node の WASI で実行) | 成功。`copy_match` を offset 1〜39 × 長さ 1〜79 のすべてで、1 バイトずつのコピーと照合した |
| valgrind memcheck (往復と復号) | エラー 0 件 |
| Chromium での全バイト照合 (圧縮出力が base と一致、往復、`zstd -1` フレームの復号) | 全構成で一致 |

## ネイティブ (x86_64) での確認

ネイティブでは wasm 専用の SIMD 分岐は使われない (スカラーのフォールバックで動く)。glibc の memcpy は元から速いので、差は wasm より小さく出るはずと考えて確認した。VM のばらつきが大きいため、決定的な指標である callgrind の命令数も併せて見た。

| ツール | 圧縮 | 復号 |
| --- | --- | --- |
| callgrind (命令数) | 2,297.2 M → 2,202.9 M (-4.1%) | 1,194.2 M → 1,179.0 M (-1.3%) |
| hyperfine | 1.02 ± 0.19 倍 (有意差なし) | 1.13 ± 0.10 倍 |
| criterion (ファイル別) | 揺れが大きく判定できない | 全 6 ファイルで 12〜29% 短縮 |

- criterion の base 同士の対照実験でも、dickens に -20.7% の「改善」が出た ([`results/criterion-native-control.txt`](results/criterion-native-control.txt))。この VM ではファイル単体の変化率を信用しすぎないこと。上の復号の値は、対照実験の base と比べたもの
- 復号は命令数の減り方 (-1.3%) に比べて時間の短縮が大きい。可変長の memcpy 呼び出しと分岐が減ったためと考えられる

## upstream の未解決ボトルネック (プロファイルより)

Chromium の CDP プロファイラーで復号を見た内訳。

- JS 側の `decompress` グルー (wasm-bindgen が出力を `.slice()` で JS へコピーする) が 約 20%。upstream のベンチはこれを含めて計測しているので、ライブラリ側では減らせない
- 残りの大半は、インライン展開されたシーケンス実行、Huffman の 4 ストリーム復号、`BackwardBitReader` の peek/skip (残りビット数と溢れの管理で分岐が多い)。どれも直列の処理で、SIMD の対象ではない
- xxh64 は 約 6%。`i64x2.mul` は x86 の V8 ではエミュレーションになるため、試していない

圧縮はマッチ探索が 約 64%、ブロック構築が 約 26% である。マッチ探索の時間はハッシュ表 (最大 1 MiB) のランダムアクセスの依存チェーンで決まるので、SIMD では縮まない。

bokuweb/zstd-wasm (圧縮 約 1.6 倍、復号 約 1.9 倍) との差を埋めるには、SIMD ではなくビットリーダーとシーケンス実行の構造を見直す必要がある。

## wasm-bindgen 境界のボトルネック (追加調査)

復号のプロファイルでは、wasm-bindgen の JS グルー `decompress` が self time の 約 20% を占めていた。[mizchi/taraba](https://github.com/mizchi/taraba) のバイト列の受け渡し (Rust から JS の import を呼んで `Uint8Array` を作る) を参考に、JS の API (`decompress(Uint8Array): Uint8Array`) と Rust ライブラリの API を変えずに、どこまで削れるかを調べた。
なお taraba も `list<u8>` の戻り値は Wasm メモリから独立したバッファへコピーしており、zero-copy ではない。

この節以降の計測は、Frame_Content_Size を含むように作り直した `corpus/all.zst` を使った (upstream が使う `ZSTD_compress` の出力と同じく、展開後のサイズを宣言する)。このフレームでも、パッチの復号速度比は +17.2% で前節と同程度だった。

### 20% の正体: 戻り値のバッファのページフォルト

46,855,742 バイトを wasm メモリから JS へ取り出すコスト ([`results/js-copy-micro.log`](results/js-copy-micro.log)、[`wasm-bench/micro/js-copy.mjs`](wasm-bench/micro/js-copy.mjs)):

| 操作 | 時間 |
| --- | ---: |
| `getArrayU8FromWasm0(p, n).slice()` (wasm-bindgen の戻り値の処理) | 20.6 ms |
| 確保済みのバッファへ `set` (memcpy のみ) | 3.3 ms |
| `new Uint8Array(N)` に初めて全ページ書き込む | 18.1 ms |
| 128 KiB ずつ、キャッシュに載ったまま `set` | 20.8 〜 23.1 ms |

memcpy そのものは 3 ms で、残りの 約 17 ms は**新しく確保した JS バッファに初めて触れるときのページフォルト**である。ブロック単位で出力して、キャッシュに載っているうちに JS へ流しても縮まない。
「呼び出しごとに独立した新しい `Uint8Array` を返す」という API を守る限り、このコストは避けられない。bokuweb/zstd-wasm も `HEAPU8.slice` で同じコストを払っている。

### 試した方式

実験用のエクスポートは `wasm-bench/wasm` の feature `glue` / `presize` にまとめた (ライブラリ本体は変えていない)。

| 方式 | 内容 | API |
| --- | --- | --- |
| current | `decoder::decode` → wasm-bindgen が `.slice()` で JS にコピー | 現行 |
| presize | ラッパーで展開後のサイズを見積もり、`Vec::with_capacity(見積もり + 128 KiB)` を `Decoder::decompress` に渡す。見積もりは min(Frame_Content_Size, ブロックヘッダーから求めた上限) (最初の版は FCS だけを使い、16 バイトの入力でメモリを 1.5 GiB 確保させられた。後述のバグ探しを参照) | **同じ** |
| into | 呼び出し側が渡した (再利用する) `Uint8Array` に `set` する | 関数の追加が必要 |
| view | `memory.toResizableBuffer()` で `memory.grow` 後も detach しない view を返し、出力の解放を `FinalizationRegistry` に任せる (zero-copy) | 形は同じでも意味が変わる |
| len-only | 復号して長さだけ返す (JS への出力なし。理論上の上限を見る診断用) | - |

各構成を別インスタンスにして 7 ラウンド比べた結果 ([`results/glue-isolated.log`](results/glue-isolated.log)):

| 構成 | 復号 (MiB/s) | base との速度比 | 線形メモリ |
| --- | ---: | ---: | ---: |
| base | 326.2 | - | 142.00 MiB |
| base + presize | 328.6 | +0.7% | **62.75 MiB** |
| simd | 382.3 | +17.2% | 138.88 MiB |
| simd + presize | 384.9 | +19.4% | **62.75 MiB** |

同じインスタンスで方式を交互に実行した結果 ([`results/glue-same-instance.log`](results/glue-same-instance.log)、パッチ適用版):

| 方式 | 復号 (MiB/s) | 速度比 | 線形メモリ (1 回目 → 12 回後) |
| --- | ---: | ---: | ---: |
| current (presize 版) | 378.7 | - | 62.75 → 62.75 MiB |
| into | 439.0 | +15.5% (5/5 勝) | 62.75 → 62.75 MiB |
| len-only (上限) | 483.1 | +26.3% (5/5 勝) | 62.75 → 62.75 MiB |
| view (別の回の測定。そのときの current は presize なしで 281.6 MiB/s) | 483.6 | +72.9% | 62.75 → **555.69 MiB** |

### 判断

- **API を変えずにできることは presize で、効くのはメモリ**である。線形メモリは 142 → 62.75 MiB (-56%) になった。出力 `Vec` を 4 MiB ずつ予約して伸ばすと、dlmalloc がその場で伸ばせずに新しい領域を確保し、線形メモリが段差状に増える。upstream の計測記録が「初手復号で 141 MiB」として調べていた現象で、一度に確保するとこれが起きない
- presize の速度は、単独インスタンスでは誤差の範囲 (+0.7% / +2%) だった。同じインスタンスで先に別の処理が走り、ヒープが断片化している状態では、current だけが 281.6 MiB/s まで落ちた (同じ回の presize は 337.0 MiB/s で +19.7%)。速度の最悪値を抑える効果はある
- 速度のボトルネック (約 17 ms / 46 MB のページフォルト) は、出力バッファを使い回さない限り消えない。`decompressInto(input, output)` のような関数を足せば +15.5% になる。既存の `decompress` は変えずに済むが、API の追加にはなる
- zero-copy の view は速いが採用できない。出力の解放が GC 任せで、同期ループの 12 回で線形メモリが 555 MiB まで増えた。線形メモリは縮まないうえ、V8 は wasm 内部のメモリ使用を GC の判断材料にしない。さらに `view.buffer` が wasm メモリ全体を指すので、structured clone などで意味が変わる
- presize をライブラリ側の `decode()` に入れる手もある。ただし upstream は「入力由来のサイズを信頼せず一定量ずつ確保する」方針なので、ブロックヘッダーからの上限を使っても残る増幅 (RLE ブロックで約 32768 倍) をどこまで許すかを議論する必要がある

再現方法:

```bash
CARGO_FEATURES=presize bash scripts/build-wasm.sh simd on simd-presize && CARGO_FEATURES=presize bash scripts/build-wasm.sh base off base-presize && node wasm-bench/run.mjs --rounds 7 --decompress-only base base-presize simd simd-presize
```

```bash
CARGO_FEATURES=presize EXTRA_RUSTFLAGS="-C link-arg=--max-memory=4294967296" bash scripts/build-wasm.sh simd on glue && node wasm-bench/glue.mjs glue 5 current into len-only view
```

## 動かし方

必要なもの: rustup (Rust 1.95 は `rust-toolchain.toml` で自動導入)、`wasm-bindgen-cli 0.2.130`、Node.js と Playwright の Chromium、`zstd` CLI、hyperfine、valgrind。

```bash
cargo install wasm-bindgen-cli --version 0.2.130 --locked
```

upstream の clone、パッチの適用、コーパスと Binaryen の取得:

```bash
bash scripts/setup.sh
```

wasm のビルド (引数は 構成 / simd128 / 出力名):

```bash
bash scripts/build-wasm.sh base off base && bash scripts/build-wasm.sh base on base-simd128 && bash scripts/build-wasm.sh simd on simd && bash scripts/build-wasm.sh simd off simd-nosimd
```

Chromium での計測:

```bash
node wasm-bench/run.mjs --rounds 7 base base-simd128 simd simd-nosimd
```

Chromium の CPU プロファイル (名前セクションを残したビルドで、関数ごとの self time を集計する):

```bash
WASM_OPT_EXTRA=-g bash scripts/build-wasm.sh simd on simd-prof && node wasm-bench/profile.mjs simd-prof decompress 10
```

wasm32 + simd128 でのユニットテスト:

```bash
bash scripts/test-wasm-simd.sh
```

ネイティブの計測では、`scripts/select.sh base|simd` で計測対象を `work/current` に切り替える (Cargo は同名の path 依存を 2 つ持てないため):

```bash
bash scripts/select.sh base && (cd native-bench && cargo build --release && cargo bench --bench codec -- --save-baseline base)
```

```bash
bash scripts/select.sh simd && (cd native-bench && cargo bench --bench codec -- --baseline base)
```

`native-bench` の CLI (`compress` / `decompress` / `verify`) は hyperfine と valgrind から使う。

### バグ探し

base と simd を別名のクレート (`zstd_base` / `zstd_simd`) として `work/verify/` にコピーしてから、差分テストを回す (ケース数は `PROPTEST_CASES`):

```bash
bash scripts/prepare-verify.sh && (cd verify && PROPTEST_CASES=20000 cargo test --release)
```

同じ差分テストを wasm32-wasip1 + simd128 で回す (C 実装を使わない `self_differential` のみ):

```bash
(cd verify && CARGO_TARGET_WASM32_WASIP1_RUNNER="node --no-warnings $PWD/../scripts/wasi-runner.mjs" RUSTFLAGS="-C target-feature=+simd128" cargo test --release --target wasm32-wasip1 --target-dir ../work/target-verify-wasi-simd --test self_differential)
```

差分 fuzz (nightly と cargo-fuzz が必要。種コーパスは `seed.sh` で作る):

```bash
bash verify/fuzz/seed.sh && (cd verify/fuzz && cargo fuzz run -O -a diff_decode ../../work/fuzz-corpus/diff_decode -- -max_total_time=900 -max_len=131072)
```

cargo-mutants (upstream のテストと差分テストを同じ workspace に置く。`wasm` を付けると wasm32-wasip1 用の workspace を作る):

```bash
bash scripts/prepare-mutants.sh && (cd work/mutants && cargo mutants -p shiguredo_zstd --test-workspace true --in-diff patch.diff -j 2)
```

```bash
bash scripts/prepare-mutants.sh wasm && (cd work/mutants-wasm-ws && CARGO_BUILD_TARGET=wasm32-wasip1 RUSTFLAGS="-C target-feature=+simd128" CARGO_TARGET_WASM32_WASIP1_RUNNER="node --no-warnings $PWD/../../scripts/wasi-runner.mjs" cargo mutants -p shiguredo_zstd --test-workspace true --in-diff patch.diff -j 2 -F common_prefix_len -F short_offset_pattern)
```

kani (`cargo install --locked kani-verifier && cargo kani setup` が必要。1 ハーネスあたり約 2 分、メモリを数 GB 使う):

```bash
(cd verify/kani && cargo kani)
```

presize の見積もりの単体テスト (ネイティブ):

```bash
(cd wasm-bench/wasm && cargo test --release --lib)
```

## ディレクトリ構成

- `patches/`: upstream `a91e2c6` に対するパッチ
- `scripts/`: セットアップ、構成の切り替え、wasm のビルド、WASI でのテスト
- `native-bench/`: hyperfine / valgrind 用の CLI と criterion ベンチ
- `wasm-bench/`: wasm-bindgen ラッパー、Playwright のランナー、CDP プロファイラー
- `verify/`: base との差分テスト (proptest)、差分 fuzz (`fuzz/`)、kani のハーネス (`kani/`)
- `results/`: 計測ログ (`results/raw/` は callgrind の出力などで、git 管理外)
- `work/`, `corpus/`, `pkg/`: 生成物 (git 管理外)

# bench: Rust と Python の比較

「Rust で Python に迫る性能が出せるか」を、この実験と同じ 2 つのデータで測った。

- url：URL の文字 n-gram を 256 次元にハッシュした特徴量。学習 6 万行、テスト 4 万行（学習に使っていない URL）
- cache：キャッシュ admission の 11 次元の特徴量。60 万リクエストのうち、先頭 30% で学習し、残り 70% で評価（時系列で分割）

## 動かし方

```bash
cd ../ && DUMP_DIR=bench/data node ts/src/cache-admission.ts    # cache のデータ
cd bench/rust && RUSTC_BOOTSTRAP=1 cargo run --release -- dump-bloom   # url のデータ
RUSTC_BOOTSTRAP=1 cargo run --release -- run                           # Rust 側 (perpetual を含む。5 分ほど)
RUSTC_BOOTSTRAP=1 cargo run --release -- run-own                       # Rust 側の自前の実装だけ
cd ../.. && node bench/ts/bench.ts                                     # TS 側の自前の実装
cd ../python && uv venv .venv && uv pip install --python .venv/bin/python numpy scikit-learn lightgbm
.venv/bin/python bench.py                                              # Python 側
```

`perpetual` 2.5.0 は `#![feature(array_ptr_get)]` を使っており、stable の rustc ではビルドできない。
`RUSTC_BOOTSTRAP=1` で stable のコンパイラに nightly の機能を許可して測った。

## 結果（4 コア、Linux）

```
threads: own = 1, perpetual = rayon default (4 cores)
url    own logreg (1 thread)        train    0.26s  AUC 0.9824  1-row     282ns  batch     282ns
url    own MLP [8] (1 thread)       train    0.79s  AUC 0.9842  1-row     1.0µs  batch     1.0µs
url    perpetual budget=0.5 (123 trees) train  304.41s  AUC 0.9951  1-row   142.7µs  batch    24.9µs
cache  own MLP [16] (1 thread)      train    0.25s  AUC 0.9338  1-row      91ns  batch      91ns
cache  perpetual budget=0.5 (38 trees) train    1.38s  AUC 0.9316  1-row     4.9µs  batch     1.1µs
cache  perpetual budget=1 (72 trees) train    2.48s  AUC 0.9327  1-row    13.5µs  batch     2.7µs
```

```
python 3.13.18, numpy 2.5.5, scikit-learn 1.9.1, lightgbm 4.7.0, cores 4
url    sklearn LogisticRegression   train    0.60s  AUC 0.9842  1-row    70.9µs  batch     215ns
url    sklearn MLP (8,)             train    1.34s  AUC 0.9841  1-row    63.0µs  batch     371ns
url    lightgbm 100 trees           train    2.01s  AUC 0.9944  1-row    22.7µs  batch     1.7µs
url    sklearn HistGB               train    3.29s  AUC 0.9943  1-row   871.9µs  batch     4.0µs
cache  sklearn LogisticRegression   train    0.45s  AUC 0.9311  1-row    90.3µs  batch      26ns
cache  sklearn MLP (16,)            train    1.48s  AUC 0.9332  1-row    69.1µs  batch     115ns
cache  lightgbm 100 trees           train    0.37s  AUC 0.9332  1-row    22.7µs  batch     679ns
cache  sklearn HistGB               train    0.82s  AUC 0.9328  1-row   922.5µs  batch     1.1µs
```

```
node 22.23.5
url    own logreg (1 thread)        train    1.01s  AUC 0.9824  1-row     1.1µs  batch     1.1µs
url    own MLP [8] (1 thread)       train    3.25s  AUC 0.9849  1-row     3.4µs  batch     3.4µs
cache  own logreg (1 thread)        train    0.17s  AUC 0.9321  1-row      86ns  batch      86ns
cache  own MLP [16] (1 thread)      train    0.68s  AUC 0.9341  1-row     366ns  batch     366ns
```

```
url    own logreg (1 thread)        train    0.29s  AUC 0.9824  1-row     306ns  batch     306ns
url    own MLP [8] (1 thread)       train    0.94s  AUC 0.9842  1-row     1.3µs  batch     1.3µs
cache  own logreg (1 thread)        train    0.10s  AUC 0.9324  1-row      30ns  batch      30ns
cache  own MLP [16] (1 thread)      train    0.27s  AUC 0.9338  1-row     110ns  batch     110ns
```

上は TS（`bench/ts/bench.ts`）、下は Rust の `run-own`。

1-row は 1 行ずつ推論したときの 1 行あたりの時間で、システムの判断部品はこの使い方になる。
batch は全テスト行をまとめて推論したときの 1 行あたりの時間。

## サンプルごとの比較

### セットアップの量

| 手段 | 依存 | 入れる手順 | 大きさ・時間 | 注意 |
|---|---|---|---|---|
| TS 自前 | 0 | なし（Node 22.18 以上） | 0 | `nn.ts` 201 行を自分で持つ |
| Rust 自前 | 0 crate | なし | クリーンビルド 0.7 秒 | `lib.rs` の RNG 32 行 + MLP 132 行 |
| `perpetual` | 36 crate | `cargo add perpetual` | クリーンビルド 18.8 秒、target 95MB、バイナリ 1.7MB | nightly が必要（`RUSTC_BOOTSTRAP=1` で回避） |
| Python（scikit-learn + LightGBM） | 8 パッケージ | `uv venv` と `uv pip install numpy scikit-learn lightgbm` | venv 232MB | 推論を TS・Rust に持ち出すには別の経路が要る（ONNX など） |

### 解くまでのコード（cache の例。読み込みと時間計測を除く）

```ts
// TS 自前（nn.ts を手元に置く）
const m = new MLP([11, 16, 1], mulberry32(1));
m.fit(X, y, { epochs: 4, batchSize: 128, lr: 3e-3, rng: mulberry32(2) });
const p = m.predict(x);
```

```rust
// Rust 自前（lib.rs を手元に置く）
let mut m = Mlp::new(&[11, 16, 1], &mut Rng::new(1));
m.fit(&x, &y, 4, 128, 3e-3, &mut Rng::new(2));
let p = m.predict(&row);
```

```rust
// perpetual（列優先の f64 に並べ替える必要がある）
let xcol = col_major(&x, n, d);
let mut m = PerpetualBooster::default().set_objective(Objective::LogLoss).set_budget(0.5);
m.fit(&Matrix::new(&xcol, n, d), &y64, None, None)?;
let p = m.predict_proba(&Matrix::new(&row64, 1, d), false, false)[0];
```

```python
# Python
m = LogisticRegression(max_iter=200).fit(X, y); p = m.predict_proba(X_test)[:, 1]
b = lgb.train({"objective": "binary"}, lgb.Dataset(X, y), num_boost_round=100); p = b.predict(X_test)
```

### url（6 万行 × 256 次元のハッシュ特徴、テスト 4 万行）

| 手段 | 解けた量（AUC） | 学習 | 1 行推論 | まとめて推論（1 行あたり） |
|---|---|---|---|---|
| TS 自前 LR | 0.9824 | 1.01 秒 | 1.1µs | 1.1µs |
| TS 自前 MLP [8] | 0.9849 | 3.25 秒 | 3.4µs | 3.4µs |
| Rust 自前 LR | 0.9824 | 0.29 秒 | 306ns | 306ns |
| Rust 自前 MLP [8] | 0.9842 | 0.94 秒 | 1.3µs | 1.3µs |
| `perpetual`（budget 0.5） | 0.9951 | 304 秒 | 142.7µs | 24.9µs |
| scikit-learn LR | 0.9842 | 0.60 秒 | 70.9µs | 215ns |
| scikit-learn MLP (8,) | 0.9841 | 1.34 秒 | 63.0µs | 371ns |
| LightGBM（100 本） | 0.9944 | 2.01 秒 | 22.7µs | 1.7µs |
| scikit-learn HistGB | 0.9943 | 3.29 秒 | 871.9µs | 4.0µs |

### cache（18 万行 × 11 次元で学習、42 万行で評価）

| 手段 | 解けた量（AUC） | 学習 | 1 行推論 | まとめて推論（1 行あたり） |
|---|---|---|---|---|
| TS 自前 LR | 0.9321 | 0.17 秒 | 86ns | 86ns |
| TS 自前 MLP [16] | 0.9341 | 0.68 秒 | 366ns | 366ns |
| Rust 自前 LR | 0.9324 | 0.10 秒 | 30ns | 30ns |
| Rust 自前 MLP [16] | 0.9338 | 0.27 秒 | 110ns | 110ns |
| `perpetual`（budget 0.5） | 0.9316 | 1.38 秒 | 4.9µs | 1.1µs |
| `perpetual`（budget 1.0） | 0.9327 | 2.48 秒 | 13.5µs | 2.7µs |
| scikit-learn LR | 0.9311 | 0.45 秒 | 90.3µs | 26ns |
| scikit-learn MLP (16,) | 0.9332 | 1.48 秒 | 69.1µs | 115ns |
| LightGBM（100 本） | 0.9332 | 0.37 秒 | 22.7µs | 679ns |
| scikit-learn HistGB | 0.9328 | 0.82 秒 | 922.5µs | 1.1µs |

## 読み取れること

| 種類 | Rust | Python | 判定 |
|---|---|---|---|
| LR・小さい MLP の学習 | 自前 0.26 s / 0.79 s | sklearn 0.60 s / 1.34 s | Rust が同等以上。AUC も同じ水準 |
| LR・小さい MLP の 1 行推論 | 91 ns〜1.0 µs | 63〜90 µs | Rust が 60〜760 倍速い。Python は 1 回の呼び出しの手間が大きい |
| まとめて推論 | 91 ns〜1.0 µs/行 | 26〜371 ns/行 | ほぼ同じ。Python も中身は BLAS |
| GBDT の学習 | perpetual 1.4〜304 s | LightGBM 0.4〜2.0 s | LightGBM（C++）が 4〜150 倍速い。256 次元では perpetual が遅すぎる |
| GBDT の精度 | AUC 0.9951 / 0.9327 | AUC 0.9944 / 0.9332 | ほぼ同じ |

この 2 つのデータでは、GBDT の AUC の上乗せは小さかった（url で 0.984 → 0.995、cache ではほぼ 0）。

## 同じ問題を解く：キャッシュのヒット率（容量 0.5%）

AUC ではなく、キャッシュのヒット率そのもので比べた。
各手段のモデルを「LRU に入れるかどうか」の判断に差し込み、ML を使わない定番のキャッシュ（`moka`、`quick_cache`）とも比べる。

特徴量はキャッシュの中身に依存しない（参照回数・前回からの間隔・種別・サイズ）。
そこで各手段は全 60 万リクエストのスコアを `data/scores/` に書き、Rust の 1 つのシミュレータが同じ条件で評価する。
LRU・doorkeeper・oracle の値は、TS の実験（`ts/src/cache-admission.ts`）の値と一致した。

```bash
cd ../ && DUMP_DIR=bench/data node ts/src/cache-admission.ts && node bench/ts/bench.ts --scores
cd bench/python && .venv/bin/python bench.py --scores
cd ../rust && RUSTC_BOOTSTRAP=1 cargo run --release -- scores && RUSTC_BOOTSTRAP=1 cargo run --release -- sim
```

（この節の出力は、TTL の行を足す前のもの。最新の全体は次の節にある）

```
cache 282 MB, eval on last 70% of 600000 requests
policy                                       OHR     BHR
LRU (admit all)                           14.66%   8.08%
LRU + doorkeeper (2nd hit)                20.23%  12.86%
moka 0.12 (TinyLFU)                       35.75%  11.69%
quick_cache 0.7 (S3-FIFO)                 22.52%  15.07%
LRU + py-lightgbm p>0.5                   24.64%  16.93%
LRU + py-lightgbm p>0.2 (tuned)           25.37%  17.31%
LRU + py-sklearn-histgb p>0.5             24.91%  16.20%
LRU + py-sklearn-histgb p>0.2 (tuned)     25.39%  17.33%
LRU + py-sklearn-logreg p>0.5             25.39%  16.88%
LRU + py-sklearn-logreg p>0.1 (tuned)     24.64%  16.32%
LRU + py-sklearn-mlp16 p>0.5              26.61%  17.20%
LRU + py-sklearn-mlp16 p>0.2 (tuned)      26.01%  17.21%
LRU + rust-own-logreg p>0.5               23.85%  14.75%
LRU + rust-own-logreg p>0.1 (tuned)       23.51%  15.25%
LRU + rust-own-mlp16 p>0.5                25.41%  17.52%
LRU + rust-own-mlp16 p>0.2 (tuned)        25.54%  17.25%
LRU + rust-perpetual-b0.5 p>0.5           24.74%  16.89%
LRU + rust-perpetual-b0.5 p>0.1 (tuned)   23.75%  15.86%
LRU + rust-perpetual-b1 p>0.5             24.43%  16.51%
LRU + rust-perpetual-b1 p>0.2 (tuned)     25.80%  17.42%
LRU + ts-own-logreg p>0.5                 23.43%  14.78%
LRU + ts-own-logreg p>0.2 (tuned)         25.92%  17.03%
LRU + ts-own-mlp16 p>0.5                  25.03%  17.39%
LRU + ts-own-mlp16 p>0.2 (tuned)          24.97%  17.30%
LRU + oracle (future)                     27.13%  19.14%
```

OHR はリクエスト数で数えたヒット率（応答の速さに効く）、BHR はバイト数で数えたヒット率（裏側への転送量に効く）。
`p>0.5` は閾値を 0.5 に固定した版、`(tuned)` は学習区間（先頭 30%）の中で OHR が最大になる閾値を選び直した版。
oracle は「未来を見て、H リクエスト以内にまた来るものだけを LRU に入れる」で、admission だけの上限。追い出し方まで含めた上限ではない。
`moka` は実行ごとに少し揺れた（3 回で OHR 35.75〜36.11%）。ほかの行は毎回同じ値になる。

### 読み取れること

| 改善したいもの | 一番良かったもの | 値 | ML の admission との差 |
|---|---|---|---|
| OHR（リクエスト数） | `moka`（TinyLFU、ML なし） | 約 36% | ML の admission の最高（26.6%）より 9 ポイント高い |
| BHR（バイト数） | LRU + MLP の admission | 17.2〜17.5% | `quick_cache`（15.1%）より 2 ポイント高い。`moka` は 11.7% |

- ML の admission は、どの言語・ライブラリで作っても OHR 23.4〜26.6%、BHR 14.8〜17.5% に収まった。手段による差は、閾値とキャリブレーション（確率の出方）による差と同じくらいの大きさしかない。
- AUC がほぼ同じでも（0.931〜0.934）、閾値 0.5 で入れる量が変わり、ヒット率は 2〜3 ポイント動く。学習区間で閾値を選び直しても、一貫しては良くならなかった（区間によって分布が違うため）。
- `moka` が admission の上限（27.1%）を超えたのは、追い出し方も変えているため。頻度で追い出す相手を選び、小さくて人気のあるものを多く残すので、OHR は高いが BHR は低い。
- 結論：リクエスト数を減らしたいなら、まず `moka` を使う（ML は要らない）。転送量を減らしたいなら、LRU + 小さい MLP の admission が一番良く、作る言語はどれでもよい。

## 微分可能プログラミング：ヒット率そのものを最適化する（JAX と Rust の std::autodiff）

ここまでの ML は「H リクエスト以内にまた来るか」という近似のラベルを学習していた。
微分可能プログラミングを使うと、最適化したい量（容量の制約の下でのヒット）を直接、損失として書ける。

キャッシュを TTL（保持期間）で書き直すと、全体が微分できる式になる。
各リクエスト s に TTL_s = exp(f_θ(x_s)) を割り当て（f_θ は 11-16-1 の MLP）、次のアクセスまでの間隔を g_s とする。

| 量 | 式 | 微分できる形 |
|---|---|---|
| ヒット | g_s ≤ TTL_s なら 1 | sigmoid((log TTL_s − log g_s) / 0.25) |
| 平均占有量 | Σ size_s × min(g_s, TTL_s) / 行数 | そのまま |
| 損失 | − ヒット + 10 × max(0, 占有量 / 容量 − 1)² | そのまま |

ヒットは OHR 用（リクエスト数で数える）と BHR 用（バイトで重みづけ）の 2 通りを学習した。
学習は先頭 30% だけを使い、学習区間の外に出る間隔は「来なかった」として扱う（未来を見ない）。
学習の後、バイアスを二分探索でずらし、学習区間の平均占有量をちょうど容量に合わせた。
評価は、容量を厳密に守る TTL キャッシュ（期限の早いものから追い出す）で行った。

```bash
python/.venv/bin/python jax/ttl.py bhr && python/.venv/bin/python jax/ttl.py ohr
rustup toolchain install nightly && rustup +nightly component add enzyme
cd autodiff && RUSTFLAGS="-Zautodiff=Enable" cargo +nightly run --release -- bhr   # ohr も同様
cd ../rust && RUSTC_BOOTSTRAP=1 cargo run --release -- sim
```

JAX（jax 0.12.1）と Rust（nightly 1.102 の `std::autodiff`）で同じ損失を書き、同じ決定的な初期値から 500 ステップ学習した。

| | JAX | Rust `std::autodiff` |
|---|---|---|
| 損失を書く部分 | `terms()` と `loss()` で約 15 行（配列の演算） | `log_ttl()`・`terms()`・`loss()` で約 35 行（普通の for ループ） |
| 微分の書き方 | `jax.value_and_grad(loss)` | `#[autodiff_reverse(d_loss, Duplicated, Const, ..., Active)]` |
| ステップ 1 の損失 | −0.1367 | −0.1367 |
| 学習後（補正後）の soft BHR / OHR | 0.2297 / 0.4114 | 0.2299 / 0.4112 |
| 学習時間（500 ステップ × 18 万行） | 14.6 秒（jit、XLA） | 101〜107 秒（1 スレッド）。イテレータで書き直すと 14.1 秒（`../templates/rust-autodiff`） |
| セットアップ | `uv pip install jax` | nightly + enzyme コンポーネント、`lto = "fat"`、`RUSTFLAGS="-Zautodiff=Enable"` |

Julia の Enzyme.jl 版（`../templates/julia/diff/ttl_enzyme.jl`）も同じ損失・同じ初期値で、ステップ 1 の損失 −0.1367、実キャッシュで OHR 39.99%・BHR 8.74% になった。学習は 22〜24 秒（1 スレッド、初回のコンパイルを含む）。

キャッシュのシミュレーション（上の表と同じ条件）:

```
cache 282 MB, eval on last 70% of 600000 requests
policy                                       OHR     BHR
LRU (admit all)                           14.66%   8.08%
LRU + doorkeeper (2nd hit)                20.23%  12.86%
moka 0.12 (TinyLFU)                       35.83%  12.56%
quick_cache 0.7 (S3-FIFO)                 22.52%  15.07%
LRU + py-lightgbm p>0.5                   24.64%  16.93%
LRU + py-lightgbm p>0.2 (tuned)           25.37%  17.31%
LRU + py-sklearn-histgb p>0.5             24.91%  16.20%
LRU + py-sklearn-histgb p>0.2 (tuned)     25.39%  17.33%
LRU + py-sklearn-logreg p>0.5             25.39%  16.88%
LRU + py-sklearn-logreg p>0.1 (tuned)     24.64%  16.32%
LRU + py-sklearn-mlp16 p>0.5              26.61%  17.20%
LRU + py-sklearn-mlp16 p>0.2 (tuned)      26.01%  17.21%
LRU + rust-own-logreg p>0.5               23.85%  14.75%
LRU + rust-own-logreg p>0.1 (tuned)       23.51%  15.25%
LRU + rust-own-mlp16 p>0.5                25.41%  17.52%
LRU + rust-own-mlp16 p>0.2 (tuned)        25.54%  17.25%
LRU + rust-perpetual-b0.5 p>0.5           24.74%  16.89%
LRU + rust-perpetual-b0.5 p>0.1 (tuned)   23.75%  15.86%
LRU + rust-perpetual-b1 p>0.5             24.43%  16.51%
LRU + rust-perpetual-b1 p>0.2 (tuned)     25.80%  17.42%
LRU + ts-own-logreg p>0.5                 23.43%  14.78%
LRU + ts-own-logreg p>0.2 (tuned)         25.92%  17.03%
LRU + ts-own-mlp16 p>0.5                  25.03%  17.39%
LRU + ts-own-mlp16 p>0.2 (tuned)          24.97%  17.30%
LRU + oracle (future)                     27.13%  19.14%
TTL cache, constant TTL=1546              14.22%   7.72%
TTL cache, learned jax-bhr                24.14%  16.84%
TTL cache, learned jax-ohr                40.00%   8.76%
TTL cache, learned rust-autodiff-bhr      24.16%  16.89%
TTL cache, learned rust-autodiff-ohr      39.99%   8.74%
```

### 読み取れること

- OHR を直接最適化した TTL は 40.0% で、`moka`（約 36%）も、これまでのどの ML の admission（最高 26.6%）も、admission の上限（27.1%）も上回った。admission だけでなく「どれだけ長く残すか」まで学習しているため。
- BHR を直接最適化した TTL は 16.8〜16.9% で、近似のラベルで学習した MLP の admission（17.2〜17.5%）と同じ水準にとどまった。BHR では、目的を直接書く利点は出なかった。
- JAX と Rust は、同じ損失・同じ初期値から、ほぼ同じ結果に収束した（実キャッシュの OHR 40.00% と 39.99%）。
- この版では JAX のほうが 7 倍速かった。原因は損失を添字（`p[j * D + k]`）で書いていたことで、イテレータで書き直した `../templates/rust-autodiff` は 14.1 秒になり、JAX と同じ速さになった（`../templates/README.md`）。
- 定数の TTL（1546）は LRU とほぼ同じ（14.2%）。差はすべて、特徴量から TTL を決めたことによる。
- `moka` は実行ごとに BHR も揺れた（11.6〜12.6%）。

## OHR と BHR の両方を取る：目的を混ぜた TTL + 頻度の門番

ここまでの結果では、OHR は `moka`（約 36%）か OHR 用の TTL（40.0%）、BHR は LRU + MLP の admission（17.5%）が最高で、両方を取れる方式は無かった。
2 つの方法を足した。

1. 目的を混ぜる：TTL の損失のヒットの重みを `α × (リクエスト数) + (1 − α) × (バイト数)` にして、α を振る（`jax/ttl.py mix0.4` のように指定）。
2. 頻度の門番：学習した TTL のキャッシュに、TinyLFU と同じ考え方の入場判定を足す。追い出す相手（期限の最も早いもの）より、新しいもののこれまでの参照回数が多いときだけ入れる。参照回数は全リクエストの正確な数。

```bash
cd jax && for a in 0.2 0.4 0.6 0.8 0.9; do ../python/.venv/bin/python ttl.py mix$a; done
cd ../rust && RUSTC_BOOTSTRAP=1 cargo run --release -- sim
```

| 方式 | OHR | BHR |
|---|---|---|
| `moka` 0.12（TinyLFU） | 35.89% | 11.89% |
| `quick_cache` 0.7（S3-FIFO） | 22.52% | 15.07% |
| LRU + MLP の admission（`rust-own-mlp16`） | 25.41% | 17.52% |
| LRU + 頻度の門番（自前） | 25.08% | 13.23% |
| TTL（BHR を最適化） | 24.14% | 16.84% |
| TTL（BHR を最適化）+ 門番 | 28.53% | 16.86% |
| TTL（α=0.2）+ 門番 | 34.33% | 16.71% |
| **TTL（α=0.4）+ 門番** | **36.30%** | **16.08%** |
| TTL（α=0.6）+ 門番 | 37.92% | 15.38% |
| TTL（α=0.8）+ 門番 | 39.26% | 13.66% |
| TTL（OHR を最適化） | 40.00% | 8.76% |
| TTL（OHR を最適化）+ 門番 | 40.32% | 10.12% |

門番なしの α ごとの値は、α=0.2 が 32.30% / 16.57%、0.4 が 35.76% / 15.84%、0.6 が 38.35% / 14.27%、0.8 が 39.68% / 11.05%、0.9 が 39.95% / 8.97%。

### 読み取れること

- α=0.4 に門番を足した版は、OHR（36.30%）でも BHR（16.08%）でも `moka`（35.89% / 11.89%）を上回った。1 つの方式で両方を取れた。
- α を 0（BHR）から 1（OHR）へ動かすと、OHR と BHR の取り合いがなめらかに動く。目的を損失に直接書いているので、どこを取るかを α 1 つで選べる。
- 頻度の門番は、ほとんどの α で両方か片方を上げた（特に OHR 寄りの α で BHR を 1〜3 ポイント戻す）。
- BHR の最高は、まだ LRU + MLP の admission（17.52%）。α=0.2 + 門番はそれに 0.8 ポイント届かないが、OHR は 9 ポイント高い。
- 自前の「LRU + 頻度の門番」は 25.08% で、`moka` の約 36% に届かなかった。`moka` は門番だけでなく、入場待ちの窓などで差をつけていると考えられる（中身は確かめていない）。

## 頑健性・門番の分解・実トレース（`robust/`）

「学習 TTL + 頻度の門番が moka を両方で上回る」は、ここまで合成トレース 1 本・容量 0.5% でしか確かめていなかった。条件を広げて確かめた。

```bash
python3 robust/run.py                        # 合成トレース 3 本 × 容量 5 通り（20 分ほど）→ robust/RESULT.md
python3 robust/gates.py                      # 門番の要素を 1 つずつ moka に寄せる → robust/GATES.md
../bench/python/.venv/bin/python robust/real.py   # 実トレース 3 本 × 容量 2 通り（40 分ほど）→ robust/REAL.md
```

### 合成トレース：15 条件（`robust/RESULT.md`）

- 学習 TTL（α=0.4）+ 門番（追い出し候補と 1 つずつ比べる）は、15 条件中 13 条件で moka（3 回の最大値）を OHR・BHR の両方で上回った。負けた 2 つは最小の容量 0.25% で、OHR が 1 ポイント未満届かなかった。
- 容量が大きいと `quick_cache` が強い。容量 5% では BHR で学習 TTL（39〜41%）を上回る（41.5〜43.4%）。

### 門番の分解（`robust/GATES.md`）

| 学習 TTL（α=0.4）に付ける門番 | moka に両方で勝った条件 | OHR の差の平均 | BHR の差の平均 |
|---|---|---|---|
| 1 つずつ比べる・正確な数（これまで） | 13/15 | +2.65 | +5.07 |
| 合計で比べる | 15/15 | +3.53 | +3.88 |
| 合計 + 半分に + 上限 15 + スケッチ（moka 相当） | 15/15 | +3.44 | +3.54 |

- 追い出し候補の参照回数を「合計」で比べると、全 15 条件で両方に勝った。
- moka と同じ近似（4 ビットのスケッチ、上限 15、定期的に半分）にしても 15/15 のまま。門番はメモリの上限を決めて作れる。
- 同じ moka 相当の門番を LRU に付けても、本物の moka より OHR が平均 4.7 ポイント低かった。差の残りの原因は分からない（moka の中身は `moka` の節を参照）。

### 実トレース（`robust/REAL.md`）

CMU PDL が公開しているトレース（[cacheDatasets](https://ftp.pdl.cmu.edu/pub/datasets/twemcacheWorkload/cacheDatasets/)、oracleGeneral 形式）の先頭 200 万リクエストで比べた。
実トレースには種別・クライアントが無いので、特徴量はサイズ・これまでの参照回数・前回からの間隔だけ。

| トレース | 中身 | オブジェクト | 平均サイズ | 一度きりの割合 |
|---|---|---|---|---|
| meta_reag | Meta の CDN | 735,733 | 8.7 MB（巨大なものが混ざる。中央値は約 27 KB） | 27.2% |
| wiki_2019t | Wikipedia の CDN（テキスト） | 877,316 | 34 KB | 30.6% |
| twitter_c52 | Twitter のインメモリ KV | 446,548 | 247 B | 11.0% |

meta_reag には、サイズが uint32 の最大値（4294967295）の記録が 0.4% あり、実際のサイズではないので除いた。

OHR / BHR（%）。学習 TTL は各条件で一番良かった変種（α と門番の組み合わせ）を載せた。全部の値は `robust/REAL.md`。

| トレース | 容量 | LRU | moka | quick_cache | 学習 TTL（OHR が最高の変種） | 学習 TTL（BHR が最高の変種） |
|---|---|---|---|---|---|---|
| meta_reag | 0.5% | 51.3 / 92.4 | 44.9 / 2.9 | 50.7 / 91.8 | 56.6 / 58.0 | 53.1 / 90.0 |
| meta_reag | 2% | 55.3 / 94.6 | 48.3 / 15.3 | 54.8 / 94.4 | 57.6 / 94.4 | 54.7 / 94.8 |
| wiki_2019t | 0.5% | 7.5 / 9.2 | 8.8 / 9.9 | 10.3 / 14.1 | 12.6 / 15.4 | 11.7 / 17.4 |
| wiki_2019t | 2% | 15.1 / 19.7 | 17.0 / 21.5 | 19.5 / 27.6 | 21.0 / 28.1 | 19.8 / 29.1 |
| twitter_c52 | 0.5% | 46.0 / 49.8 | 42.6 / 38.4 | 44.4 / 47.1 | 51.8 / 46.5 | 50.4 / 48.7 |
| twitter_c52 | 2% | 57.0 / 61.0 | 53.1 / 50.4 | 57.6 / 60.1 | 60.9 / 58.4 | 59.9 / 59.4 |

- **学習 TTL は、6 条件すべてで OHR が最高。BHR も 3 条件（wiki の 2 つと meta の 2%）で最高。** 残りの 3 条件では LRU の BHR が最高で、学習 TTL は 1〜2 ポイント（meta の 0.5% は 2.4 ポイント）届かない。
- **実トレースでは moka が一番の相手ではない。** moka は 6 条件のどれでも、ほかの方式のどれかに両方で負けた。
- **ただし、この表の moka は「操作のたびに保守（`run_pending_tasks`）を呼ぶ」設定で、普段の使い方と挙動が違う。** 保守をまとめて行う既定の使い方では、meta の BHR は 2.9% ではなく 48〜52% になる（`../ttlcache/README.md`）。合成トレースでは差が小さかった（OHR 35.8% と 35.2%）が、実トレース、特に巨大なオブジェクトが混ざる meta では大きく違った。実際の比べる相手としては既定の設定の値を使う。
- **門番の効き方はトレースで違う。** twitter では門番で OHR が上がるが、meta では大きいものを拒むので BHR が下がる（門番なしの学習 TTL のほうが BHR が高い）。
- wiki では、学習 TTL がほかのすべての方式を両方で上回り、未来を見た admission の上限（13.0 / 17.8）に近い。

## 測っていないこと

- PyTorch。download.pytorch.org がこの環境のネットワーク設定で塞がれていて、PyPI の wheel は CUDA の依存で大きすぎた。
- Rust から LightGBM の C ライブラリを呼ぶ場合（`lightgbm3` など）。中身は Python 版と同じ C++ なので学習速度は同等と予想するが、未計測。
- GPU。
- 実行のばらつき。各 1 回の計測。

# 微分可能プログラミング：手法と、各言語での使い方

この実験（キャッシュの TTL を、ヒット率そのものに対して最適化した）で使った微分可能プログラミングをまとめる。
手法そのものと、Python（JAX）・Julia（Enzyme.jl）・Rust（`std::autodiff`）・TS での使い方、実際に動かして分かった落とし穴を扱う。

コードは `templates/python/ttl_jax.py`・`templates/julia/diff/ttl_enzyme.jl`・`templates/rust-autodiff/src/main.rs` から写した。
数字は 4 コアの Linux での 1 回ずつの計測で、データは合成（`bench/README.md`、`templates/RESULT.md`）。

## 0. 一枚で

| 問い | 答え |
|---|---|
| 何か | 損失を普通のプログラムとして書き、そのプログラムの微分（勾配）を道具に作らせて、パラメータを勾配法で最適化すること |
| 何がうれしいか | 「H 以内にまた来るか」のような代わりのラベルを作らず、最適化したい量（容量の制約の下でのヒット率など）を直接、損失に書ける |
| 何が難しいか | 「ヒットしたか」のような段差（0 か 1）は微分できないので、なめらかな式に置き換える必要がある。置き換えた式と本物のずれは、本物で評価して確かめる |
| どの道具か | 試すなら JAX（速く、書きやすい）か Julia Enzyme.jl（普通のループで書ける）。製品の Rust に入れるなら `std::autodiff`（nightly） |
| 速さ | 同じ損失で JAX 12.0 秒、Rust 14.1 秒、Julia 15.6 秒。3 つとも同じ結果になった |
| この実験での効果 | OHR を直接最適化した TTL で 40.0%（`moka` 約 36%、代わりのラベルの ML 23〜27%）。目的を混ぜて頻度の門番を足すと、OHR・BHR の両方で `moka` を上回った |

## 1. 微分可能プログラミングとは

ニューラルネットの誤差逆伝搬は、「ネットワークという決まった形の関数」を微分する手順だった。
微分可能プログラミングは、これを任意のプログラムに広げたもの。
ループ・条件分岐・シミュレーションを含むプログラムを損失として書き、その勾配を自動微分（AD）で求める。

`nn.ts` や `lib.rs` では、逆伝搬を手で書き、数値微分で確かめた（勾配チェック）。
自動微分を使うと、この「手で書く・確かめる」が要らなくなる。
損失の形を変えるたびに逆伝搬を書き直さずに済むので、目的関数をいろいろ試せる。

### 前向きモードと逆向きモード

| モード | 1 回で求まるもの | 向いている場面 |
|---|---|---|
| 前向き（forward） | 入力 1 つの変化が、すべての出力をどれだけ動かすか | 入力が少なく、出力が多い |
| 逆向き（reverse） | 出力 1 つ（損失）が、すべての入力（パラメータ）でどれだけ動くか | 損失 1 つに、パラメータが多い |

学習は「損失 1 つ、パラメータ多数」なので、逆向きモードを使う。
逆向きモードは、順伝播の数倍の計算で全パラメータの勾配が一度に求まる。誤差逆伝搬は、逆向きモードの特別な場合。

### 自動微分の 3 つの作り方

| 作り方 | 例 | 書き方への影響 |
|---|---|---|
| 演算を記録して逆にたどる（テープ） | PyTorch の autograd | 普通に書けるが、実行のたびに記録の手間がかかる |
| 関数を追跡して変換し、まとめてコンパイルする | JAX（`grad` と `jit`、XLA） | 純粋な関数で、配列の演算として書く。値による Python の `if` は使えない（`jnp.where` などに置き換える） |
| コンパイラの中間表現（LLVM IR）を微分する | Enzyme（Julia の Enzyme.jl、Rust の `std::autodiff`） | 普通のループや代入のまま書ける。ただし書き方によって、生成される逆伝播の速さが大きく変わる（4 節） |

Enzyme は、最適化した後の LLVM IR を微分するので速い、というのが元の論文の主張（Moses & Churavy, NeurIPS 2020）。
Julia と Rust は、どちらも LLVM にコンパイルされるので、同じ Enzyme を使える。

## 2. システムの問題に使う手順

この実験の TTL を例に、手順を 6 段階で書く。

### 2.1 最適化したい量を、パラメータの式で書く

各リクエスト s に、モデル f_θ（11-16-1 の MLP）で TTL（保持期間）を割り当てる。
TTL を、アクセスのたびに更新されるキャッシュと考えると、次のアクセスまでの間隔 g_s について次が成り立つ。

| 量 | 式 |
|---|---|
| ヒット | g_s ≤ TTL_s なら 1、そうでなければ 0 |
| 占有量（バイト × 時間） | size_s × min(g_s, TTL_s) |

LRU のように「何が残っているか」が過去の全履歴に依存するキャッシュは、そのままでは微分できない。
TTL で書き直すと、各リクエストの式が独立になり、全体を配列の演算かループで書ける。
これは、LRU を「ある TTL のキャッシュ」で近似できるという、キャッシュの解析で広く使われる考え方（Che の近似）と同じ見方。

### 2.2 段差をなめらかにする

「g_s ≤ TTL_s なら 1」は段差で、微分がほとんどの場所で 0 になる。
これを sigmoid に置き換える。

```
soft_hit = sigmoid((log TTL_s − log g_s) / τ)      τ = 0.25
```

τ（温度）が小さいほど段差に近く、大きいほどなめらかになる。小さすぎると勾配が消え、大きすぎると本物とずれる。
`min` は、ほとんどの場所で微分できるので、そのまま使った。

### 2.3 制約を扱う

「平均占有量 ≤ 容量」は制約で、損失にそのままは入らない。この実験では 3 つ試した。

| 方法 | 結果 |
|---|---|
| ラグランジュ乗数を双対上昇で動かす | 占有量が容量の 0.65〜1.78 倍の間で振動し、落ち着かなかった |
| 容量を超えた分だけに二乗の罰則をかける（`10 × max(0, 占有量/容量 − 1)²`） | 安定した。採用 |
| 学習の後、出力のバイアスを二分探索でずらして、占有量をちょうど容量に合わせる | 罰則と組み合わせて採用。占有量はバイアスについて単調なので、二分探索で確実に合う |

### 2.4 未来を漏らさない

学習はトレースの先頭 30% だけで行う。
学習区間の外に出る間隔は、学習の時点では分からないので「来なかった」（∞）として扱った。
これをしないと、学習区間の後ろで来る再アクセスを見てしまう。

### 2.5 本物で評価する

なめらかにした損失で良くなっても、本物のキャッシュで良くなるとは限らない。
学習した TTL を、容量を厳密に守るキャッシュ（期限の早いものから追い出す）で評価した。

| 目的 | 学習区間の soft な値 | 本物のキャッシュ（評価区間） |
|---|---|---|
| OHR を最適化 | 0.4114 | OHR 40.00% |
| BHR を最適化 | 0.2297 | BHR 16.84% |

OHR はほぼ一致したが、BHR は soft な値（23%）より本物（16.8%）がかなり低かった。
理由は確かめていないが、soft な式では容量を平均でしか守っておらず、本物では大きいオブジェクト（バイトの大半を占める）が先に追い出されるためと考えられる。
BHR を直接最適化しても、代わりのラベルで学習した MLP（17.5%）を超えなかったのは、このずれのためかもしれない。

### 2.6 目的を混ぜる

ヒットの重みを `α × (リクエスト数) + (1 − α) × (バイト数)` にすると、α 1 つで OHR と BHR の取り合いを選べる。
α=0.4 に頻度の門番を足した版は、OHR 36.30%・BHR 16.08% で、両方とも `moka`（35.89%・11.89%）を上回った。

## 3. 各言語での使い方

同じ損失（2 節）を 3 つの言語で書いた。同じ決定的な初期値から始めると、3 つともステップ 1 の損失が −0.1367 で一致し、補正後の soft OHR は 0.4112〜0.4114 になった。

### Python：JAX

```bash
uv pip install jax        # jax 0.12.1。jax と jaxlib で約 330MB
```

損失は配列の演算で書き、`jax.value_and_grad` で値と勾配を返す関数にし、`jax.jit` でコンパイルする。

```python
def log_ttl(p, x):
    h = jax.nn.relu(x @ p["W1"].T + p["b1"])
    return h @ p["w2"] + p["b2"]


def terms(p):
    lt = log_ttl(p, Xtr)
    hit = jnp.sum(w * jax.nn.sigmoid((lt - lgtr) / TAU))
    occ = jnp.sum(ztr * jnp.minimum(gtr, jnp.exp(lt))) / TR
    return hit, occ


MU = 10.0


def loss(p):
    hit, occ = terms(p)
    return -hit + MU * jnp.square(jax.nn.relu(occ / CAP - 1.0))


grad = jax.jit(jax.value_and_grad(loss))
```

- パラメータは辞書（pytree）のまま渡せ、勾配も同じ形の辞書で返る。
- 既定は 32bit 浮動小数点。64bit で比べたいときは `jax.config.update("jax_enable_x64", True)`。
- 時間を測るときは、最初の呼び出し（コンパイル、0.2 秒）を分け、`jax.block_until_ready` で計算の終わりを待つ。
- 値による Python の `if` は書けない。分岐は `jnp.where` や `jax.lax.cond` にする。

### Julia：Enzyme.jl

```bash
julia --project=diff -e 'using Pkg; Pkg.instantiate()'   # Enzyme.jl 0.13.221。初回のプリコンパイルに約 5 分
```

損失は普通のループで書ける（`terms` は `@inbounds` 付きの for ループ）。

```julia
function loss(p, X, lg, g, z, w, cap)
    hit, occ = terms(p, X, lg, g, z, w)
    over = max(occ / cap - 1, 0.0)
    -hit + MU * over * over
end
```

`Enzyme.autodiff` に、引数ごとの扱い（activity）を指定して呼ぶ。

```julia
    _, val = Enzyme.autodiff(ReverseWithPrimal, loss, Active,
        Duplicated(p, dp), Const(Xtr), Const(lg), Const(g), Const(z), Const(w), Const(cap))
```

| 指定 | 意味 |
|---|---|
| `Duplicated(p, dp)` | p の勾配を、同じ形の配列 dp に足し込む（呼ぶ前に dp を 0 にしておく） |
| `Const(x)` | 微分しない（データ） |
| `Active`（返り値） | スカラーの返り値を微分の起点にする |
| `ReverseWithPrimal` | 逆向きモードで、損失の値も一緒に返す |

- 最初の呼び出しで、Enzyme が逆伝播のコードを生成する（約 2 秒）。
- 安定版の Julia のまま使える。

### Rust：`std::autodiff`

```bash
rustup toolchain install nightly && rustup +nightly component add enzyme
RUSTFLAGS="-Zautodiff=Enable" cargo +nightly run --release      # Cargo.toml に [profile.release] lto = "fat"
```

関数に属性を付けると、コンパイラが逆伝播の関数（ここでは `d_loss`）を生成する。

```rust
#[autodiff_reverse(d_loss, Duplicated, Const, Const, Const, Const, Const, Const, Active)]
fn loss(p: &[f64], x: &[f32], lg: &[f64], g: &[f64], z: &[f64], w: &[f64], cap: f64) -> f64 {
    let (hit, occ) = terms(p, x, lg, g, z, w);
    let over = (occ / cap - 1.0).max(0.0);
    -hit + MU * over * over
}
```

```rust
        let val = d_loss(&p, &mut dp, xtr, &lg, g, z, &w, cap, 1.0);
```

- 属性の並びは、引数ごとの扱い（Enzyme.jl と同じ意味）と、最後に返り値の扱い。
- 生成された `d_loss` は、`Duplicated` の引数の後ろに勾配の置き場（`&mut dp`）が入り、最後に返り値の起点の重み（`1.0`）を取る。返り値は損失の値。
- `#![feature(autodiff)]` が要り、nightly の実験的な機能。

**損失は、添字ではなくイテレータで書く。**
添字（`p[j * D + k]`）で書いた版は、学習 100 ステップに 17.3 秒かかった。
`split_at`・`chunks_exact`・`zip` で書き直すと 3.0 秒になった。
順伝播だけなら 13.1 ms と 10.1 ms で差は小さく、遅さはほぼ生成された逆伝播の側にあった。
`-C target-cpu=native` は効かなかった。

```rust
fn log_ttl(p: &[f64], x: &[f32]) -> f64 {
    let (w1, rest) = p.split_at(H * D);
    let (b1, rest) = rest.split_at(H);
    let (w2, b2) = rest.split_at(H);
    let mut out = b2[0];
    for ((row, b), w) in w1.chunks_exact(D).zip(b1).zip(w2) {
        let z = b + row.iter().zip(x).map(|(a, v)| a * *v as f64).sum::<f64>();
        if z > 0.0 {
            out += w * z;
        }
    }
    out
}
```

### TS

TS には、コンパイラの段階で微分する道具も、JAX のような道具も無い。この実験では次の 2 つで済ませた。

| 方法 | 中身 |
|---|---|
| 逆伝搬を手で書く | `templates/ts/tinyml.ts`。損失の形が決まっているなら十分。勾配チェック（最大相対誤差 3.07e-9）で確かめる |
| 他の言語で学習し、重みだけ読む | JAX・Enzyme.jl・`std::autodiff` が書いた TTL の重み（JSON）を `MLP.fromJSON` で読み、`Math.exp(m.predictLogit(x))` で TTL にする。学習側の TTL との差は相対 0 |

TensorFlow.js には `tf.grad` があるが、この実験では試していない。

### 試していないもの

PyTorch（この環境では取得できなかった）、Julia の Zygote.jl、Rust の burn・candle の自動微分は試していない。

## 4. 3 つの比較

| | Python（JAX） | Julia（Enzyme.jl） | Rust（`std::autodiff`） |
|---|---|---|---|
| 書き方 | 配列の演算、純粋な関数 | 普通のループ | 普通のループ（イテレータで書く） |
| 損失を書く行数 | 約 15 行 | 約 30 行 | 約 35 行 |
| 準備 | `pip install jax` | Julia の本体（1.1GB）と、初回のプリコンパイル約 5 分 | nightly + enzyme コンポーネント + `lto = "fat"` + フラグ |
| 学習（500 ステップ × 18 万行） | 12.0 秒（jit、初回のコンパイル 0.2 秒） | 15.6 秒（1 スレッド、初回の生成 1.8 秒） | 14.1 秒（1 スレッド） |
| 安定性 | 成熟 | 安定版で使える | nightly の実験的な機能 |
| 結果（実キャッシュの OHR） | 40.00% | 39.99% | 40.00% |
| 向いている使い方 | 目的関数を試す | 目的関数を試す（ループで書きたいとき） | 決まった目的を、製品と同じ Rust のバイナリで学習する |

どれで学習しても、重みは共通の JSON（`{"sizes","W","b"}`）に書き出せ、TS と Rust の推論にそのまま読める（`templates/README.md`）。

## 5. 使いどころ

### 向いている

- 最適化したい量が、判断とログから計算できる（ヒット率、転送量、遅延の合計）。
- 代わりのラベルと、最適化したい量がずれている（この実験の OHR では、代わりのラベルの ML 23〜27% に対して、直接最適化で 40.0%）。
- 複数の目的の取り合いを、重み 1 つで選びたい（OHR と BHR の α）。

### 向いていない、注意がいる

- 本物のシステムを、微分できる式で十分に近似できないとき。近似と本物のずれは、本物で評価しないと分からない（BHR では soft な値 23% に対して本物 16.8%）。
- 段差のなめらかさ（τ）や罰則の強さは、結果を動かす。いくつか試す必要がある。
- 勾配法なので、局所解に止まることがある。初期値を変えて確かめる。
- 近似の式を作るには、問題の構造の理解が要る（LRU を TTL で書き直す、など）。

## 参考

- Mathieu Blondel, Vincent Roulet, [The Elements of Differentiable Programming](https://arxiv.org/abs/2403.14606)（arXiv:2403.14606、本の草稿。[サポートサイト](https://diffprog.github.io)）
- William S. Moses, Valentin Churavy, [Instead of Rewriting Foreign Code for Machine Learning, Automatically Synthesize Fast Gradients](https://arxiv.org/abs/2010.01709)（NeurIPS 2020、Enzyme の論文）
- [Rust の `core::autodiff`（nightly のドキュメント）](https://doc.rust-lang.org/nightly/core/autodiff/index.html)、[rustc-dev-guide：autodiff のインストール](https://rustc-dev-guide.rust-lang.org/autodiff/installation.html)
- [Adaptive TTL-Based Caching for Content Delivery](https://arxiv.org/abs/1704.04448)（TTL キャッシュと Che の近似の背景）

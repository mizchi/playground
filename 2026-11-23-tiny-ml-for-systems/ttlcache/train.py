"""TtlCache の TTL モデルを学習する (JAX)。../templates/python/ttl_jax.py を、本番と同じ近似の特徴量に合わせたもの。

  ../bench/python/.venv/bin/python train.py <データ> [bhr|ohr|mix0.4] [特徴量のファイル名]

  <データ>          bench/data の形式のディレクトリ
  特徴量のファイル名  既定は cache_X_bounded.f32 (examples/replay.rs dump が書く、本番と同じ近似)。
                    cache_X.f32 を渡すと、全キーの正確な履歴から作った特徴量で学習する (比較用)
重みは out/<データの名前>-<目的>-<特徴量>.json に書く。TtlCache (TtlModel::from_json) がそのまま読む。
"""

import json
import os
import sys
import time
from pathlib import Path

import jax
import jax.numpy as jnp
import numpy as np

jax.config.update("jax_enable_x64", True)
DATA = Path(sys.argv[1]).resolve()
TARGET = sys.argv[2] if len(sys.argv) > 2 else "mix0.4"
XFILE = sys.argv[3] if len(sys.argv) > 3 else "cache_X_bounded.f32"
meta = json.load(open(DATA / "cache.json"))
N, D, TR, CAP, H0 = meta["n"], meta["d"], meta["train"], float(meta["capacity"]), meta["H"]

X = np.fromfile(DATA / XFILE, "<f4").reshape(N, D)
ids = np.fromfile(DATA / "cache_id.u32", "<u4")
size = np.fromfile(DATA / "cache_size.u32", "<u4").astype(np.float64)

# 次に同じ id が来るまでの間隔。学習区間 [0, TR) の外に出るものは ∞
gap = np.full(N, np.inf)
last = {}
for t in range(N - 1, -1, -1):
    n = last.get(ids[t])
    if n is not None and n < TR:
        gap[t] = n - t
    last[ids[t]] = t
Xtr, gtr, ztr = jnp.asarray(X[:TR], jnp.float64), jnp.asarray(gap[:TR]), jnp.asarray(size[:TR])
LOG_INF = 30.0
lgtr = jnp.where(jnp.isinf(gtr), LOG_INF, jnp.log(jnp.where(jnp.isinf(gtr), 1.0, gtr)))

TAU = 0.25
w_bhr, w_ohr = ztr / ztr.sum(), jnp.ones(TR) / TR
if TARGET.startswith("mix"):
    alpha = float(TARGET[3:])
    w = alpha * w_ohr + (1 - alpha) * w_bhr
else:
    w = w_bhr if TARGET == "bhr" else w_ohr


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
terms_j = jax.jit(terms)

# 初期値は Rust 版と同じ決定的な値 (乱数を使わない) にして、両者の結果を比べられるようにする
H = 16
W1 = np.array([[np.sin(1.0 + 0.7 * i + 0.3 * j) * 0.3 for j in range(D)] for i in range(H)])
# INIT_SEED を指定すると、初期値に小さなゆらぎを足す (学習結果のばらつきを測るため)
if os.environ.get("INIT_SEED"):
    W1 = W1 + np.random.default_rng(int(os.environ["INIT_SEED"])).normal(0, 0.05, W1.shape)
p = {"W1": jnp.asarray(W1), "b1": jnp.full(H, 0.1), "w2": jnp.full(H, 0.0), "b2": jnp.asarray(np.log(H0))}

lr, steps = 0.01, 500
m = jax.tree.map(jnp.zeros_like, p)
v = jax.tree.map(jnp.zeros_like, p)
t0 = time.perf_counter()
jax.block_until_ready(grad(p))  # jit のコンパイル (学習時間から分ける)
terms_j(p)
compile_s = time.perf_counter() - t0
t0 = time.perf_counter()
for k in range(1, steps + 1):
    val, g = grad(p)
    m = jax.tree.map(lambda a, b: 0.9 * a + 0.1 * b, m, g)
    v = jax.tree.map(lambda a, b: 0.999 * a + 0.001 * b * b, v, g)
    p = jax.tree.map(lambda q, a, b: q - lr * (a / (1 - 0.9**k)) / (jnp.sqrt(b / (1 - 0.999**k)) + 1e-8), p, m, v)
    if k in (1, 100, 250, 500):
        hit, occ = terms_j(p)
        print(f"step {k:>3}  loss {float(val):.4f}  soft {TARGET} {float(hit):.4f}  occupancy/capacity {float(occ) / CAP:.3f}")
train_s = time.perf_counter() - t0

# バイアスをずらして、学習区間の平均占有量をちょうど容量に合わせる (占有量は b2 について単調)
lo, hi = -20.0, 20.0
for _ in range(60):
    mid = (lo + hi) / 2
    occ = float(terms_j({**p, "b2": p["b2"] + mid})[1])
    lo, hi = (mid, hi) if occ < CAP else (lo, mid)
p = {**p, "b2": p["b2"] + lo}
hit, occ = terms_j(p)
print(f"calibrated: soft {TARGET} {float(hit):.4f}  occupancy/capacity {float(occ) / CAP:.3f}")
print(f"train {train_s:.2f}s ({steps} steps, full batch {TR} rows, jit) + compile {compile_s:.2f}s")
print(f"bench lang=python-jax task=ttl seconds={train_s:.2f} compile_seconds={compile_s:.2f} soft={float(hit):.4f}")

# 重みを共通の JSON 形式で書く (TS / Rust の MLP.fromJSON で読み、exp(predictLogit(x)) が TTL)
out = Path(__file__).resolve().parent / "out"
out.mkdir(exist_ok=True)
(out / (f"{DATA.name}-{TARGET}-{XFILE.split('.')[0]}" + ".json")).write_text(json.dumps({
    "sizes": [D, H, 1],
    "W": [np.asarray(p["W1"]).ravel().tolist(), np.asarray(p["w2"]).tolist()],
    "b": [np.asarray(p["b1"]).tolist(), [float(p["b2"])]],
}))
print(f"wrote out/{DATA.name}-{TARGET}-{XFILE.split('.')[0]}.json")

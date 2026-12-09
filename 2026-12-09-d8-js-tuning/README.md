# d8 で JS の性能を調べてチューニングする

## 目的

V8 の開発用シェル d8 を使って、JS のコードが V8 の中でどう扱われているかを調べる方法をまとめる。
対象は、オブジェクトの形 (Map)、IC の状態、最適化と deopt、プロファイル、メモリである。
遅い原因をこれらで特定し、コードを直すか、V8 側の問題として切り分ける。

`2026-12-09-v8-freeze-null-proto` の調査で使ったやり方を、一般的な手順として書き直したものである。
例 (`examples/`) はすべて、V8 main (16.1, `7591f7e`) の release ビルドの d8 で実行して確かめた (`memory-node-vs-d8.js` は Node 22 でも実行した)。出力は `results/` に置いた。
フラグや `%` 関数は V8 の内部向けで、予告なく名前や意味が変わる。新しい V8 で使うときは `d8 --help` と `src/runtime/runtime.h` で確かめること。

d8 を使わなくてよい場面も多い。先に次の「d8 を使う価値があるとき」を読むこと。

## d8 を使う価値があるとき

d8 で分かるのは、V8 が JS をどう扱っているかである。V8 そのものを変えるときや、最新の V8 の挙動を確かめたいときには、d8 が必要になる。
アプリを速くしたいだけなら、たいてい d8 は要らない。Node の V8 も同じフラグの多くを受け付けるし (1 章「Node で代用する」)、遅さの原因が JS の外にあることも多い。

`2026-12-09-v8-freeze-null-proto` の調査でも、原因の特定とユーザー側の回避策までは Node 22 だけで済んだ。d8 が必要になったのは、main で直っているかの確認と、V8 のパッチの試作と検証のときだけだった。

### d8 が向いているとき

- **V8 を変更する**: パッチを試作し、フラグで A/B 比較し (10 章)、mjsunit と test262 を流す。ビルドした V8 をそのまま動かせるのは d8 である。Node や Chrome に組み込み直すのは大がかりになる。
- **新しい V8 で直っているかを確かめる**: Node 22 の V8 は 12.4 で、main (16.1) より 2 年以上古い。古い V8 で見つけた遅さが、main では直っていることがある。
  - 回避策をコードに入れる前に確かめておけば、要らない回避策を入れずに済む。
  - 直った V8 がいつ Node や Chrome に入るかも見積もれる。
- **V8 の問題として報告する**: Node や DOM に依存しない、d8 で動く小さな再現にすると、V8 側の問題だと示しやすい。
- **V8 の内部の不整合を疑う**: debug ビルドの DCHECK や `--verify-heap` で、V8 の内部の前提が崩れていないかを確かめられる。`%DebugPrint` の詳しい出力や機械語の逆アセンブルも、debug ビルドか診断用のビルドで使える (1 章)。
- **エンジンだけの挙動を切り分ける**: d8 には、イベントループも、モジュールローダも、Node の組み込みもない。パーサ、データ構造、シリアライズ、数値計算のような純粋な JS の計算について、V8 の挙動だけを見られる。

### d8 では分からない、または数字が合わないとき

- **時間の大半が JS の外にある**: I/O、ネットワーク、DOM、レイアウトと描画、Node の組み込み (`fs`、`Buffer`、stream)、ネイティブアドオン、起動とモジュールの読み込み。これらは d8 ではそもそも動かない。まず `node --cpu-prof` や Chrome DevTools の Performance パネルで、時間がどこにあるかを見る。
- **埋め込み先とビルドの設定が違う**: d8 と Node / Chrome では、V8 のバージョン、ビルドの設定、既定のフラグが違う。
  - たとえば pointer compression は、d8 (V8 の既定のビルド) では有効で、Node 22 の公式ビルドでは無効である。
  - 同じオブジェクトでも、Node 22 では 1 個あたりのバイト数がちょうど 2 倍になった (下の表。`examples/memory-node-vs-d8.js`、`results/memory-node-vs-d8.txt`)。
  - メモリの数字は、実際に動かす環境で測り直す。速さも、V8 のバージョンが違えば変わる。

| 作り方 | d8 (main、pointer compression 有効) | Node 22 (無効) |
|---|---:|---:|
| `{a, b, c}` | 28 B | 56 B |
| `Object.create(null)` + a, b, c | 96 B | 192 B |
| `[a, b, c]` | 40 B | 80 B |

配列の 1 要素ぶん (d8 で 4 B、Node で 8 B) を含む。どちらも GC の後のヒープの差から求めた。

- **V8 の内部に合わせた書き方は古くなる**: 辞書モードになる条件、IC の状態、インライン化の範囲は、バージョンごとに変わる。
  - 例 1: プロトタイプを後から変えたオブジェクトを freeze すると、オブジェクトごとに Map が作られていた。この問題は V8 13.3 で直った。
  - 例 2: 辞書モードのオブジェクトの読み出しは、V8 14.8 から 15.0 にかけて、IC と最適化コンパイラでインライン化されるようになった。
  - どちらも、古い V8 に合わせて入れた回避策が、新しい V8 では要らなくなった例である。
- **V8 以外のエンジンもある**: ブラウザ向けのコードは、JavaScriptCore (Safari) と SpiderMonkey (Firefox) でも動く。V8 の Map の都合に合わせた書き方が、ほかのエンジンでも速いとは限らない。
- **マイクロベンチマークの数字がアプリを表さない**: IC の状態は、その箇所にどれだけ多様なオブジェクトが来るかで決まる。
  - ベンチマークでは monomorphic でも、アプリでは megamorphic のことがある。逆もある。
  - 確保がエスケープ解析で消えることもある (10 章)。

### 判断の目安

アプリのコードを V8 の内部に合わせて直す価値があるのは、次の 3 つがそろったときである。

1. アプリのプロファイルで、時間の大半が特定の JS の関数にあると分かっている。そこから呼ばれる V8 のランタイム関数や、IC の miss に時間がある場合も含む。
2. その関数は純粋な JS で、小さく切り出して再現できる。
3. 直し方が、V8 のバージョンにもエンジンにも依存しない普通の書き方である。
   - 例: オブジェクトの形をそろえる、ホットな経路で `delete` しない、キーが動的なら `Map` を使う。
   - どのエンジンでも悪くない書き方なので、V8 が変わっても損をしない。

3 を満たさない回避策 (特定の V8 のバージョンの遅さを避けるためだけの書き方) を入れるなら、理由と再現スクリプトをコメントに残し、V8 が直ったら外す。あわせて V8 に報告するか、V8 を直す。

### 手段の選び方

2〜9 章の調べ方の多くは Node でもできる。d8 が必要なのは、表の下の 3 行である。

| やりたいこと | 使うもの |
|---|---|
| アプリのどこが遅いかを探す | `node --cpu-prof`、Chrome DevTools の Performance パネル |
| ホットな関数が最適化されているか、deopt していないかを見る | `node --trace-opt --trace-deopt` (d8 でも同じ) |
| オブジェクトの形や IC の状態を見る | `node --allow-natives-syntax`、`node --log-ic` (d8 でも同じ) |
| 新しい V8 で直っているかを確かめる | d8 (ソースからビルドするか、jsvu で入れる) |
| V8 にパッチを当てて効果を測り、テストを流す | ソースからビルドした d8 |
| `%DebugPrint` の詳しい出力、機械語、DCHECK | d8 の debug ビルドか、診断用のビルド |

## 動かし方

```bash
D8=/path/to/d8      # 用意の仕方は 1 章
$D8 --allow-natives-syntax examples/shapes.js        # 3 章: オブジェクトの形
$D8 --allow-natives-syntax examples/tiers.js         # 4 章: 実行ティア
$D8 --trace-opt --trace-deopt examples/deopt.js      # 5 章: 最適化と deopt
$D8 --no-lazy-feedback-allocation --log-ic --logfile=ic.log --no-logfile-per-isolate examples/ic.js
python3 tools/ic-summary.py ic.log                   # 6 章: IC の状態
$D8 --prof --logfile=prof.log --no-logfile-per-isolate examples/prof.js
D8_PATH=$(dirname $D8) <v8>/tools/linux-tick-processor prof.log   # 7 章: プロファイル
$D8 --cpu-profiler-print examples/prof.js            # 7 章: 後処理なしの簡易プロファイル
$D8 --allow-natives-syntax --expose-gc examples/memory.js   # 9 章: 1 個あたりのバイト数と Map の数
node --expose-gc examples/memory-node-vs-d8.js; $D8 --expose-gc examples/memory-node-vs-d8.js   # 冒頭の節: Node と d8 のバイト数の違い
$D8 examples/bench.js                                # 10 章: ベンチマークの雛形 (node examples/bench.js でも動く)
```

## 1. d8 を用意する

### ソースからビルドする

いちばん確実な方法である。新しい V8 の挙動を見られるうえ、パッチを当てて試すこともできる。4 コアのクラウド VM での手順と時間を書く。

```bash
mkdir -p v8-build && cd v8-build
git clone --depth 1 https://chromium.googlesource.com/chromium/tools/depot_tools.git
export PATH="$PWD/depot_tools:$PATH" DEPOT_TOOLS_METRICS=0
cp ../build/.gclient .                   # 取得するコミットを固定している。最新にするなら @... を消す
gclient sync --no-history -j 4 --nohooks && gclient runhooks
cd v8
mkdir -p out/release && cp ../../build/args-release.gn out/release/args.gn
buildtools/linux64/gn gen out/release
third_party/ninja/ninja -C out/release d8
```

| 手順 | 時間 |
|---|---:|
| `gclient sync --no-history` + `runhooks` | 約 2 分 |
| 初回の `ninja d8` (2149 ステップ) | 33 分 |
| `.cc` を 1 つ変えたあとの再ビルド | 14 秒 |
| 多くのファイルが include するヘッダ (`flag-definitions.h` など) を変えたあとの再ビルド | 30 分 |

ディスクは 6.5 GB ほど使う。`build/args-release.gn` では、Intl、Temporal、WebAssembly を切ってビルド時間を減らしている。

### ビルド済みのバイナリを使う

`npx jsvu --os=linux64 --engines=v8,v8-debug` を実行すると、`~/.jsvu/bin/` に release 版 (`v8`) と debug 版 (`v8-debug`) が入る。
この環境では外部のバイナリの実行が許可されなかったので、試していない。

### Node で代用する

Node も V8 のフラグをそのまま受け付ける。

- `node --allow-natives-syntax`、`--trace-opt`、`--trace-deopt`、`--prof` などは使える。`--prof` の結果は `node --prof-process` で集計できる。
- d8 にしかないもの: `print` (Node では `console.log`)、`--cpu-profiler-print`、`d8.*`。
- Node の V8 は古い。Node 22 は V8 12.4、Node 24 は 13.6 である。新しい V8 で直っている問題を調べてしまうことがあるので、バージョンを確かめる。
- 使える V8 のフラグの一覧は `node --v8-options` で見られる。

### release ビルドと診断用の機能

計測には release ビルド (`is_debug = false`、`dcheck_always_on = false`) を使う。debug ビルドは DCHECK のぶん遅く、数字が当てにならない。
release ビルドでは次のものが使えない (main の `BUILD.gn` と `gni/v8.gni` で確認した)。

| 使えないもの | 必要な gn の引数 | release で何が起きるか |
|---|---|---|
| `--print-code`、`--print-opt-code` (機械語の逆アセンブル) | `v8_enable_disassembler = true` | `Contradictory value for readonly flag` で起動しない |
| `%DebugPrint` の詳しい出力 (Map、property、elements) | `v8_enable_object_print = true` | `0x… <Object map = 0x…>` の 1 行だけ |
| `--runtime-call-stats` (ランタイム関数ごとの回数と時間) | `v8_enable_runtime_call_stats = true` | 何も出ない (エラーにもならない) |

disassembler と object print は、debug ビルドなら既定で有効になる。runtime call stats は debug でも既定では無効である。`build/args-diag.gn` は、release のままこの 3 つを足したものである。計測用とは別の out ディレクトリでビルドする (このディレクトリでは未ビルド・未検証)。

`--trace-deopt-verbose` や `--print-bytecode` などの developer-only フラグは release でも使える。使うと `V8 is running with developer-only features enabled` と表示されるが、気にしなくてよい。

## 2. d8 の基本

- `d8 file.js` で実行する。`d8 -e 'code'` で 1 行だけ実行する。`--shell` を付けると、実行のあと REPL に入る。
- `d8 file.js -- a b` の `--` より後ろは、スクリプトの `arguments` (`["a", "b"]`) になる。
- ES modules は `--module` を付けるか、拡張子を `.mjs` にする。
- グローバル関数:
  - 出力と入力: `print`、`printErr`、`write`、`read(path)`、`readbuffer(path)`、`readline()`
  - 実行の制御: `load(path)`、`quit(code)`
  - 情報と計測: `version()`、`performance.now()`、`performance.measureMemory()`
  - GC: `gc()` (`--expose-gc` を付けたとき)
- フラグは `--name`、`--no-name`、`--name=value` の形で書く。`-` と `_` はどちらでもよい。
- `d8 --help` で全フラグ (800 以上) と既定値が出る。`d8 --help | grep -i deopt` のように探す。
- フラグの定義と説明は `src/flags/flag-definitions.h` にある。`%` 関数の一覧は `src/runtime/runtime.h` にある。

## 3. オブジェクトの形を見る (`--allow-natives-syntax`)

`--allow-natives-syntax` を付けると、`%名前(...)` で V8 の内部関数 (runtime function) を呼べる。オブジェクトの形を調べるときによく使うものを挙げる。

| 関数 | 分かること |
|---|---|
| `%HaveSameMap(a, b)` | 2 つのオブジェクトが同じ Map (hidden class) か。同じなら、同じ IC のエントリで扱える |
| `%HasFastProperties(o)` | プロパティが fast mode (Map と DescriptorArray) か。false なら辞書モード |
| `%HasSmiElements`、`%HasDoubleElements`、`%HasObjectElements`、`%HasHoleyElements`、`%HasDictionaryElements` | 配列の elements kind |
| `%HasFastPackedElements(a)` | 穴のない fast elements か |
| `%DebugPrint(o)` | オブジェクトの中身。release では 1 行だけ (1 章) |

`examples/shapes.js` の結果 (`results/shapes.txt`):

```
{x, y} literal                       fast=true sameMap=true
{x, y} vs {y, x}                     fast=true sameMap=false     ← プロパティの順序が違えば別の Map
Object.create(null)                  fast=false sameMap=true     ← 最初から辞書モード
after delete                         fast=false sameMap=true     ← delete すると辞書モード
Object.freeze({a})                   fast=true sameMap=true
```

注意:

- `%HasPackedElements` は「`PACKED_ELEMENTS` (オブジェクトの elements で穴なし) か」を返す。`[1, 2, 3]` (`PACKED_SMI_ELEMENTS`) には false を返す。「穴がないか」を知りたいなら `%HasFastPackedElements` を使う。
- `delete` すると辞書モードになる。V8 main では、最後に足したプロパティを消した場合 (`o.a = 1; o.b = 2; delete o.b`) でも辞書モードになった。
- 引数の数を間違えると `SyntaxError: Runtime function given wrong number of arguments` になる。型を間違えると (`%HasFastProperties(1)` など)、d8 は `Check failed` で異常終了する。
- 「Map が 1 個ごとに違う」かどうかを数えたいときは、Map ごとに代表を 1 つ残し、`%HaveSameMap` で比べていく (`examples/memory.js` の `distinctMaps`)。

## 4. 実行ティアを制御する

V8 の実行ティアは 4 段ある。プロファイルやログでは、関数名の前の記号でどのティアのコードかが分かる。

| ティア | 種類 | 記号 |
|---|---|---|
| Ignition | インタプリタ | `~` |
| Sparkplug | ベースライン JIT | `^` |
| Maglev | 中間の最適化 JIT | `+` |
| TurboFan | 最適化 JIT | `*` |

記号の定義は `src/objects/code-kind.cc` の `CodeKindToMarker` にある。

関数の呼び出し回数などに応じて自動で上のティアに上がるが、`%` 関数で強制することもできる (`examples/tiers.js`、`results/tiers.txt`)。

```js
%PrepareFunctionForOptimization(add);  // 最初に呼ぶ。フィードバックが捨てられないようにする
add(1, 2); add(3, 4);                  // フィードバックを集める
%CompileBaseline(add);                 // -> Sparkplug
%OptimizeMaglevOnNextCall(add); add(5, 6);   // -> Maglev
%OptimizeFunctionOnNextCall(add); add(7, 8); // -> TurboFan
add("x", "y");                         // Smi + Smi の前提が崩れて deopt -> Sparkplug に戻る
```

- 今どのティアで動いているかは `%ActiveTierIsIgnition`、`%ActiveTierIsSparkplug`、`%ActiveTierIsMaglev`、`%ActiveTierIsTurbofan` で分かる。
- `%GetOptimizationStatus(f)` はビットの集まりを返す。各ビットの意味は `src/runtime/runtime.h` の `enum class OptimizationStatus` にある。
- 最適化させたくない関数は `%NeverOptimizeFunction(f)`、今すぐ捨てたい最適化コードは `%DeoptimizeFunction(f)`。

ティアを止めるフラグを使うと、「最適化コードで遅いのか、そもそも最適化されていないのか」を切り分けられる。
`--no-sparkplug`、`--no-maglev`、`--no-turbofan`、`--jitless` (JIT を全部止める) がある。

`examples/bench.js` で、配列 (64 要素) の合計を 4 通りの書き方で比べた。表の数字は 1 回の合計にかかる ns である。

| 書き方 | 既定 | `--no-turbofan` | `--jitless` |
|---|---:|---:|---:|
| `for (let i ...)` | 37.9 | 105.3 | 1577.1 |
| `for...of` | 50.5 | 297.3 | 2435.8 |
| `reduce` | 36.2 | 475.1 | 1080.9 |
| `forEach` | 36.0 | 182.5 | 1251.8 |

`results/bench.txt`。空いているマシンで 2 回測り、差は 1 割程度だった。

- 既定 (TurboFan まで使う) では、`reduce` と `forEach` が `for` と同じくらい速い。TurboFan が、これらの builtin とコールバックを呼び出し元にインライン化するためである (`src/compiler/js-call-reducer.cc` の `ReduceArrayForEach`、`ReduceArrayReduce`)。
- TurboFan を止めると (Maglev まで)、`reduce` は 13 倍、`for...of` は 6 倍遅くなる。`for` は 3 倍にとどまる。
  - Maglev も `forEach` はインライン化する (`src/maglev/maglev-graph-builder.cc` の `TryReduceArrayForEach`) が、`reduce` はしない。`--no-turbofan` で `reduce` がいちばん遅いのは、このためだと考えられる。
- 書き方の速さの順位は、どのティアまで上がったかで入れ替わる。短い計測と長く動くコードで結果が違うときは、まずこれを疑う。

ほかに、ティアに関係するフラグとして次のものがある。

- `--invocation-count-for-maglev` (既定 400)、`--invocation-count-for-turbofan` (既定 3000): 自動で最適化に進む呼び出し回数の目安。
- `--no-lazy-feedback-allocation`: フィードバックベクタを最初の呼び出しから作る (6 章)。

## 5. 最適化と deopt を追う

`--trace-opt` は、いつ・なぜ (例: `reason: hot and stable`)・どのティアへ最適化したかを出す。
`--trace-deopt` は、最適化コードを捨てて下のティアに戻った (deopt した) ときに、その理由を出す。
`examples/deopt.js` は、同じ関数 `norm(p)` に 3 種類のオブジェクトを順に流す。出力の抜粋は次のとおり (`results/deopt.txt`)。

```
phase 1: {x, y}
[marking ... norm ... for optimization to MAGLEV, ... reason: hot and stable]
[bailout (kind: deopt-eager, reason: overflow): ... norm ... <Code MAGLEV> ...]
phase 2: {y, x} (a different map)
[bailout (kind: deopt-eager, reason: wrong map): ... norm ...]
phase 3: {x: double, y}
[marking dependent code ... (opt id 7) for deoptimization, reason: dependent prototype chain changed]
...
[completed optimizing ... norm ... (target TURBOFAN_JS)]
```

- **overflow**: `p.x * p.x` が Smi (31 ビットの整数) の範囲を超えた。整数として最適化したコードが使えなくなる。
- **wrong map**: 最適化コードが前提にしていた Map と違うオブジェクトが来た。この例では `{y, x}` が来た。
- **dependent prototype chain changed**: `x` に小数が入り、`{x, y}` の Map のフィールド表現 (Smi) が変わった。その Map に依存していたコードを、その場で捨てた。
  - 理由の文字列は依存の種類 (`kPrototypeCheckGroup`) の名前で、プロトタイプは関係ない。
  - 呼んでいる場所は `MapUpdater` の `NotifyLeafMapLayoutChange` (`src/objects/map-updater.cc`) である。
  - フィールド表現の変化そのものは `--trace-generalization` で見られる。この例では `[generalizing]x:s{Any;const}->d{Any;const} (+2 maps) [... at examples/deopt.js:18]` (Smi から Double へ) と出る。

deopt の理由の一覧は `src/deoptimizer/deoptimize-reason.h` にある。
同じ関数が deopt と再最適化を繰り返しているなら、そこを直す価値がある。よくある直し方は次のとおり。

- オブジェクトのプロパティを、同じ順序で、同じ型の値で初期化する。
- 整数と小数を同じフィールドに混ぜない。小数が入るなら最初から小数にしておく。
- 1 つの関数に形の違うオブジェクトを流さない。

`--trace-deopt-verbose` を使うと、deopt した位置 (`;;; deoptimize at <examples/tiers.js:29:31>`) と、そのときの引数や値 (`<String[1]: #x>` など) まで出る。どの行のどの値が前提を崩したかを特定できる。

## 6. IC の状態を追う (`--log-ic`)

プロパティアクセス (`o.x`) の 1 か所ごとに IC (inline cache) がある。IC は、そこで見た Map と、その Map での読み方 (handler) を覚える。
IC の状態は次のように変わる。

| 記号 | 状態 | 意味 |
|---|---|---|
| `X` | no feedback | フィードバックベクタがまだない |
| `0` | uninitialized | まだ実行されていない |
| `1` | monomorphic | Map は 1 種類 |
| `^` | recompute handler | 前提 (プロトタイプなど) が変わったので handler を作り直す |
| `P` | polymorphic | Map は 2〜4 種類 |
| `H` | homomorphic | Map は多いが、どれも同じ handler (同じ位置のフィールド) |
| `N` | megamorphic | Map が多すぎるので、IC には覚えず、全体で共有の stub cache を引く |
| `G` | generic | どの Map でも同じ汎用の処理 |

記号の定義は `src/ic/ic.cc` の `TransitionMarkFromState` にある。`H` (homomorphic) は最近入った状態で、Node 22 の V8 にはない。

`--log-ic` を付けると、IC が miss してランタイムに来るたびに 1 行が出る。各行は次の形式である。

```
LoadIC,<pc>,<time>,<line>,<column>,<old state>,<new state>,<map>,<key>,<modifier>,<slow reason>
```

`tools/ic-summary.py` は、このログをアクセス箇所ごとに集計する。`examples/ic.js` の 4 か所の `o.x` を集計した結果は次のとおり (`results/ic.txt`)。

```
site        kind          key            misses  maps  states
26:33       LoadIC        x                   1     1  0 -> 1               1 種類
27:33       LoadIC        x                   3     3  0 -> 1 -> P          3 種類、x の位置はばらばら
28:33       LoadIC        x                   5     5  0 -> 1 -> P -> H     10 種類、x の位置は同じ
29:33       LoadIC        x                  10    10  0 -> 1 -> P -> N     10 種類、x の位置はばらばら
```

- **misses** は、ランタイムを呼んだ回数である。1 回ごとに C++ の IC の処理が走るので高くつく。
  - homomorphic になった箇所は、それ以上 miss しない。
  - megamorphic の箇所は、stub cache に入っていない Map が来るたびに miss する (`N -> N`)。
  - 1000 種類の Map が流れると stub cache に入りきらず、毎回 miss するようになる。例えば `Object.freeze(Object.create(null) + ...)` は 1 個ごとに別の Map になる (9 章の `examples/memory.js`) ので、これを大量に読む箇所はこの状態になる。
- **`--no-lazy-feedback-allocation` を付ける**: V8 は、関数が 8 回 (`--invocation-count-for-feedback-allocation`) 呼ばれるまでフィードバックベクタを作らない。その間の IC は状態を持たず、ログにも出ない (`X`)。数回しか呼ばない関数の IC を見たいなら、このフラグが必要になる。
- `--logfile-per-isolate` が既定で有効なので、ログのファイル名に isolate のアドレスが付く。`--no-logfile-per-isolate` を付けると、`--logfile` で指定した名前で出る。
- `--log-maps` を足すと、Map の生成と遷移もログに出る。V8 の `tools/system-analyzer/index.html` (Indicium) で、このログを読み込んで GUI で見られる (この環境では試していない)。

## 7. どこで時間を使っているかを見る (プロファイル)

### `--prof` と tick processor

`--prof` を付けると、一定間隔でスタックをサンプリングしてログに書く。V8 の `tools/linux-tick-processor` (`D8_PATH` に d8 のディレクトリを指定する) か `node --prof-process` で集計する。
`examples/prof.js` は、同じレコードを fast mode のオブジェクトと、freeze した辞書オブジェクトとで作って読む。集計結果は次のとおり (`results/prof.txt`)。

```
 [Summary]:
    119    3.8%  JavaScript
   3044   96.2%  C++
 [C++]:
    403   12.7%  v8::internal::FeedbackNexus::GetFeedbackPair() const
    375   11.9%  Builtins_LoadIC_Megamorphic
    323   10.2%  v8::internal::StubCache::Set(...)
    ...
    127    4.0%  v8::internal::Runtime_LoadIC_Miss(...)
 [Bottom up (heavy) profile]:
    403   12.7%  v8::internal::FeedbackNexus::GetFeedbackPair() const
    403  100.0%    v8::internal::Runtime_LoadIC_Miss(...)
    252   62.5%      JS: *total examples/prof.js:15:15
```

時間の 96% が C++ で使われている。上位は megamorphic な IC の miss 処理 (`Runtime_LoadIC_Miss`、`StubCache::Set`) である。
ボトムアップ表を見ると、その呼び出し元は TurboFan で最適化された (`*`) `total` だと分かる。
「JS は最適化されているのに遅い」ときは、まずこの表で C++ の何に時間を使っているかを見るとよい。

- `nm` で C++ のシンボルを引くので、binutils が必要である。`symbol_level = 0` のビルドでも関数名は出た。
- `[Summary]` の `GC` は GC の時間である。

### `--cpu-profiler-print` (d8 だけ)

後処理なしで、呼び出しの木と、各関数で起きた deopt の理由をまとめて出す。ざっと見るにはこちらが手早い。

```
 3009        total:15:15 0 3 #7 examples/prof.js:15:15
                ;;; deopted at script_id: 3 position: 688 with reason 'wrong map'.
```

### Linux perf

`--perf-prof` (と `--interpreted-frames-native-stack`) を付けて `perf record` すると、C++ と JIT コードを 1 つのプロファイルで見られる。`--perf-basic-prof` は `/tmp/perf-<pid>.map` を書く。この環境には perf がないので試していない。

### runtime call stats

`--runtime-call-stats` は、ランタイム関数と builtin ごとの呼び出し回数と時間を出す。ただし `v8_enable_runtime_call_stats = true` でビルドする必要がある (1 章)。

## 8. バイトコードと最適化コードを読む

- `--print-bytecode --print-bytecode-filter=add`: `add` の Ignition バイトコードを出す。
  - `GetNamedProperty a0, [0:"x"], FBV[0]` の `FBV[0]` は、フィードバックベクタの 0 番 (IC) を使うという意味である。
- `--print-maglev-graph`: Maglev のグラフを出す。release でも使える。
- `--trace-turbo --trace-turbo-filter=add`: カレントディレクトリに `turbo-add-0.json` と `turbo.cfg` を書く。
  - JSON は V8 の `tools/turbolizer` で開くと、最適化の各段階のグラフを見られる。
- `--print-opt-code`: 最適化コードの機械語を出す。`v8_enable_disassembler = true` のビルドが必要である (1 章)。

## 9. GC とメモリ

`--trace-gc` を付けると、GC が起きるたびに 1 行が出る。種類 (Scavenge / Mark-Compact)、ヒープの大きさの変化、かかった時間が分かる。`--trace-gc-verbose` を付けると、さらに詳しく出る。

1 オブジェクトあたりのバイト数は、次の手順で測れる (`examples/memory.js`)。

1. `--expose-gc` を付けて、`gc()` を呼ぶ。
2. `await performance.measureMemory({ execution: "eager" })` の `total.jsMemoryEstimate` を記録する。
3. N 個のオブジェクトを作って配列に保持し、もう一度 1 と 2 をする。
4. 差を N で割る。配列のスロットの 4 B (pointer compression の場合) を引く。

結果 (`results/memory.txt`):

| 作り方 | バイト / 個 | Map の数 / 1000 個 |
|---|---:|---:|
| `{a, b, c}` | 24 | 1 |
| `{a, b, c}` (a が小数) | 36 | 1 |
| `Object.create(null)` + a, b, c | 92 | 1 |
| `Object.freeze(Object.create(null) + ...)` | 132 | 1000 |
| `[a, b, c]` | 36 | 1 |

- 小数のフィールドは HeapNumber として別に確保されるので、12 B 増える。
- 辞書モードにすると、ハッシュ表のぶん 4 倍近くになる。
- 辞書モードのオブジェクトを freeze すると、1 個ごとに Map (40 B) が作られる。
- Map の数は、メモリと IC の両方の問題の手がかりになる。1 個ごとに Map ができていたら、そのオブジェクトを読む箇所は megamorphic になる (6 章)。

## 10. ベンチマークの落とし穴

`examples/bench.js` は、以下の落とし穴を避けるための雛形である。

- **ケースどうしでフィードバックが混ざる**: 測る関数を 1 つにして中身を差し替えると、その関数の IC が全ケースの Map を見て polymorphic になる。
  - ケースごとに別の関数を使う。
  - `new Function` で作るなら、ソースにケースごとに違うコメントを入れる。ソース文字列が同じだと、コンパイルキャッシュによって別々に作った関数がフィードバックまで共有する。以前の調査では、これで一度計測を誤った。
- **計算が消される**: 結果を使わないと、最適化コンパイラが計算ごと消すことがある。
  - 結果は合計して最後に参照する。
  - 作ってすぐ捨てるオブジェクトは、確保自体が消えることがある (エスケープ解析)。オブジェクトの生成が 1 個 1 ns を切るような数字が出たら、これを疑う。実際のコードでも同じことは起きるので、何を測りたいかを先に決めておく。
- **ウォームアップ**: 最初のうちは Ignition や Sparkplug で動く。
  - 1 サンプルを一定時間 (例: 50 ms) 以上回し、7 回の中央値を取る。
  - ティアを固定して測りたいなら、`%OptimizeFunctionOnNextCall` で強制する (4 章)。
- **Map の種類数**: 読む対象の Map が 8 種類なら stub cache に収まるが、1000 種類だと溢れる。本番に近い数で測る。
- **ノイズ**: 同じマシンで別の重い処理が動いていると、数字が 2 倍近く変わる。
  - 実際に、test262 の実行中 (4 コアがすべて埋まった状態) に `examples/bench.js` を測ると、既定の `forEach` が 36 ns → 67 ns、`--jitless` の `for...of` が 2436 ns → 3876 ns になった。
  - 比べるものは、同じバイナリで続けて、空いているときに測る。
  - V8 自身もバックグラウンドのスレッドでコンパイルと GC をする。`--single-threaded` で止められるが、挙動も変わる。
- **V8 の変更を A/B 比較する**: 変更を `DEFINE_BOOL` のフラグ (`src/flags/flag-definitions.h`) で切り替えられるようにしておくと、同じバイナリで `--<flag>` と `--no-<flag>` を比べられる。ビルドの違いによる差が入らない。

## 11. 調べる手順のまとめ

1. **JS に原因があるか確かめる**: アプリのプロファイル (`node --cpu-prof`、Chrome DevTools) で、時間が特定の JS の関数にあることを先に確かめる。そうでなければ d8 の出番はない (冒頭の「d8 を使う価値があるとき」)。
2. **小さく再現する**: 問題のコードを、d8 で動く小さなベンチマークにする (`examples/bench.js`)。
3. **形を見る**: `%HaveSameMap`、`%HasFastProperties` で、オブジェクトが Map を共有しているか、辞書モードになっていないかを確かめる。
4. **IC を見る**: `--log-ic` で、遅い箇所の IC が megamorphic になっていないか、miss が多くないかを確かめる。
5. **最適化を見る**: `--trace-opt --trace-deopt` で、最適化されているか、deopt を繰り返していないかを確かめる。
6. **プロファイルを取る**: `--prof` で、時間が JS と C++ のどちらにあるかを見る。C++ なら、どのランタイム関数かを見る。
7. **ソースを読む**: プロファイルに出た関数名や deopt の理由で、V8 のソースを `git grep` する。
   - フラグは `src/flags/flag-definitions.h`、`%` 関数は `src/runtime/`、IC は `src/ic/`、Map は `src/objects/map*.cc`、最適化は `src/maglev/` と `src/compiler/` にある。
8. **直す**: コード側で避けるなら、V8 のバージョンやエンジンに依存しない書き方にする (冒頭の「判断の目安」)。V8 側の問題なら、パッチをフラグ付きで書いて A/B 比較し、mjsunit と test262 を流す。

## ファイル

- `examples/shapes.js`: `%HaveSameMap` などで、オブジェクトの形を見る (3 章)
- `examples/tiers.js`: 実行ティアの強制と確認 (4 章)
- `examples/deopt.js`: `--trace-opt --trace-deopt` で、deopt の理由を見る (5 章)
- `examples/ic.js`, `tools/ic-summary.py`: `--log-ic` の集計 (6 章)
- `examples/prof.js`: `--prof` / `--cpu-profiler-print` 用 (7 章)
- `examples/memory.js`: 1 個あたりのバイト数と Map の数 (9 章)
- `examples/memory-node-vs-d8.js`: 同じオブジェクトの 1 個あたりのバイト数を、Node と d8 で同じ方法で測る (冒頭の「d8 を使う価値があるとき」)
- `examples/bench.js`: ベンチマークの雛形。d8 と node の両方で動く (4 章、10 章)
- `build/.gclient`, `build/args-release.gn`, `build/args-diag.gn`: V8 を取得してビルドするための設定 (1 章)
- `results/`: 上の例を V8 main (16.1, `7591f7e`) の release ビルドで実行した結果。`memory-node-vs-d8.txt` は Node 22 での結果も含む

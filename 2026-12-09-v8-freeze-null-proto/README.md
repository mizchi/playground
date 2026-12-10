# V8: `Object.freeze` と `Object.create(null)` が遅くなる理由とチューニングの余地

## 目的

`Object.freeze` や `Object.create(null)` で作ったオブジェクトが遅くなる理由を、V8 のソースを読んで突き止める。
あわせて、V8 側にチューニングの余地がないかを調べる。
さらに、いちばん効果の大きい案 (A: 辞書モードのオブジェクトを freeze したときの Map を共有する) のパッチを試作した。V8 main をビルドして、効果と安全性を確かめた (4 章)。
パッチは v8/v8 の fork の [mizchi/v8 の `share-non-extensible-dictionary-maps` ブランチ](https://github.com/mizchi/v8/tree/share-non-extensible-dictionary-maps) に 1 コミットとして置いた。このブランチは最新の main (`5797a670`) に rebase してある (7 章)。4〜5 章で測った `7591f7e` の上の版は、[`share-non-extensible-dictionary-maps-7591f7e`](https://github.com/mizchi/v8/tree/share-non-extensible-dictionary-maps-7591f7e) に残した。このディレクトリには、調査と計測の記録、ベンチマーク、ビルド設定、上流に出すための下書きを残す。

最初に答えを書くと、どちらも ECMAScript の仕様 (`OrdinaryObjectCreate(null)`, `SetIntegrityLevel`) が遅さを求めているわけではない。
遅さの原因は V8 の実装上の判断と、その判断の副作用である。

## 動かし方

```bash
# V8 のソース (読むだけ。.gitignore 済み)
git clone --depth 1 https://github.com/v8/v8.git v8
git -C v8 fetch --depth 1 origin refs/tags/12.4.254.21:refs/tags/12.4.254.21
git -C v8 worktree add ../v8-12.4 12.4.254.21   # Node 22 に入っている V8
# 履歴 (コミットメッセージだけ) は treeless clone で調べた:
#   git clone --filter=tree:0 --bare https://github.com/v8/v8.git v8-history.git
#   (git log -S のように中身を見る操作は、オブジェクトを都度取りにいくので極端に遅い)

cd bench
node --allow-natives-syntax inspect.js        # 作り方ごとの内部表現 (fast / dictionary, Map を共有するか)
node bench.js                                 # 生成と読み出しのコスト
node store-bench.js                           # 既存プロパティへの書き込みのコスト
node --expose-gc --allow-natives-syntax memory.js   # 1 オブジェクトあたりのヒープと Map の数
node --log-ic --logfile=ic.log --no-logfile-per-isolate ic-state.js > names.txt && python3 ic-summary.py ic.log names.txt
```

V8 main のビルドとパッチ (4 章)。`v8-build/` は .gitignore 済み。ディスクは 6.5 GB ほど使う (`--no-history` で取得し、test262 を除いた場合)。

```bash
mkdir -p v8-build && cd v8-build
git clone --depth 1 https://chromium.googlesource.com/chromium/tools/depot_tools.git
export PATH="$PWD/depot_tools:$PATH" DEPOT_TOOLS_METRICS=0
cp ../build/.gclient .                       # 7591f7e に固定。test262 のデータは取らない
gclient sync --no-history -j 4 --nohooks && gclient runhooks
cd v8
mkdir -p out/release && cp ../../build/args.gn out/release/   # release + --verify-heap 可。Intl / Temporal / Wasm は切った
buildtools/linux64/gn gen out/release
third_party/ninja/ninja -C out/release d8 && mkdir -p out/baseline && cp out/release/{d8,v8_build_config.json,v8_features.json} out/baseline/
git fetch https://github.com/mizchi/v8 share-non-extensible-dictionary-maps-7591f7e && git checkout FETCH_HEAD   # 7591f7e の上の 1 コミット (6cfbbf7)。rebase 後の版は 7 章
third_party/ninja/ninja -C out/release d8 && mkdir -p out/patched && cp out/release/{d8,v8_build_config.json,v8_features.json} out/patched/

# テスト (run-tests.py は out/<dir>/v8_build_config.json を見て、ビルドしていない機能のテストを飛ばす)
python3 tools/run-tests.py --outdir=out/patched --variants=default,stress --extra-flags=--verify-heap mjsunit
# test262: .gclient で取得を外しているので、DEPS に書かれたリビジョンを直接取る
git init -q test/test262/data && git -C test/test262/data fetch -q --depth 1 \
  https://chromium.googlesource.com/external/github.com/tc39/test262.git b0f0d0972a66d8d35665c16edba725889faef15b \
  && git -C test/test262/data checkout -q FETCH_HEAD
# 既定では失敗が 100 件で打ち切られるので、--exit-after-n-failures=0 を付ける
python3 tools/run-tests.py --outdir=out/patched --variants=default,stress --exit-after-n-failures=0 test262
# Intl と Temporal のテストまで通すなら、それらを有効にしたビルドを別の out ディレクトリに作る
mkdir -p out/full && cp ../../build/args-full.gn out/full/args.gn && buildtools/linux64/gn gen out/full && third_party/ninja/ninja -C out/full d8
python3 tools/run-tests.py --outdir=out/full --variants=default,stress --exit-after-n-failures=0 test262
# debug ビルド (DCHECK 有効) で同じテストを流す。ビルドに 50 分、テストに 75 分ほどかかる
mkdir -p out/debug && cp ../../build/args-debug.gn out/debug/args.gn && buildtools/linux64/gn gen out/debug && third_party/ninja/ninja -C out/debug d8
python3 tools/run-tests.py --outdir=out/debug --variants=default,stress --exit-after-n-failures=0 mjsunit test262
# slow DCHECK も有効にした debug ビルド (V8 の CI の debug bot と同じ。5 章)。ビルドに 45 分、mjsunit に 14 分
mkdir -p out/debug-slow && cp ../../build/args-debug-slow.gn out/debug-slow/args.gn && buildtools/linux64/gn gen out/debug-slow && third_party/ninja/ninja -C out/debug-slow d8
python3 tools/run-tests.py --outdir=out/debug-slow --variants=default,stress --exit-after-n-failures=0 mjsunit
# --fast-null-proto-literals との比較と、freeze したときの GC (5 章)
out/baseline/d8 --allow-natives-syntax --fast-null-proto-literals ../../bench/d8-bench.js -- 'null|literal'
out/baseline/d8 --trace-gc ../../bench/d8-freeze-gc.js
# 計測 (ベースライン / パッチ / パッチを実行時に無効化)
out/baseline/d8 --allow-natives-syntax ../../bench/d8-bench.js
out/patched/d8 --allow-natives-syntax ../../bench/d8-bench.js
out/patched/d8 --allow-natives-syntax --no-share-non-extensible-dictionary-maps ../../bench/d8-bench.js
out/patched/d8 --allow-natives-syntax --expose-gc ../../bench/d8-memory.js
```

- 計測環境: Node v22.23.5 (V8 12.4.254.21)、4 コアのクラウド VM。数値は 7 回の中央値で、実行ごとに ±20% 程度ぶれる。
- コードを読んだのは V8 main の `7591f7e` (2026-12-09, v16.1) と 12.4.254.21 の 2 つ。以下の行番号は main のもの。
- 最初は最新の d8 (canary) のビルド済みバイナリを実行しようとしたが、この環境では許可されなかった。そのため 1〜3 章の数値は Node 22 で測っている。V8 main の数値は、4 章でソースからビルドした d8 で測った。
- `bench.js` は、ケースごとに関数のソース文字列を変えている。`new Function` に同じソースを渡すとコンパイルキャッシュでフィードバック (IC の状態) が共有され、前のケースの IC の状態が後のケースに漏れる。これで一度計測を誤った。

## 結果 (Node 22 / V8 12.4)

`results/bench.txt` の抜粋。プロパティは a, b, c の 3 つ。読み出しは 1 つの読み出し箇所で 1000 個のオブジェクトを順に読む。

| 作り方 | 生成 ns/個 | 読み出し ns/prop | 内部表現 | Map |
|---|---:|---:|---|---|
| `{a,b,c}` | 1.3 | 0.71 | fast | 共有 |
| `Object.freeze({a,b,c})` | 30.8 | 0.70 | fast | 共有 |
| `Object.create(null)` + a,b,c | 55.1 | 7.21 | dictionary | 共有 |
| `Object.freeze(Object.create(null) + a,b,c)` | 241.9 | **49.36** | dictionary | **1 個ごとに別** |
| `{__proto__: null, a, b, c}` | 115.0 | 7.84 | dictionary | 共有 |
| `Object.setPrototypeOf({a,b,c}, null)` | 34.8 | 0.83 | fast | 共有 |
| `Object.freeze(Object.setPrototypeOf({a,b,c}, null))` ※ | 353.9 | **63.59** | fast | **1 個ごとに別** |
| `{__proto__: P, a, b, c}` | 39.4 | 0.89 | fast | 共有 |
| `Object.freeze({__proto__: P, a, b, c})` ※ | 318.3 | **50.52** | fast | **1 個ごとに別** |
| `Object.freeze(Object.create(P) + a,b,c)` | 32.1 | 0.68 | fast | 共有 |
| `Object.freeze(Object.setPrototypeOf({}, null) + a,b,c)` | 63.1 | 0.67 | fast | 共有 |
| `Object.freeze(Object.create(NP) + a,b,c)` (`NP = Object.create(null)`) | 30.6 | 0.70 | fast | 共有 |

※ この 2 行は V8 12.4 (Node 22) だけの問題で、V8 13.3.54 以降 (Node 24 以降) では起きない (落とし穴 2)。V8 main の d8 で、Map を共有し読み出しが 0.5 ns であることを確かめた (`results/d8-bench.txt`)。

その他の計測:

- **IC の状態** (`results/ic-state.txt`): 「1 個ごとに別」の 2 ケースでは、読み出し箇所の IC が monomorphic → polymorphic → megamorphic と進む。20 個のオブジェクトを 3 周読むと、IC の miss (ランタイム呼び出し) が 20 回起きる。ほかのケースは miss 1 回で monomorphic のまま。
- **読み出し対象が 8 個だけのとき**: 「1 個ごとに別」のケースも 4〜6 ns に収まる。megamorphic でも stub cache に入りきるためである。1000 個になると stub cache から溢れ、オブジェクトごとにランタイムでの miss 処理が走る。50〜60 ns という数字はその分である。
- **メモリ** (`results/memory.txt`): 1 個あたり、`Object.create(null)` は 188 B、それを freeze すると 260 B になる。`setPrototypeOf({..}, null)` は 52 B、それを freeze すると 220 B になる。差の分は、オブジェクトごとに作られる Map (と DescriptorArray) である。
- **書き込み** (`results/store.txt`): 既存のプロパティを上書きするコストは、fast mode で 0.4 ns、`Object.create(null)` で 6.3 ns。

## 1. `Object.create(null)` が辞書モードになる理由

### 該当箇所

| 経路 | 場所 |
|---|---|
| 辞書モードの Map の生成 (null プロトタイプ専用) | `src/init/bootstrapper.cc:894` `slow_object_with_null_prototype_map` |
| ランタイム | `src/objects/map.cc:968` `Map::GetObjectCreateMap`: `IsNull(prototype)` なら `slow_object_with_null_prototype_map` を返す |
| CSA builtin | `src/builtins/builtins-object-gen.cc:1275` `null_proto` 分岐で `AllocatePropertyDictionary` |
| TurboFan | `src/compiler/js-create-lowering.cc:1361` で null なら slow map を選び、`:1386` で辞書を確保する |
| `{__proto__: null}` リテラル | `src/runtime/runtime-literals.cc:444` `CreateObjectLiteralWithNullProto` |

### 判断の理由 (V8 の履歴から)

- `532c16eca` (2016-10, cbruni) "[runtime] Object.create(null) creates a slow object"
  > Object.create(null) is most likely to be used for dictionary-like objects. Hence it would be beneficial to directly create a slow-mode object and avoid additional overhead later-on.
- `3f73fecb1` (2017-04) で `{__proto__: null}` リテラルも同じ扱いにそろえられた。

要するに「null プロトタイプのオブジェクトは辞書 (キーが動的なハッシュマップ) として使われるはず」という利用パターンの推定である。
キーが次々に増える用途で fast mode (hidden class) を使うと、キーの種類ごとに Map の遷移木が伸び、DescriptorArray のコピーも増える。
最初から辞書にしておけば、そのコストを避けられる。

### 何が遅くなるか

- 読み出しは毎回 `NameDictionary` のハッシュ探索になる (`src/ic/accessor-assembler.cc:844` `load_normal`)。
- 12.4 の TurboFan は、辞書モードのオブジェクトへのアクセスをインライン化しない (`src/compiler/access-info.cc:45` `CanInlinePropertyAccess`: 辞書モードはプロトタイプからの load だけが対象)。そのため最適化済みコードからも毎回 LoadIC を呼ぶ。12.4 で 7 ns/prop かかるのはこのためである。

### その後の V8 で入った改善

| コミット | 内容 | 最初に入ったリリース |
|---|---|---|
| `292ee40c0` (2026-03) "[ic] Fast path for dictionary mode loads" | LoadIC の handler (Smi) に辞書のエントリ番号を持たせ、そのエントリのキーが一致すればハッシュ探索を省く (`src/ic/handler-configuration-inl.h:30`) | 14.8.169 |
| `85db96783` (2026-05) Maglev、`a6c78c1b7` (2026-05) TurboFan | `LoadDictionaryField` を追加。IC が覚えたエントリ番号で、キーの比較と値の読み出しをインラインで行う (`src/compiler/access-info.cc:1032`, `src/compiler/property-access-builder.cc:390`, `src/maglev/x64/maglev-ir-x64.cc:1277`) | 15.0.2 / 15.0.128 |
| `ba8098869` (2026-11-13) `--fast-null-proto-literals` | `{__proto__: null, a: 1}` のように形がリテラルで分かるものは fast mode で作る。既定は off で、`--future` で有効になる (`src/flags/flag-definitions.h:3324`)。コミットメッセージによれば生成は 19.2 ns → 5.2 ns になる | 16.0.52 |

Node との対応: Node 22 = 12.4、Node 24 = 13.6、Node 26 = 14.6、Node 27 (alpha) = 15.6。

## 2. `Object.freeze` が遅くなる理由

### 通常の場合は遅くならない

`Object.freeze` は C++ の builtin である (`src/builtins/builtins-definitions.h:1132` `CPP(ObjectFreeze)`, `src/builtins/builtins-object.cc:233`)。
処理は `JSReceiver::SetIntegrityLevel` (`src/objects/js-objects.cc:2303`) から `JSObject::PreventExtensionsWithTransition<FROZEN>` (`src/objects/js-objects.cc:4838`) に進む。

fast mode のオブジェクトなら、`frozen_symbol` を目印にした特殊な遷移 (special transition) で、全プロパティが READ_ONLY の Map に移るだけである。
この Map は遷移木にキャッシュされるので、同じ形のオブジェクトはすべて同じ frozen Map を共有する。
配列の要素も、2019 年に入った `PACKED_FROZEN_ELEMENTS` などの elements kind で fast のまま保たれる (`0b1e9ef24` ほか)。
したがって**読み出しは遅くならない** (表の `freeze({a,b,c})` は 0.70 ns)。
増えるのは呼び出しのコストだけで、1.3 ns → 30.8 ns になる。C++ builtin への出入り、`Map::Update`、遷移の探索、`MigrateToMap` の分である。

### 落とし穴 1: 辞書モードのオブジェクトを freeze すると、1 個ごとに Map が作られる (main でも未解決)

`src/objects/js-objects.cc:4957` 付近:

```cpp
  } else {
    DCHECK(old_map->is_dictionary_map() || !old_map->is_prototype_map());
    // Slow path: need to normalize properties for safety
    NormalizeProperties(isolate, object, CLEAR_INOBJECT_PROPERTIES, 0,
                        "SlowPreventExtensions");

    // Create a new map, since other objects with this map may be extensible.
    // TODO(adamk): Extend the NormalizedMapCache to handle non-extensible maps.
    DirectHandle<Map> new_map =
        Map::Copy(isolate, direct_handle(object->map(), isolate),
                  "SlowCopyForPreventExtensions");
    new_map->set_is_extensible(false);
```

辞書モードの Map は遷移を持てない (`src/objects/transitions.cc:334` `if (map->is_dictionary_map()) return false;`)。
そのためこの slow path に入り、**freeze のたびに `Map::Copy` が走る**。
対象は `Object.create(null)`、`{__proto__: null}`、`delete` で辞書になったオブジェクトなど、辞書モードのオブジェクト全般である。
`seal` と `preventExtensions` も同じ経路を通る。

結果として、読み出し箇所には 1 個ずつ違う Map が流れ込む。IC は megamorphic になり、stub cache から溢れると毎回ランタイムでの miss 処理になる。
freeze していない辞書オブジェクトよりさらに約 7 倍遅くなる (7 → 49 ns)。
さらに新しい V8 で入った辞書読み出しの高速化 (上記) は monomorphic な IC が前提なので、この形ではその恩恵も受けられない。
V8 main でも、読み出しは freeze していない辞書の 5〜9 倍かかる (1.9 → 10〜17 ns)。4 章のパッチで Map を共有すると、この差はなくなる。

### 落とし穴 2: プロトタイプを後から変えたオブジェクトの freeze (V8 12.4 まで)

V8 12.4 の `JSObject::SetPrototype` は、プロパティを持つオブジェクトのプロトタイプを変えると Map を丸ごとコピーする (12.4 の `src/objects/js-objects.cc:5188` → `src/objects/map.cc:2429` `Map::TransitionToUpdatePrototype` → `CopyForPrototypeTransition`)。
コピーされた Map は back pointer を持たない、遷移木から切り離された (detached) Map になる。
`Map::ConnectTransition` は detached な Map から先の遷移を登録しない (`src/objects/map.cc:1649`, `src/objects/map-inl.h:283` `IsDetached`)。
そのため、そのあとの freeze、seal、preventExtensions、**プロパティの追加**がすべてオブジェクトごとの新しい Map になる (`inspect.js` で確認)。
対象は `Object.setPrototypeOf({a, b}, X)` や `{__proto__: P, a, b}` リテラルである。後者は、bytecode generator がまず `Object.prototype` でリテラルを作り、その後に `Runtime::kInternalSetPrototype` を呼ぶ (`src/interpreter/bytecode-generator.cc:4627`)。

これは上流ですでに直っている。

- Olivier Flückiger による "[maps] Always apply prototype transitions first" (`691994350`, 2024-04)。プロトタイプの遷移を Map の木の根元 (elements kind の遷移より前) に移すもの。
- `18dd05a07` (2024-11, 13.3.54) で既定で有効になり、`f0e787536` (2026-01) でフラグが削除された。
- main では `JSObject::SetPrototype` (`src/objects/js-objects.cc:5753`) が `MapUpdater::ApplyPrototypeTransition` (`src/objects/map-updater.cc:257`) を呼ぶ。root Map でプロトタイプを変えてから property 遷移を再生するので、結果の Map は遷移木につながる。

このため Node 24 (V8 13.6) 以降では、表の※の 2 行は Map を共有する。main をビルドした d8 で、1000 個が 1 つの Map を共有し、読み出しが 0.5 ns/prop になることを確かめた (`results/d8-bench.txt` の `freeze(setProto(literal,null))` と `freeze({__proto__:P,...})`)。
main でも detached のまま残るのは、prototype Map (他のオブジェクトのプロトタイプになっているオブジェクト) と、プロトタイプ遷移が溢れた場合 (`3c9a3e659`) だけである。

## 3. チューニングの余地 (main に対して)

効果の大きい順に並べた。A はパッチを試作してビルドし、効果を測った (4 章)。B〜E はソースを読んで立てた案で、「見込み」は、同じ条件で Map を共有しているケースの実測値から推定した。

### A. 辞書モードの non-extensible Map を共有する (上記の TODO(adamk))

- **場所**: `src/objects/js-objects.cc:4957` (`PreventExtensionsWithTransition` の slow path)。同じ TODO が `:4760` (sloppy arguments の preventExtensions) にもある。
- **案**: キャッシュのキーを (元の辞書 Map, integrity level, 新しい elements kind) にし、`Map::Copy` の結果を使い回す。置き場所の候補は 2 つある。
  - 元の Map の TransitionArray にある side-step transition (`src/objects/transitions.h:30`) に、`kFrozen`、`kSealed`、`kNonExtensible` の 3 種を足す。side-step transition は CloneObjectIC や `Object.assign` が使っている、遷移木とは別のキャッシュである。(当初ここに「辞書 Map もプロトタイプ遷移のために TransitionArray を持てる」と書いていたが、誤りだった。`TransitionsAccessor::PutPrototypeTransition` は辞書 Map では何もせずに返るので、既存のコードで辞書 Map が TransitionArray を持つことはない。5 章を参照。)
  - 最頻出の `slow_object_with_null_prototype_map` についてだけ、native context に frozen 版や sealed 版のスロットを足す。
- **安全だと考える理由**:
  - 辞書 Map は descriptor を持たず、プロパティの中身はオブジェクト側の辞書にあるので、コピーした Map の内容は元の Map と integrity level だけで決まる。
  - non-extensible な辞書オブジェクトは、プロパティの追加もプロトタイプの変更もできず、`delete` しても Map は変わらない。このため共有した Map から先の遷移は起きない。
  - 正規化された Map は最初から `may_have_interesting_properties` が立っている (`src/objects/map.cc:1502`)。
  - prototype Map (`is_prototype_map`) はキャッシュの対象から外す必要がある。
- **見込み**: frozen な辞書の読み出しは 49 ns → 7 ns 前後 (freeze していない辞書と同じ) になり、新しい V8 では辞書読み出しの高速化も効くようになる。生成時の Map 確保がなくなり、メモリは 1 個あたり 70 B ほど減る。
- **試作した結果** (4 章、V8 main): 1 つ目の置き場所 (side-step transition) で実装した。書いてみると、辞書モードでは integrity level が Map に出ないので、枠は 3 種ではなく 1 種で足りた。frozen な辞書の読み出しは 10〜17 ns → 1.8〜2.0 ns になり、freeze していない辞書と同じになった。生成は 300 ns → 100 ns、メモリは 1 個あたり 132 B → 92 B になった。

### B. `{__proto__: P, ...}` リテラルで毎回ランタイムを呼ぶのをやめる

- **場所**: `src/interpreter/bytecode-generator.cc:4627`。
- **現状**: 落とし穴 2 は直ったが、P が null 以外の `__proto__` を持つリテラルは、作るたびに `%InternalSetPrototype` (C++) を呼び、さらに MapUpdater を通る。12.4 では 39 ns で、`Object.create(P) + a,b,c` の 1.3 ns と比べて 30 倍遅い。main の d8 では 135 ns (`Object.create(P)` は 0.8 ns) で、差はさらに開いている (4 章の「副産物」)。
- **案**: `Object.create(P)` と同じ「指定したプロトタイプでの生成」をしてから、プロパティを DefineNamedOwn で定義する。root Map は PrototypeInfo にある ObjectCreateMap になり、TurboFan も既存の `JSCreateObject` の lowering でインライン化できる。`--fast-null-proto-literals` が null についてやっている「root Map でプロトタイプを変えてからプロパティを当てる」の、null 以外への拡張でもある。
- **注意点**: 値の評価順を保つこと (`{a: f(), __proto__: g()}`)。own なデータプロパティの定義はプロトタイプチェーンを見ないので、プロトタイプを先に設定しても観測できる差は出ないはずだが、要確認。

### C. `Object.freeze` 自体の呼び出しコスト (1.3 → 31 ns)

- **場所**: `src/builtins/builtins-definitions.h:1132` (CPP builtin)。TurboFan と Maglev には `Object.freeze` を簡約する処理がない。
- **案**:
  - CSA/Torque の fast path を作る。条件は、受け取ったのが fast mode の JSObject で、Map が deprecated ではなく、elements が空 (または `PACKED_ELEMENTS` / `HOLEY_ELEMENTS`) で、`frozen_symbol` の special transition がすでにあること。それを満たせば、Map を書き換えるだけで済む。`CopyForPreventExtensions` (`src/objects/map.cc:1974`) はフィールドの配置を変えず、`PACKED_ELEMENTS` → `PACKED_FROZEN_ELEMENTS` は同じ FixedArray をそのまま使うからである。条件に合わなければ今の C++ にフォールバックする。
  - さらに `JSCallReducer` や Maglev で、受け取るオブジェクトの Map が分かっている場合 (リテラル直後など) に、Map の書き換えとコンパイル時の依存関係の登録へ簡約する。
- **注意点**: Smi や Double の elements は先に elements kind を遷移させる必要があり、Double の場合は再確保になるので fast path の対象外にする。
- **見込み**: 1 回あたり数 ns に下がる。immutable なレコードを大量に作るコード (コンストラクタで `Object.freeze(this)` を呼ぶなど) に効く。

### D. 辞書モードのオブジェクトへの書き込み (0.4 → 6.3 ns)

- **場所**: `src/ic/handler-configuration-inl.h:183` の `StoreHandler::StoreNormal` はエントリ番号を持たない。`src/compiler/access-info.cc:45` により、TurboFan と Maglev は辞書モードへの store をインライン化しない。
- **案**: 2026 年に load 側に入った「IC が覚えたエントリ番号を使う」仕組みを、store 側にも用意する (StoreHandler にエントリ番号を持たせ、`StoreDictionaryField` を追加する)。インラインでやるのは、そのエントリのキーが一致するかの確認、details が書き込み可能なデータプロパティかの確認 (frozen な辞書を弾くため)、write barrier 付きの値の書き込みである。

### E. そのほか、小さいもの

- `src/objects/map.cc:984` `TODO(verwaest): Use inobject slack tracking for this map.`: `Object.create(P)` で使う Map は Object の initial map のコピーで、in-object のスロットが 4 個に固定されている (`JSObject::kInitialGlobalObjectUnusedPropertiesCount`)。
- `--fast-null-proto-literals` (既定は off) を有効にすると、`{__proto__: null, ...}` が遷移木につながった fast mode の Map で作られるので、freeze しても落とし穴 1 にかからない。

## 4. 案 A を試作した結果 (V8 main)

パッチ: [mizchi/v8 の `share-non-extensible-dictionary-maps-7591f7e` ブランチ](https://github.com/mizchi/v8/tree/share-non-extensible-dictionary-maps-7591f7e) の 1 コミット [`6cfbbf7`](https://github.com/mizchi/v8/commit/6cfbbf7d2c7b726dfd3318706cd50e999b579ff1) (親は V8 main の `7591f7e`)。この章と 5 章の数字はこの版で取った。最新の main に rebase した版は `share-non-extensible-dictionary-maps` ブランチにある (7 章)。mizchi/v8 は v8/v8 の fork で、main には手を入れていない

### ビルド

- 4 コア / メモリ 15 GB のクラウド VM。release ビルド (`build/args.gn`) で、DCHECK は無効、`--verify-heap` は実行時に指定できる。今回の計測に関係しない Intl / Temporal / WebAssembly は切ってある。
- かかった時間:

| 手順 | 時間 |
|---|---:|
| `gclient sync --no-history` (test262 のデータは除く) | 1 分 50 秒 |
| `gclient runhooks` (clang、gn などのダウンロード) | 17 秒 |
| 初回の `ninja d8` (2149 ステップ) | 33 分 27 秒 |
| パッチ後の `ninja d8` (961 ステップ) | 29 分 35 秒 |
| debug ビルド (`build/args-debug.gn`、Intl と Temporal を含む) の `ninja d8` (2802 ステップ、`-j 5`) | 51 分 45 秒 |

- パッチ後のビルドがほとんど速くならなかったのは、`src/flags/flag-definitions.h` と `src/objects/transitions.h` を変えたためである。どちらも多くのファイルが include しているので、全体の半分近く (961 ステップ) が再コンパイルされた。
- `js-objects.cc` だけを変えた場合の再ビルドは 14 秒だった (1 ファイルのコンパイルと d8 のリンク)。ヘッダを触らない修正なら、試行錯誤は速く回せる。

### パッチの中身

`JSObject::PreventExtensionsWithTransition` の slow path (辞書モードのオブジェクトが来たとき。main の `src/objects/js-objects.cc:4957`) で、毎回の `Map::Copy` をやめる。代わりに、新しく足した `GetNonExtensibleDictionaryMap` (パッチ後の `src/objects/js-objects.cc:4865`) で Map を選ぶ。

5 章の見直しのあと、`Map::Normalize` の slow DCHECK (`src/objects/map.cc`) を直す変更と、それを通る回帰テストのケース (`NormalizedMapCacheHit`) をパッチに足した。DCHECK だけの変更なので、release ビルドの動作と 4 章の計測値は変わらない。

- **キャッシュの置き場所**: side-step transition に `kNonExtensibleDictionaryMap` という枠を 1 つ足し (`src/objects/transitions.h`)、元の辞書 Map に TransitionArray を作ってその枠を使う。ここにコピーした non-extensible な Map を弱参照で置き、次に同じ Map のオブジェクトが来たら使い回す。辞書 Map が TransitionArray を持つのは、このパッチが初めてである (5 章)。
  - side-step transition は CloneObjectIC や `Object.assign` のために既にある仕組みである。弱参照の Map の枠 (`kFirstMapIdx`〜`kLastMapIdx`) に足しただけなので、GC やヒープ検証の扱いは既存の枠と同じになる。
  - 枠は preventExtensions、seal、freeze で共通の 1 つにした。辞書モードでは、3 つの違いが Map に出ないからである (下の「安全だと考える理由」)。
  - freeze したオブジェクトがすべて消えれば、コピーした Map も GC で回収される。
- **すでに non-extensible な場合** (seal したものをさらに freeze する場合など): elements kind が変わらなければ、今の Map をそのまま使う。変わるのはプロパティ辞書の属性だけである。
- **キャッシュを使う前の確認**: 取り出した Map が、元の Map から作ったものとまだ一致するかを確かめる (`IsReusableNonExtensibleDictionaryMap`)。見るのは、プロトタイプ、constructor、instance type とサイズ、bit_field、elements kind である。念のための防御である。
- **対象を絞った**: instance type が `JS_OBJECT_TYPE` の普通のオブジェクトだけを対象にし、prototype Map と read-only 領域の Map は外した。配列、関数、arguments、Error、API オブジェクト、String wrapper などは今までどおり毎回コピーする。sloppy arguments 用のもう 1 つの TODO (`:4760`) も手を付けていない。
- **フラグ**: `--share-non-extensible-dictionary-maps` (既定は有効) で切り替えられる。`--no-...` を付ければ元の動作になる。
- TODO(adamk) の案は「NormalizedMapCache を non-extensible な Map にも広げる」だった。NormalizedMapCache は fast mode の Map をキーにした 64 エントリの direct-mapped なキャッシュで、値の Map を弱参照で持つ (`src/objects/map.h:1321`)。今回の問題は、すでに辞書モードの Map (`slow_object_with_null_prototype_map` など) から先のコピーなので、元の Map 自体にぶら下げるほうが素直だと判断した。ただし、元の Map が NormalizedMapCache に入っている場合の扱いを見落としていた (5 章)。

### 安全だと考える理由

- 辞書モードの Map は descriptor を持たない。各プロパティの属性 (READ_ONLY、DONT_DELETE) はオブジェクト自身の `NameDictionary` にある。preventExtensions / seal / freeze の違いはオブジェクト側にだけ現れ、Map 側の違いは `is_extensible` と elements kind だけである。
  - そのため、seal したものと freeze したものが同じ Map を共有しても、`Object.isFrozen` と `Object.isSealed` は正しく答える。どちらもオブジェクトの辞書を見て判定するからである (`src/objects/js-objects.cc:4610` `TestDictionaryPropertiesIntegrityLevel`)。
- 書き込み: 辞書モードへの StoreIC (normal handler) は、書き込むたびにエントリの details を見て、READ_ONLY かアクセサなら miss にする (`src/ic/accessor-assembler.cc:1541`)。TurboFan と Maglev は辞書モードへの store をインライン化しない。プロパティの追加は、Map が non-extensible なので IC にキャッシュされない。
- 読み出し: Maglev / TurboFan の `LoadDictionaryField` が確かめるのは、IC が覚えたエントリのキーが一致するかと、それがデータプロパティかどうかだけである (`src/compiler/turboshaft/machine-lowering-reducer-inl.h:2199`)。属性 (READ_ONLY など) は見ないので、同じ Map に frozen と sealed が混ざっても結果は変わらない。
- 最適化コンパイラは、辞書モードの Map に「この Map からは遷移しない」(stable map) という依存を付けない。`StableMapDependency::IsValid` が辞書モードの Map を無効扱いにしている (`src/compiler/compilation-dependencies.cc:299`)。
- 共有した Map から先に遷移は起きない。non-extensible なのでプロパティを追加できず、プロトタイプも変えられない。`delete` しても辞書モードの Map は変わらない (辞書からエントリを消すだけ。`src/objects/js-objects.cc:1200`)。他のオブジェクトのプロトタイプになると、`OptimizeAsPrototype` が Map をコピーしてから `is_prototype_map` を立てるので (`:5386`)、共有している Map は書き換わらない。

### テスト

| テスト | ベースライン | パッチ |
|---|---|---|
| 新しい回帰テスト `object-prevent-extensions-dictionary-map.js` (9 ケース) | 失敗 (Map を共有しないので意図どおり) | 成功 |
| 既存の mjsunit から freeze / seal / preventExtensions / 辞書モードに関係するものを選んだ 175 ファイルと新しいテスト × variant (default, stress)、`--verify-heap` 付き | 新しいテストだけ失敗 | 352 件すべて成功 |
| mjsunit 全体、variant default (8333 件) | 4 件失敗 | 同じ 4 件が失敗 |
| mjsunit 全体、variant default + stress、`--verify-heap` 付き (16612 件) | — | 同じ 4 件 × 2 variant が失敗 |
| test262 全体、variant default (95639 件) | 9274 件失敗 | 同じ 9274 件が失敗 |
| test262 全体、variant stress (95639 件) | 9274 件失敗 | 同じ 9274 件が失敗 |
| test262 全体、Intl と Temporal を有効にしたビルド (`build/args-full.gn`) | — | default 103855 件、stress 102919 件、**すべて成功** |
| debug ビルド (`build/args-debug.gn`)、freeze 関連の 175 ファイルと新しいテスト × variant (default, stress)、`--verify-heap` 付き (350 件) | 新しいテストだけ失敗 | **すべて成功** |
| debug ビルド、mjsunit 全体、variant default + stress (16601 件) | 6 件失敗 | 4 件失敗 (違いは新しいテストの 2 件だけ) |
| debug ビルド、test262 全体、variant default + stress (206774 件) | **すべて成功** | **すべて成功** |

- 全体で落ちる 4 件は、ベースラインでも同じエラーで落ちる。WebAssembly を外してビルドしたこと (`regress-447206453`、`maglev/regress-539121142`)、Intl を外したこと (`maglev/string-match-reduction`、`maglev/string-to-upper-lower-case`) によるもので、パッチとは関係ない。
- 回帰テストで確かめていること: freeze した辞書オブジェクト同士が Map を共有すること。seal、freeze、preventExtensions したものが同じ Map を共有しても、`isFrozen`、`isSealed`、書き込み、`delete` の結果がオブジェクトごとに正しいこと。seal してから freeze する場合。元の Map のオブジェクトが extensible のままであること。elements を持つ場合。プロトタイプが違う辞書 Map と混ざらないこと。prototype Map は共有しないこと。GC のあとも動くこと。最適化コードからの読み書き。
- test262 について:
  - test262 は DEPS で固定されたリビジョン (`b0f0d0972a`) を取得して使った。各ファイルを strict と sloppy の両方で実行するので、件数はファイル数の約 2 倍になる。
  - 失敗の一覧は、ベースラインとパッチ版で 1 件も違わなかった (default と stress の両方)。
  - 落ちる 4637 ファイルはすべて Temporal を使うテストである (`built-ins/Temporal` が 4626、`Date.prototype.toTemporalInstant` が 9、`staging/Temporal` が 2)。このビルドは Temporal を外しているので、パッチと関係なく落ちる。
  - Intl を外したビルドでは、`intl402/` のテストはそもそも実行されない (`test/test262/testcfg.py` の `excluded_dirs`)。
  - そこで、パッチを当てたソースを Intl と Temporal を有効にしてビルドし直し (`build/args-full.gn`、2786 ステップで 41 分)、test262 を全部流した。default 103855 件、stress 102919 件で、失敗は 0 件だった。`intl402/` と Temporal のテストも含む。
  - ここでの「成功」は、`test/test262/test262.status` の期待どおりという意味である (V8 の CI と同じ基準)。status で既知の失敗 (`FAIL`) とされているテストは、失敗すれば成功と数える。
  - パッチ版で失敗が 0 件だったので、このビルドのベースラインは作っていない。
- debug ビルドについて:
  - `is_debug = true` で、DCHECK と debug code とヒープ検証が有効になる。Intl と Temporal は有効、WebAssembly は外した (`build/args-debug.gn`)。ベースラインとパッチ版を同じ設定でビルドした。
  - 6 回の実行のどれでも、DCHECK や CHECK の失敗、クラッシュ、タイムアウトは 1 件もなかった。ただし slow DCHECK (`v8_enable_slow_dchecks`) は有効にしていなかった。V8 の CI の debug bot は有効にしており、パッチはその 1 つに反する (5 章の「見落とし 1」)。
  - mjsunit で両方に共通して落ちる 4 件は、WebAssembly を外したことによる 2 テスト × 2 variant である。release で Intl のために落ちた 2 件は、Intl を有効にしたので通った。
  - ベースラインとパッチ版の違いは、新しい回帰テスト (ベースラインでだけ失敗) だけだった。test262 の結果は、両方とも失敗 0 件で同じだった。
  - 件数が release と少し違うのは、status ファイルが飛ばすテストが変わるからである (`mode == debug` や `no_i18n` の条件)。たとえば freeze 関連の 352 件が 350 件になったのは、`regress/regress-create-exception` が debug では SKIP になっているためである。
  - かかった時間 (4 並列、ベースラインのみの単独実行): mjsunit 全体 9 分、test262 全体 63 分。パッチ版は、並行してベースラインを再ビルドしていたので遅く、それぞれ 15 分と 104 分だった。
- かかった時間 (4 並列): mjsunit 全体は default だけなら 1 分、default + stress に `--verify-heap` を付けて 4 分だった。test262 全体は 1 回 8 分だった。結果の要約は `results/d8-tests.txt`。
- 試していないもの: cctest / unittests、WebAssembly を有効にしたビルド、slow DCHECK 版での test262 (mjsunit は 5 章で流した)、x64 以外のアーキテクチャ、V8 の CI にあるほかの variant。上流に送れば CI (CQ の dry run) で流れる。

### 計測

`results/d8-bench.txt`、`results/d8-memory.txt`。同じマシンで、ベースライン、パッチ、パッチを `--no-share-non-extensible-dictionary-maps` で無効にしたもの、の 3 つを続けて測った。表はベースライン → パッチ。

| 作り方 | 生成 ns/個 | 読み出し ns/prop (1000 個) | 読み出し ns/prop (8 個) | Map の数 / 1000 個 |
|---|---:|---:|---:|---:|
| `Object.create(null)` + a,b,c (freeze しない) | 47.9 → 44.5 | 1.97 → 1.85 | 1.67 → 1.72 | 1 → 1 |
| `Object.freeze(Object.create(null) + a,b,c)` | 304.7 → **100.6** | 13.63 → **1.92** | 7.75 → **1.66** | 1000 → **1** |
| `Object.seal(...)` | 335.5 → **102.9** | 14.92 → **2.00** | 7.97 → **1.71** | 1000 → **1** |
| `Object.preventExtensions(...)` | 281.3 → **90.5** | 12.37 → **1.85** | 8.05 → **2.32** | 1000 → **1** |
| `Object.freeze({__proto__: null, a, b, c})` | 287.6 → **81.8** | 10.20 → **1.80** | 8.26 → **1.60** | 1000 → **1** |
| `Object.freeze(` `delete` で辞書になったもの `)` | 541.5 → **318.3** | 16.65 → **1.92** | 7.59 → **1.62** | 1000 → **1** |
| `Object.freeze({a,b,c})` (fast mode、参考) | 32.4 → 32.9 | 0.55 → 0.55 | 0.67 → 0.59 | 1 → 1 |

メモリ (`d8-memory.js`、10 万個): `Object.freeze(Object.create(null) + a,b,c)` は 1 個あたり 132 B → **92 B** になり、freeze していない場合 (92 B) と同じになった。差の 40 B はオブジェクトごとの Map である。

- **読み出し**: freeze した辞書オブジェクトの読み出しが、freeze していない辞書と同じ速さになった。main の Maglev / TurboFan は、IC が monomorphic なら辞書の読み出しをインライン化する (1 章の「その後の V8 で入った改善」)。Map を共有したことで、その高速化が frozen な辞書にも効くようになった。
- **生成**: freeze のたびの `Map::Copy` (と、その Map が GC に与える負担) がなくなり、200 ns ほど減った。それでも freeze していない場合 (45 ns) より 40〜60 ns 遅く、fast mode の freeze (33 ns) よりもかかる。内訳は測っていないが、C++ builtin の呼び出し、elements の辞書化、(seal と freeze では) 辞書の全エントリの属性の書き換えの分と考えられる。
- **パッチの影響範囲**: freeze していない辞書オブジェクトと fast mode のオブジェクトの数値は、ベースラインと変わらない。`--no-share-non-extensible-dictionary-maps` を付けると、ベースラインと同じ数値 (Map が 1000 個) に戻る。
- main のベースラインでは、frozen な辞書の読み出しは 1000 個で 10〜17 ns、8 個で 8 ns だった。Node 22 (V8 12.4) の 49 ns / 4〜6 ns と比べると、1000 個のときの落ち込みは小さくなっている。ただし freeze していない辞書 (1.9 ns) と比べると、まだ 5〜9 倍遅い。

### 副産物: プロトタイプを後から変えるオブジェクトの生成が main では遅い

計測のついでに、プロトタイプを後から変えるケースの生成コストも main で測った。

| 作り方 (生成 ns/個) | Node 22 (V8 12.4) | main (d8、パッチなし) |
|---|---:|---:|
| `Object.setPrototypeOf({a,b,c}, null)` | 34.8 | 136.4 |
| `{__proto__: P, a, b, c}` | 39.4 | 134.6 |
| `Object.create(P)` + a,b,c (参考) | 1.3 | 0.8 |

main では落とし穴 2 が直り、Map を共有するようになった。その代わり、生成が 1 個あたり 100 ns ほど遅くなっている。`MapUpdater::ApplyPrototypeTransition` が、root Map でプロトタイプを変えてからプロパティの遷移を再生するためだと考えられる (未確認)。Node と d8 ではビルドが違うので、厳密な比較ではない。また `Object.create(P)` の 0.8〜1.3 ns は、オブジェクトがループの外に漏れないので、最適化コンパイラが確保自体を消している可能性が高い。ランタイムを呼ぶ `{__proto__: P}` ではそれができない。案 B (リテラルを最初から指定したプロトタイプで作る) の効果は、main ではさらに大きくなる。

### 上流に送る場合 (コミットメッセージと presubmit)

送り先は GitHub ではなく、Chromium の Gerrit (`chromium-review.googlesource.com` の `v8/v8`) である。`github.com/v8/v8` は公式のミラーで、v8.dev の手順にも GitHub の PR の流れはない。V8 のチェックアウトの `codereview.settings` にも Gerrit が設定されている。

送る前にやること (v8.dev/docs/contribute と V8 のチェックアウトで確認):

- 大きめの変更は、先に v8-dev メーリングリストで相談するよう書かれている。この変更は辞書モードの Map の扱いを変えるので、バグを立てるか v8-dev に投げてから送るほうがよい。
- Google の CLA に署名する。会社の仕事として出すなら Corporate CLA になる。署名は、レビューで承認されたあと、取り込まれる前まででよい。
- `AUTHORS` に名前とメールを足す。presubmit の `CheckAuthorizedAuthor` は、作者のメールが `AUTHORS` にないと警告を出す。
- 認証は chromium.googlesource.com/new-password で `.netrc` を作り、`git cl upload` で送る。

コミットメッセージは、mizchi/v8 のコミットのものである (rebase の前後で同じ)。件名は `[objects] Share maps of non-extensible dictionary-mode objects`。V8 の規約の目安 (本文はおよそ 10 行以内) に合わせて、本文は空行を含めて 10 行にした。72 桁の折り返しは V8 の `agents/shared/skills/cl-description/scripts/wrap_lines.py` で行った。フラグ (`--no-share-non-extensible-dictionary-maps` で元に戻せること)、対象を `JS_OBJECT_TYPE` に絞ったこと、メモリの数値 (132 → 92 B) は本文から外した。必要ならレビューで補う。

- 変更は 1 コミットにまとめて mizchi/v8 に置いた。`share-non-extensible-dictionary-maps` は最新の main `5797a670` の上の `c771040` (7 章)、`share-non-extensible-dictionary-maps-7591f7e` は `7591f7e` の上の `6cfbbf7` である。ファイルにしたいときは `git format-patch -1 <コミット>` で書き出し、`git am --keep-non-patch` で取り込む (`--keep-non-patch` を付けないと、件名の先頭の `[objects]` が `[PATCH]` と一緒に消える)。author はプレースホルダの `Contributor <contributor@example.com>` なので、送る前に `git commit --amend --reset-author` で自分の名前とメールにする。末尾の `Co-Authored-By:` と `Claude-Session:` の行は、この playground のコミットの規約で付けたもの。`Claude-Session:` のリンクは外の人には開けないので、上流に送るときは消す。
- `Bug:` の行はまだない。バグを立てたら、本文の後に空行を挟んで `Bug: <番号>` を足す。`Bug: None` は、エージェント向けのチェック (下記) ではエラーになる。
- V8 の `agents/rules/git-commit.md` には、エージェントが作った変更には `TAG=` と `CONV=` の段落を付ける、という規約がある。例にある `TAG=agy` は、V8 のチームが使っているエージェント向けの値と思われるので、そのままは使えない。このパッチはコーディングエージェントで作ったので、その旨は説明文かレビューで伝えるのがよい。

presubmit の結果 (`results/presubmit.txt`):

| チェック | 結果 |
|---|---|
| `git cl format --dry-run` | 整形の差分なし |
| presubmit、upload 時のチェック (`git cl upload` が走らせるもの) | エラー 0 件、警告 1 件 (作者がプレースホルダで `AUTHORS` にないため) |
| cpplint | `flag-definitions.h:1786` の行長の指摘が 1 件。main にもともとある行 (turbolev のフラグ) で、パッチの変更箇所ではない。エラー扱いにはならない |
| 説明文のチェック | 通った (件名の `[component]`、72 桁、2 行目が空行、`Bug:` の形式) |

- V8 の `PRESUBMIT.py` は、環境変数 (`CLAUDECODE`、`AI_AGENT`、`GEMINI_CLI` など) から AI エージェントが実行していると判定し、説明文のチェックを厳しくする (`_CheckAgentDescription`)。今回の環境ではこれが有効だった。わざと規約に反する説明文で流すと 4 件のエラーになったので、チェックが働いた上での 0 件である。
- 実行していないもの: OWNERS の検査 (Gerrit の code-owners プラグインに問い合わせるので、認証がないと 401 になる)、重複 CL の検査 (Gerrit に自分の CL を問い合わせる)、コミット時だけのツリーの状態の検査。どれも Gerrit に送った後で効くものである。

この環境での実行方法: `--no-history` で取ったチェックアウトには `origin/main` がないので、`git cl presubmit` は「Unable to determine default branch」で止まる。ローカルに `origin/main` を作って upstream にし、Gerrit を指定せずに `presubmit_support.py` を直接呼んだ。普通のチェックアウトで認証を済ませていれば、`git cl presubmit --upload` だけで同じものが流れる。

```bash
cd v8-build/v8
export PATH="$PWD/../depot_tools:$PATH" DEPOT_TOOLS_UPDATE=0 DEPOT_TOOLS_METRICS=0
# 上の「動かし方」で mizchi/v8 のコミット (FETCH_HEAD) をチェックアウトしたツリーで、ローカルのブランチを作る
# (rebase 後の版なら、upstream は 7591f7e ではなく 5797a6700021da9bad2afa754c2631c409a19f9d にする)
git update-ref refs/remotes/origin/main 7591f7e1344673e993bdabb1b15cc016b3898ae1
git checkout -b share-non-extensible-dictionary-maps && git branch --set-upstream-to=origin/main
git cl format --dry-run
git log -1 --format=%B > /tmp/description.txt
PRESUBMIT_ALLOW_DUPLICATE_CL=1 PRESUBMIT_SKIP_NETWORK=1 python3 ../depot_tools/presubmit_support.py \
  --upload --root "$PWD" --author "$(git log -1 --format=%ae)" \
  --description_file /tmp/description.txt --upstream origin/main
```

## 5. 見直し: なぜ今まで直っていなかったか、何を見落としていたか

4 章の数字は大きく、出す前に「速くなりすぎていないか」を確かめた。V8 の履歴と過去のレビューを読み、パッチが前提にしていたことを洗い直した。

### 結論

- 大筋は「優先度が低いまま残っていた」で合っている。2013 年に TODO として後回しにされ、その後この TODO に手を付けた変更はない (名前の変更や handle 化などで周りのコードは何度も書き換えられている)。Gerrit を検索した範囲では、この TODO を直そうとした CL (進行中のものも、却下されたものも) は見つからなかった。
- 速くなった理由は特殊なものではない。fast mode のオブジェクトなら freeze しても受けられる扱い (Map の共有、monomorphic な IC) を、辞書モードにも広げただけである。
  - 読み出しの 13.6 → 1.9 ns は、IC が megamorphic から monomorphic に戻った分である。上流でも同じ種類の遅さ (オブジェクトごとに辞書 Map ができて megamorphic になる) が、2026-09 に vitest で store が 7 倍遅くなる問題として報告され、バグとして直されている (`d6fd1b3dd`。原因は NormalizedMapCache の衝突で、今回とは別の経路)。
  - 生成の 300 → 100 ns は、主にオブジェクトごとの `Map::Copy` がなくなった分と考えられる (内訳は測っていない)。Map は old space に確保される。100 万個を作って freeze すると、ベースラインは old space に 34 MB の Map を積んで major GC が 1 回走り、パッチ版では 0 回だった (`--trace-gc`、release の d8)。
- ただし、見落としが 2 つあった。
  1. **NormalizedMapCache に入っている辞書 Map に遷移を付けていた。** V8 には「キャッシュから取り出した正規化 Map は、新しく作った正規化 Map とビット単位で一致する」ことを確かめる slow DCHECK があり、パッチはこれに反していた。4 章の debug ビルドは slow DCHECK を有効にしていなかったので、見つからなかった。V8 の CI の debug bot は slow DCHECK を有効にしている。slow DCHECK 版をビルドして、パッチ自身の回帰テストがこの DCHECK で落ちることを確かめ、DCHECK 側を直した。
  2. **リテラルの場合は、上流に別の解がすでにある。** `--fast-null-proto-literals` (2026-11 に入った。既定は off で、Finch で試す予定) を有効にすると、`Object.freeze({__proto__: null, ...})` はパッチなしでも Map を共有し、読み出しはパッチより速い。パッチでしか直らないのは、`Object.create(null)` に後からプロパティを足したものと、`delete` などで辞書モードになったものである。

### この実装になっていた理由 (履歴)

| 時期 | コミット / レビュー | 内容 |
|---|---|---|
| 2010-09 | `cfbc1eed9` "Prevent modification of cached normalized maps" | 正規化した辞書 Map をキャッシュして、無関係なオブジェクトで共有するようになった。共有された Map に、特定のオブジェクトにしか当てはまらないもの (当時は IC の stub) を付けてはいけない、というルールができた (`is_shared` ビット。今の main にこのビットはなく、代わりに下の「見落とし 1」の slow DCHECK が同じ前提を確かめている)。 |
| 2013-05 | `648e99e30` / `36e91242f` "Make Object.freeze fast" (codereview 14888005) | fast mode の freeze を遷移で共有するようにした。辞書モードの経路は「`map()->Copy()` + TODO(adamk)」としてこのとき書かれた。レビューで adamk は、NormalizedMapCache に入れなかった理由を「この用途で Map を詰め込むと、重要なケースを遅くするかもしれない」と書いている。このキャッシュは Map の簡単なハッシュで引く 64 エントリの表で、等価でない Map が来ると上書きされる。 |
| 2014-12 | `4fa7ae1c0` "Optimize Object.seal and Object.preventExtensions" (codereview 776143005) | seal と preventExtensions も同じ仕組みにした。辞書モードの経路は `SlowCopyForPreventExtensions` という名前になり、TODO はそのまま残った。レビューでは触れられていない。 |
| 2016-10、2017-04 | `532c16eca`、`3f73fecb1` | `Object.create(null)` と `{__proto__: null}` を最初から辞書モードにした (1 章)。「null プロトタイプのオブジェクトは辞書として使われる」という想定なので、freeze された辞書はまれな組み合わせになる。 |
| 2017-06 | `668194980` (v8:6450、codereview 2915863004) | 同じオブジェクトを freeze し直すたびに遷移が増えてメモリがリークする問題の修正。すでにその状態なら何もしないようにした (`TestIntegrityLevel`)。レビュアーは「十分な理由ができるまでは、これ以上最適化しなくてよい」と書いている。辞書モードのコピーには触れていない。 |
| 2024-05〜10 | `4bec1839d` ほか | side-step transition が CloneObjectIC のために導入された。パッチが使った仕組みである。クラッシュなどのため、無効化と revert を何度か繰り返した (Gerrit 5584978、5625901、5886972)。無効化や revert の一部はリリースブランチにもマージされた (5584740、5630498、5890286 など)。2024-10 の reland (5912818) で有効に戻った。これが入るまでは、辞書 Map から派生した Map を覚えておく安い置き場所がなかった。 |
| 2026-09 | `d6fd1b3dd` | NormalizedMapCache の衝突で、オブジェクトごとに辞書 Map ができて megamorphic になる問題の修正 (上記の vitest の件)。 |
| 2026-11 | `ba8098869` `--fast-null-proto-literals` (Gerrit 8476491) | `{__proto__: null, a: 1}` を fast mode で作るフラグ。レビューでは「null プロトタイプを辞書モードにしたのは、辞書として使うオブジェクトで Map が爆発しないようにするための意図的な設計だった」と指摘があり、すぐ切れるようにフラグにして、既定 off で Finch で試すことになった。 |
| 2026-10〜11 | `7587a107c`、`f97a9a89c`、`4fa369bdc` ほか | non-extensible な Map と MapUpdater、正規化のまわりの修正が続いている (nonextensible-applies-to-private 提案の実装に伴うもの)。 |

まとめると、

- この形は、2013 年に「NormalizedMapCache を汚したくない」という理由で後回しにされた。
- その後、null プロトタイプのオブジェクトが辞書モードになったことで、「freeze された辞書」は想定外の使い方になった。
- 直すのに向いた仕組み (side-step transition) が入ったのは 2024 年で、その仕組み自体もしばらく不安定だった。

side-step transition の置き場所を変える WIP の CL (7544498、6652168) もあるが、2026-02 から更新がない。

### 見落とし 1: キャッシュされた正規化 Map に遷移を付けた

`Map::Normalize` (`src/objects/map.cc:1381`) は、`ENABLE_SLOW_DCHECKS` のとき、NormalizedMapCache から取り出した Map をその場で作った正規化 Map と memcmp で比べる。比較から外しているのは、dependent code と prototype validity cell、それに prototype Map の PrototypeInfo だけである。prototype Map でない Map では、遷移を持つフィールド (`transitions_or_prototype_info_`) も比べる。

パッチは、元の辞書 Map に TransitionArray を作って side-step transition を置く。元の Map が NormalizedMapCache に入っている正規化 Map だと、この比較に引っかかる。そうなるのは、`delete` で辞書モードになったオブジェクトや、slow path の freeze で正規化されたオブジェクトである。同じ形の別のオブジェクトを正規化したとき (キャッシュに当たったとき) に、比較が失敗する。

- 4 章の debug ビルド (`build/args-debug.gn`) は `v8_enable_slow_dchecks` を有効にしていなかった。V8 の CI の debug bot は有効にしている (`infra/mb/mb_config.pyl` の `debug_bot` mixin。`V8 Linux64 - debug builder` もこれを使う)。
- 既存のコードで、辞書 Map に TransitionArray を付けるものはない。プロトタイプ遷移 (`TransitionsAccessor::PutPrototypeTransition`) は辞書 Map では何もせずに返り、CloneObjectIC も辞書 Map を対象にしない。パッチは、辞書 Map が遷移を持つ最初のケースになる。
- 意味の上では問題ないと考える。付けた遷移は「この Map の non-extensible 版」で、元の Map だけで決まり、その Map を持つどのオブジェクトにも当てはまる。2010 年のルールが禁じたのは、特定のオブジェクトにしか当てはまらないものを共有 Map に付けることだった。

slow DCHECK を有効にした debug ビルド (`build/args-debug-slow.gn`、2802 ステップで 45 分) で確かめた。

| テスト (パッチ版、variant default + stress) | 修正前 | slow DCHECK を直した後 |
|---|---|---|
| 再現用のスクリプト (同じ形の 2 個を `delete` で辞書にし、1 個目を freeze してから 2 個目を正規化する。回帰テストに `NormalizedMapCacheHit` として入れた) | `map.cc:1459` の DCHECK で落ちる | 通る |
| freeze 関連の 175 ファイルと回帰テスト、`--verify-heap` 付き (350 件) | 2 件失敗 (回帰テスト × 2。同じ DCHECK) | **すべて成功** |
| mjsunit 全体 (16601 件) | 6 件失敗 (WebAssembly を外した 4 件と、回帰テスト × 2) | 4 件失敗 (WebAssembly を外した 4 件だけ。4 章と同じ) |

- 4 章の回帰テストの `DifferentSourceMapsDoNotMix` が、まさにこの経路 (`delete` で正規化してから freeze) を通っていた。このまま送っていれば、CI の debug bot でパッチ自身のテストが落ちていた。
- 既存の mjsunit には、この経路を通るテストはなかった (落ちたのは回帰テストだけ)。
- `--no-share-non-extensible-dictionary-maps` を付けると、修正前の d8 でも落ちない。原因はパッチの共有の処理だけである。

直し方は、slow DCHECK の比較から、prototype Map 以外でも `transitions_or_prototype_info_` を外すことにした。代わりに、新しく作った Map は遷移を持たないこと、キャッシュの Map は普通の遷移を持たないこと (`NumberOfTransitions() == 0`) を確かめる (パッチの `src/objects/map.cc`)。比較はもともと dependent code などを外しており、「共有 Map に付いても、その Map のどのオブジェクトにも当てはまるもの」を外す、という既存の考え方に沿う。

別の直し方も考えたが、採らなかった。

- NormalizedMapCache に入りうる Map を共有の対象から外す: キャッシュに入っているかを安く確実に判定する方法がない。2010 年の変更が `Contains` での判定をやめたのも、その判定が当てにならないためだった (別の context に漏れた場合や、追い出された後)。
- `slow_object_with_null_prototype_map` のような、キャッシュに入らない root の辞書 Map だけを対象にする: `delete` で辞書になったものと、slow path の freeze で正規化されたものが対象から外れる。
- TODO(adamk) のとおり NormalizedMapCache 自体を広げる: 2013 年に懸念された、エントリの取り合いがそのまま起きる。

レビューでは、slow DCHECK を緩めること自体が議論になる可能性がある。

### 見落とし 2: リテラルは `--fast-null-proto-literals` で解ける

`--fast-null-proto-literals` (1 章の表) は、`{__proto__: null, a, b, c}` のように形がリテラルで分かるものを、最初から fast mode で作る。fast mode のオブジェクトの freeze は遷移で共有されるので、このフラグがあれば `Object.freeze({__proto__: null, ...})` は、パッチなしでも Map を共有する。

ベースラインとパッチ版を、それぞれフラグなしとフラグありで測った (release の d8、`results/fast-null-proto-literals.txt`)。各欄は「生成 ns/個 / 読み出し ns/prop (1000 個) / Map の数 (1000 個中)」。

| 作り方 | ベースライン | ベースライン + フラグ | パッチ | パッチ + フラグ |
|---|---|---|---|---|
| `Object.freeze({__proto__: null, a, b, c})` | 264.7 / 10.24 / 1000 | **33.2 / 0.52 / 1** | 82.2 / 1.78 / 1 | 35.8 / 0.56 / 1 |
| `Object.freeze(Object.create(null) + a,b,c)` | 307.6 / 11.25 / 1000 | 300.8 / 11.21 / 1000 | **96.9 / 1.76 / 1** | 100.5 / 1.92 / 1 |
| `Object.freeze(` `delete` で辞書になったもの `)` | 527.8 / 10.28 / 1000 | 531.0 / 12.74 / 1000 | **278.3 / 1.90 / 1** | 305.5 / 1.94 / 1 |
| `Object.freeze({a, b, c})` (fast mode、参考) | 32.3 / 0.51 / 1 | 32.3 / 0.59 / 1 | 32.1 / 0.53 / 1 | 31.8 / 0.51 / 1 |

- リテラルの場合、フラグのほうが速い。オブジェクトが fast mode のままなので、freeze しても普通のオブジェクトと同じ数字になる (生成 33 ns、読み出し 0.5 ns)。パッチでは辞書モードのままなので、読み出しは辞書の探索 (1.8 ns) になる。
- `Object.create(null)` にあとからプロパティを足した場合は、フラグでは変わらない。パッチでしか直らない。`delete` で辞書モードになったものも同じである。
- フラグは既定 off で、Finch で試す予定になっている (レビューで、そのためのトラッキング用のバグが立てられた)。既定で有効になれば、パッチの対象は上の残りの場合だけになる。

### 確認して問題がなかったこと

- 最適化コンパイラが non-extensible な Map から推論するのは、「空のプロパティ領域や空の elements は空のまま」ということだけである (`src/compiler/access-info.cc:433` `ObjectMayHaveElements`、`:447` `ObjectMayHaveOwnProperties`)。Map を共有しても、オブジェクトごとに成り立つ。
- Map をその場で書き換える処理 (プロトタイプの設定、elements kind の変更、`is_extensible` を落とす処理など) を洗い出した。どれも新しく作った Map か prototype Map が対象で、共有した non-extensible な辞書 Map を書き換えるものはなかった。
- side-step transition をたどるのは、`MapUpdater` のフィールド型の更新 (`src/objects/map-updater.cc:1302`) と遷移木の deprecate (`src/objects/map.cc:718`) である。どちらも fast mode の Map の遷移木を根からたどるので、辞書 Map には届かない。
- ヒープ検証の side-step transition のチェック (`TransitionsAccessor::IsConsistentWithBackPointers`) は、遷移先の in-object プロパティの数が元と同じことを求める。`Map::Copy` はこの値を引き継ぐので成り立つ。
- CloneObjectIC は辞書 Map を対象にしない (`GetCloneModeForMapPreCheck` の `OnlyHasSimpleProperties`)。既存の side-step transition と枠を取り合うことはない。

### upstream に出すなら

- slow DCHECK の修正と、キャッシュされた正規化 Map を通る回帰テストのケース (`NormalizedMapCacheHit`) は、パッチに入れた。slow DCHECK 版で mjsunit を流し直した結果は「見落とし 1」の表のとおり。コミットメッセージにも 1 文足した (本文は 10 行のまま)。presubmit も流し直し、結果は同じだった (エラー 0 件、`AUTHORS` の警告 1 件)。trailer (`Co-Authored-By:` など) を足した最終的なメッセージでも、説明文のチェックは通った (`results/presubmit.txt` の 4 節)。
- 送る前に、slow DCHECK を緩める以外の方針がよいかを相談するのがよい。たとえば、今回のように slow DCHECK の比較から遷移を外すのか、「side-step transition を持つ Map は、キャッシュに当たっても使わずに作り直す」のか (こちらは DCHECK を変えずに済むが、freeze したオブジェクトの Map が元の Map ごとに分かれる) は、レビュアーの好みが分かれそうである。
- CL の説明に `--fast-null-proto-literals` との関係を書く。リテラルはそちらに任せ、`Object.create(null)` と `delete` で辞書モードになったものを補う、という位置づけになる。
- side-step transition は 2024 年に何度も無効化された仕組みで、辞書 Map に遷移を付けるのは前例がない。いきなり CL を送るより、先に crbug で数字を添えて issue を立て、方針 (side-step transition を使うか、別のキャッシュにするか) を相談するのが安全である。
- issue の下書き (英語) は `upstream/crbug-issue-draft.md` に置いた。日本語訳は `upstream/crbug-issue-draft.ja.md`。
  - 構成: 要約、再現コード、原因 (TODO の箇所と 2013 年のレビュー)、計測、試作の内容、相談したい 3 点 (side-step transition でよいか、slow DCHECK の扱い、`--fast-null-proto-literals` があってもやる価値があるか)。
  - 数字は、issue 用に作った再現スクリプト `bench/crbug-repro.js` (d8 でも node でも、フラグなしで動く) の結果 (`results/crbug-repro.txt`) である。本文に貼る短い再現コードの数字は、それとは別に測った。
  - パッチへのリンクは、mizchi/v8 の rebase 後のコミット `c771040` にした (7 章)。計測の数字は rebase 前の `7591f7e` で取ったもので、下書きにもそう書いてある。author を直すなどでブランチを書き換えたら、リンクも差し替える。
  - 送る前に直すところ: コンポーネント (Blink>JavaScript>Runtime があるかを確かめる)、末尾の「AI コーディングエージェントの助けを借りた」という一文の書き方。

## 6. 回避策 (ユーザー側)

- 辞書として使う (キーが動的な) なら `Map` を使う。`Object.create(null)` で作ったものを freeze しない。
- null プロトタイプのレコードを freeze したいときは、`const NP = Object.create(null)` を 1 個だけ作り、`Object.create(NP)` にプロパティを足してから freeze する。
  - プロトタイプチェーンは o → NP → null となり、`"toString" in o` は false になる。
  - 生成は 1.2 ns (freeze 込みで 31 ns)、読み出しは 0.7 ns。
  - V8 のバージョンに関係なく効く。
- Node 22 以前 (V8 < 13.3) では、`Object.setPrototypeOf(obj, X)` や `{__proto__: P, ...}` は、プロパティを足す前の空のオブジェクトに対して使う。
- hot path で大量に作るオブジェクトの `Object.freeze` は、1 回 30 ns の呼び出しコストがかかると見積もっておく。読み出しは遅くならない。

## 7. 最新の main への rebase (2026-12-10)

パッチを V8 main の `5797a670` (2026-12-09 16:12 PST、`7591f7e` の 59 コミット後) に rebase し、ビルドとテストを流し直した。記録は `results/rebase-5797a670.txt`。上流にはまだ何も送っていない (Gerrit の CL も GitHub の PR もない)。

- rebase は衝突なしで通った。`git range-diff` でも同じパッチ (`=`) である。
  - 59 コミットのうち、パッチが触るファイルを変えたのは `src/objects/map.h` の visitor ID の一覧だけだった (`f3b159cf`)。
  - `Map::Normalize`、遷移、`PreventExtensions` に触れるコミットはなかった。
  - `DEPS` は変わっていないので、依存と test262 のリビジョンも同じである。
- mizchi/v8 のブランチ:
  - `share-non-extensible-dictionary-maps`: rebase 後の [`c771040`](https://github.com/mizchi/v8/commit/c77104059c493fd6ce2393faa23cf8214c682b3c) (親は `5797a670`)。レビューして上流に送るのはこちら。
  - `share-non-extensible-dictionary-maps-7591f7e`: rebase 前の `6cfbbf7`。4〜5 章の計測はこの版で取った。
- ビルドは 3 つ。release (`build/args-full.gn`、Intl と Temporal あり) のベースラインとパッチ版 (それぞれ 23 分ほど)、slow DCHECK 付きの debug (`build/args-debug-slow.gn`) のパッチ版 (32 分)。

```bash
cd v8-build/v8   # 「動かし方」で作ったチェックアウト。DEPS が同じなので gclient sync は要らない
git fetch https://github.com/mizchi/v8 share-non-extensible-dictionary-maps
git checkout FETCH_HEAD~1   # ベースライン (5797a670)
third_party/ninja/ninja -C out/full d8 && mkdir -p out/full-baseline && cp out/full/{d8,icudtl.dat,v8_build_config.json,v8_features.json} out/full-baseline/
git checkout FETCH_HEAD     # パッチ版 (c771040)
third_party/ninja/ninja -C out/full d8 && mkdir -p out/full-patched && cp out/full/{d8,icudtl.dat,v8_build_config.json,v8_features.json} out/full-patched/
third_party/ninja/ninja -C out/debug-slow d8
# テストは「動かし方」と同じコマンドで、--outdir を out/full-patched、out/full-baseline、out/debug-slow にした
```

| テスト (`--variants=default,stress`) | release パッチ版 | release ベースライン | slow DCHECK の debug パッチ版 |
|---|---|---|---|
| freeze 関連の一式 + 新しいテスト (`--verify-heap`) | 352 件、すべて通過 | 352 件中 2 件失敗 (新しいテスト) | 350 件、すべて通過 |
| mjsunit 全体 (release は `--verify-heap`) | 16672 件中 4 件失敗 (WebAssembly) | 16672 件中 6 件失敗 (WebAssembly の 4 件 + 新しいテスト) | 16623 件中 4 件失敗 (WebAssembly) |
| test262 全体 | 206774 件、すべて通過 | 流していない | 206774 件、すべて通過 (80 分) |

- 「WebAssembly」の 4 件は、WebAssembly を切ったビルドで `WebAssembly is not defined` になる 2 つのテスト (`maglev/regress-539121142`、`regress/regress-447206453`) で、rebase 前と同じである。
- ベースラインとの差は、新しいテスト (Map が共有されることを確かめる) だけだった。
- どのログにも `Debug check failed`、`Check failed`、`Fatal error` はなかった。
- slow DCHECK 付きで test262 を流したのは今回が初めてで、これも通った。
- presubmit は、linter のキャッシュ (`.cpplint-cache` など) を消してから流した。整形の差分なし、エラー 0 件、警告は `AUTHORS` の 1 件で、rebase 前と同じである (cpplint の指摘も、main にもともとある `flag-definitions.h:1786` の 1 件だけ)。

計測 (`bench/crbug-repro.js`、上の release の d8)。ビルド設定が `results/crbug-repro.txt` と違う (Intl あり) ので、数字は 5 章とは直接比べない。

| ケース | 生成 ns (ベース → パッチ) | 読み出し ns (ベース → パッチ) | 1000 個あたりの Map の数 |
|---|---|---|---|
| `Object.freeze(Object.create(null) + a, b, c)` | 108.6 → 66.1 | 13.93 → 1.55 | 1000 → 1 |
| `Object.freeze({__proto__: null, a, b, c})` | 109.0 → 64.5 | 8.28 → 1.54 | 1000 → 1 |
| `delete o.d` の後の `Object.freeze(o)` | 250.0 → 198.1 | 10.68 → 1.58 | 1000 → 1 |
| `Object.create(null) + a, b, c` (freeze しない) | 35.1 → 32.4 | 1.66 → 1.66 | 1 → 1 |
| `Object.freeze({a, b, c})` (fast mode) | 24.6 → 25.1 | 0.38 → 0.39 | 1 → 1 |

- パッチ版で `--no-share-non-extensible-dictionary-maps` を付けると、ベースラインと同じ傾向に戻る (読み出し 7.7〜11 ns、Map は 1000 個)。

## ファイル

- `bench/inspect.js`: 作り方ごとに fast / dictionary の別、Map を共有するか、frozen かを表示する
- `bench/bench.js`: 生成と読み出しのコスト (読み出し対象が 1000 個の場合と 8 個の場合)
- `bench/store-bench.js`: 既存プロパティへの書き込みのコスト
- `bench/memory.js`: 1 個あたりのヒープと、異なる Map の数
- `bench/ic-state.js`, `bench/ic-summary.py`: `--log-ic` の出力から読み出し箇所の IC の状態遷移を集計する
- `bench/d8-bench.js`, `bench/d8-memory.js`: `bench.js` と `memory.js` の d8 版 (4 章)
- `bench/d8-freeze-gc.js`: 100 万個を作って freeze したときの GC を `--trace-gc` で見る (5 章)
- `bench/crbug-repro.js`: crbug の issue 用の再現スクリプト。d8 でも node でも動き、`--allow-natives-syntax` と `maps` を付けると Map の数も出す (5 章)
- `results/`: 上記の実行結果。`d8-*.txt`、`presubmit.txt`、`fast-null-proto-literals.txt`、`crbug-repro.txt` 以外は Node 22 / V8 12.4。`d8-bench.txt` と `d8-memory.txt` は V8 main のベースライン、パッチ、パッチを無効にしたものの 3 つ、`d8-tests.txt` は V8 のテストの結果、`presubmit.txt` は presubmit の結果、`fast-null-proto-literals.txt`、`d8-freeze-gc.txt`、`crbug-repro.txt` は 5 章の計測 (V8 main の d8。`crbug-repro.txt` には Node 22 も含む)
- `upstream/crbug-issue-draft.md`: CL を送る前に立てる crbug の issue の下書き (英語、5 章)
- `upstream/crbug-issue-draft.ja.md`: その日本語訳
- `results/rebase-5797a670.txt`: 最新の main `5797a670` に rebase した後のビルド、テスト、presubmit、計測の結果 (7 章)
- 案 A のパッチ (回帰テストと、上流に送るときのコミットメッセージを含む) は、このディレクトリには置いていない。mizchi/v8 の `share-non-extensible-dictionary-maps` ブランチ (最新の main に rebase した `c771040`、7 章) と `share-non-extensible-dictionary-maps-7591f7e` ブランチ (4〜5 章で測った `6cfbbf7`) にある
- `build/.gclient`, `build/args.gn`: V8 main を取得してビルドするための設定。`build/args-full.gn` は、test262 を全部流すために Intl と Temporal を有効にしたもの。`build/args-debug.gn` は、それを debug ビルド (DCHECK 有効) にしたもの。`build/args-debug-slow.gn` は、さらに slow DCHECK を有効にしたもの (V8 の CI の debug bot と同じ)

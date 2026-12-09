# V8: `Object.freeze` と `Object.create(null)` が遅くなる理由とチューニングの余地

## 目的

`Object.freeze` や `Object.create(null)` で作ったオブジェクトが遅くなる理由を、V8 のソースを読んで突き止める。
あわせて、V8 側にチューニングの余地がないかを調べる。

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

- 計測環境: Node v22.23.5 (V8 12.4.254.21)、4 コアのクラウド VM。数値は 7 回の中央値で、実行ごとに ±20% 程度ぶれる。
- コードを読んだのは V8 main の `7591f7e` (2026-12-09, v16.1) と 12.4.254.21 の 2 つ。以下の行番号は main のもの。
- 最新の d8 (canary 16.1.113) のビルド済みバイナリを実行しようとしたが、この環境では許可されなかった。そのため計測は Node 22 だけで、新しい V8 での挙動はソースと履歴から判断している (下の「V8 のバージョンによる違い」)。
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

※ この 2 行は V8 12.4 (Node 22) だけの問題で、V8 13.3.54 以降 (Node 24 以降) では起きないはずである (落とし穴 2)。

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

このため Node 24 (V8 13.6) 以降では、表の※の 2 行は Map を共有するはずである (この環境では実行して確かめられていない)。
main でも detached のまま残るのは、prototype Map (他のオブジェクトのプロトタイプになっているオブジェクト) と、プロトタイプ遷移が溢れた場合 (`3c9a3e659`) だけである。

## 3. チューニングの余地 (main に対して)

効果の大きい順に並べた。どれもまだパッチを書いてビルドしたわけではなく、ソースを読んで立てた案である。「見込み」は、同じ条件で Map を共有しているケースの実測値から推定した。

### A. 辞書モードの non-extensible Map を共有する (上記の TODO(adamk))

- **場所**: `src/objects/js-objects.cc:4957` (`PreventExtensionsWithTransition` の slow path)。同じ TODO が `:4760` (sloppy arguments の preventExtensions) にもある。
- **案**: キャッシュのキーを (元の辞書 Map, integrity level, 新しい elements kind) にし、`Map::Copy` の結果を使い回す。置き場所の候補は 2 つある。
  - 元の Map の TransitionArray にある side-step transition (`src/objects/transitions.h:30`) に、`kFrozen`、`kSealed`、`kNonExtensible` の 3 種を足す。side-step transition は CloneObjectIC や `Object.assign` が使っている、遷移木とは別のキャッシュである。辞書 Map も、プロトタイプ遷移のために TransitionArray を持てる (`TransitionsAccessor::PutPrototypeTransition` は back pointer のない Map が対象)。
  - 最頻出の `slow_object_with_null_prototype_map` についてだけ、native context に frozen 版や sealed 版のスロットを足す。
- **安全だと考える理由**:
  - 辞書 Map は descriptor を持たず、プロパティの中身はオブジェクト側の辞書にあるので、コピーした Map の内容は元の Map と integrity level だけで決まる。
  - non-extensible な辞書オブジェクトは、プロパティの追加もプロトタイプの変更もできず、`delete` しても Map は変わらない。このため共有した Map から先の遷移は起きない。
  - 正規化された Map は最初から `may_have_interesting_properties` が立っている (`src/objects/map.cc:1502`)。
  - prototype Map (`is_prototype_map`) はキャッシュの対象から外す必要がある。
- **見込み**: frozen な辞書の読み出しは 49 ns → 7 ns 前後 (freeze していない辞書と同じ) になり、新しい V8 では辞書読み出しの高速化も効くようになる。生成時の Map 確保がなくなり、メモリは 1 個あたり 70 B ほど減る。

### B. `{__proto__: P, ...}` リテラルで毎回ランタイムを呼ぶのをやめる

- **場所**: `src/interpreter/bytecode-generator.cc:4627`。
- **現状**: 落とし穴 2 は直ったが、P が null 以外の `__proto__` を持つリテラルは、作るたびに `%InternalSetPrototype` (C++) を呼び、さらに MapUpdater を通る。12.4 では 39 ns で、`Object.create(P) + a,b,c` の 1.3 ns と比べて 30 倍遅い (main では計測できていない)。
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

## 4. 回避策 (ユーザー側)

- 辞書として使う (キーが動的な) なら `Map` を使う。`Object.create(null)` で作ったものを freeze しない。
- null プロトタイプのレコードを freeze したいときは、`const NP = Object.create(null)` を 1 個だけ作り、`Object.create(NP)` にプロパティを足してから freeze する。
  - プロトタイプチェーンは o → NP → null となり、`"toString" in o` は false になる。
  - 生成は 1.2 ns (freeze 込みで 31 ns)、読み出しは 0.7 ns。
  - V8 のバージョンに関係なく効く。
- Node 22 以前 (V8 < 13.3) では、`Object.setPrototypeOf(obj, X)` や `{__proto__: P, ...}` は、プロパティを足す前の空のオブジェクトに対して使う。
- hot path で大量に作るオブジェクトの `Object.freeze` は、1 回 30 ns の呼び出しコストがかかると見積もっておく。読み出しは遅くならない。

## ファイル

- `bench/inspect.js`: 作り方ごとに fast / dictionary の別、Map を共有するか、frozen かを表示する
- `bench/bench.js`: 生成と読み出しのコスト (読み出し対象が 1000 個の場合と 8 個の場合)
- `bench/store-bench.js`: 既存プロパティへの書き込みのコスト
- `bench/memory.js`: 1 個あたりのヒープと、異なる Map の数
- `bench/ic-state.js`, `bench/ic-summary.py`: `--log-ic` の出力から読み出し箇所の IC の状態遷移を集計する
- `results/`: 上記の実行結果 (Node 22 / V8 12.4)

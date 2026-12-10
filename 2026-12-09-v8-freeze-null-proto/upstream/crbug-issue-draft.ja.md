# crbug issue の下書き (日本語訳)

`crbug-issue-draft.md` (英語) の日本語訳。読むための訳で、issue には英語版を出す。コードブロックは原文のまま。

issues.chromium.org で新しい issue を作るときに設定する欄:

- コンポーネント: Blink>JavaScript>Runtime (分からなければ Blink>JavaScript)
- 種類: Bug
- タイトル: `Object.freeze/seal/preventExtensions が、辞書モードのオブジェクトごとに別の Map を作る`

パッチへのリンクは、mizchi/v8 の fork (`share-non-extensible-dictionary-maps` ブランチ) のコミット。author を直すなどでブランチを書き換えたら、リンクも差し替える。線より下が issue の本文。

---

**要約**

`Object.freeze`、`Object.seal`、`Object.preventExtensions` は、辞書モードのオブジェクトに適用されるたびに、その Map をコピーします。このため、こうして freeze したオブジェクト同士が Map を共有することはありません。それらを多数見るプロパティアクセス箇所は megamorphic になります。こうしたオブジェクトからの読み出しは、freeze していない同じオブジェクトと比べて遅くなります。V8 main では約 5 倍 (9.5 ns 対 1.8 ns)、Node 22 / V8 12.4 では約 7 倍 (37 ns 対 5 ns) です。

影響を受けるもの:

- freeze (または seal、preventExtensions) した `Object.create(null)` のオブジェクト
- `{__proto__: null, ...}` リテラル (`--fast-null-proto-literals` を使わない場合)
- 辞書モードになったあらゆるオブジェクト (たとえば `delete` の後)

fast mode のオブジェクトは影響を受けません。integrity level の Map は遷移を通じて共有されるからです。

**再現** (d8 でも node でも、フラグなしで動く)

```js
const FREEZE = true;  // set to false to compare
function make(i) {
  const o = Object.create(null);
  o.a = i; o.b = i; o.c = i;
  return FREEZE ? Object.freeze(o) : o;
}
const objs = Array.from({ length: 1000 }, (_, i) => make(i));
function sum(objs) {
  let s = 0;
  for (let i = 0; i < objs.length; i++) s += objs[i].a + objs[i].b + objs[i].c;
  return s;
}
for (let i = 0; i < 1000; i++) sum(objs);  // warm up
const t0 = performance.now();
for (let i = 0; i < 10000; i++) sum(objs);
const ns = ((performance.now() - t0) * 1e6) / (10000 * 1000 * 3);
(typeof console !== "undefined" ? console.log : print)(`${ns.toFixed(2)} ns per load`);
```

d8 (main、release、x64) では、`FREEZE = true` で 1 回の読み出しが 13.40 ns、`FREEZE = false` で 2.05 ns でした。Node 22 では 37.47 ns 対 4.93 ns です。

オブジェクト同士は Map を共有しません:

```
d8 --allow-natives-syntax -e 'const f = () => Object.freeze(Object.create(null)); print(%HaveSameMap(f(), f()))'
false
```

**原因**

`JSObject::PreventExtensionsWithTransition` の辞書モードの経路 (7591f7e の src/objects/js-objects.cc:4957):

```cpp
    // Create a new map, since other objects with this map may be extensible.
    // TODO(adamk): Extend the NormalizedMapCache to handle non-extensible maps.
    DirectHandle<Map> new_map =
        Map::Copy(isolate, direct_handle(object->map(), isolate),
                  "SlowCopyForPreventExtensions");
    new_map->set_is_extensible(false);
```

この TODO は "Make Object.freeze fast" (2013 年、https://codereview.chromium.org/14888005/) からのものです。そのレビューでは、これらの Map を NormalizedMapCache に入れると、より重要なケースが遅くなるかもしれない、という懸念が示されていました。

辞書モードのオブジェクトの integrity level は、そのオブジェクトのプロパティ辞書 (と elements の辞書) にあります。コピーした Map が元の Map と違うのは `is_extensible` と elements kind だけです。したがってコピーは元の Map と新しい elements kind だけで決まり、共有できるはずです。

症状は crrev.com/c/8397811 と同じです (オブジェクトごとの辞書 Map のせいでアクセスが megamorphic になる。vitest で見つかったもの)。ただし経路は別です。

**計測**

V8 main 7591f7e、release、x64 の d8、4 コアの VM。7 回の中央値で、実行ごとに ±20% 程度ぶれます。「読み出し」は、そうしたオブジェクトを 1000 個見るアクセス箇所での、プロパティ 1 回の読み出しの ns です。「試作」は下で説明するパッチです。

| ケース | 生成 ns (ベース → 試作) | 読み出し ns (ベース → 試作) | 1000 個あたりの Map の数 |
|---|---|---|---|
| `Object.freeze(Object.create(null) + a, b, c)` | 128 → 86 | 9.48 → 1.86 | 1000 → 1 |
| `Object.freeze({__proto__: null, a, b, c})` | 118 → 79 | 15.39 → 1.90 | 1000 → 1 |
| `delete o.d` の後の `Object.freeze(o)` | 296 → 234 | 9.55 → 1.97 | 1000 → 1 |
| `Object.create(null) + a, b, c` (freeze しない) | 43 → 40 | 1.82 → 1.84 | 1 → 1 |
| `Object.freeze({a, b, c})` (fast mode) | 28 → 27 | 0.44 → 0.47 | 1 → 1 |

メモリ: freeze した `Object.create(null)` のオブジェクトは、1 個あたり 132 → 92 バイトになります (差の 40 バイトが Map)。このオブジェクトを 100 万個作って freeze すると、old space に約 34 MB の Map が積まれ、mark-compact が 1 回走ります (試作では 0 回)。

`--fast-null-proto-literals` (crrev.com/c/8476491) を使うと、`{__proto__: null}` リテラルのケースはすでに解決しており、しかもこちらのほうがよい結果になります (fast mode なので、生成 30 ns、読み出し 0.44 ns)。`Object.create(null)` のケースと `delete` のケースは、このフラグでは変わりません。

**試作した修正** (https://github.com/mizchi/v8/commit/c77104059c493fd6ce2393faa23cf8214c682b3c)

- non-extensible なコピーを、元の辞書 Map の弱参照の side-step transition としてキャッシュします (新しい種類 `kNonExtensibleDictionaryMap`)。同じ Map を持っていたオブジェクトは、そのコピーを共有するようになります。
- キャッシュした Map は、元の Map とまだ一致する間だけ使い回します。確かめるのは、プロトタイプ、constructor、instance type とサイズ、bit_field、elements kind です。
- 対象は、prototype Map でも読み取り専用でもない `JS_OBJECT_TYPE` の Map だけです。配列、関数、arguments オブジェクト、API オブジェクトなどは、今までどおりオブジェクトごとにコピーします。
- すでに non-extensible な辞書 Map (seal してから freeze する場合) は、elements kind が変わらなければそのまま使います。変わるのは辞書だけです。
- フラグ `--share-non-extensible-dictionary-maps` (試作では既定で有効) で、フラグ 1 つで元の動作に戻せます。
- テスト:
  - 新しい mjsunit のテスト。
  - release と debug のビルドで mjsunit 全体と test262 全体を実行し、新たな失敗はありませんでした。
  - slow DCHECK を有効にした debug ビルドで mjsunit 全体と test262 全体を実行し、新たな失敗はありませんでした。
  - main 5797a670 に衝突なしで rebase し、そこでもテストを流し直しました (release と slow DCHECK の debug ビルド)。結果は同じでした。上の数字は 7591f7e で測ったものです。

**CL を送る前に聞きたいこと**

1. この変更で、辞書 Map が初めて TransitionArray を持つことになります。今は `PutPrototypeTransition` も clone IC も辞書 Map を飛ばしています。side-step transition はこの用途の置き場所として許容できますか。それとも別のキャッシュのほうがよいですか。
2. 元の Map は、NormalizedMapCache の Map の場合があります (たとえば `delete` の後)。`Map::Normalize` の slow DCHECK (src/objects/map.cc:1459) は、キャッシュの Map を新しく作った Map と `transitions_or_prototype_info_` も含めて比べるので、新しい遷移に引っかかります。試作では、prototype Map 以外でもこのフィールドを比較から外し、キャッシュの Map が普通の遷移を持たないことを確かめるようにしました。別案は、side-step transition を持つキャッシュの Map は使い回さないことです。どちらがよいですか。
3. `--fast-null-proto-literals` があり、null プロトタイプのオブジェクトは辞書として使うという設計意図もあります。それでも、`Object.create(null)` のオブジェクトと `delete` で正規化されたオブジェクトのために、これをやる価値はありますか。

CL をアップロードしてレビューに出すことができます。試作のパッチと計測は、AI コーディングエージェントの助けを借りて作りました。

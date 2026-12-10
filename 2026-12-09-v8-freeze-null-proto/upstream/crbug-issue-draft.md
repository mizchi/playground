# crbug issue draft

Fields to set on issues.chromium.org (new issue):

- Component: Blink>JavaScript>Runtime (or Blink>JavaScript if unsure)
- Type: Bug
- Title: `Object.freeze/seal/preventExtensions give every dictionary-mode object its own map`

The patch link is the commit on the mizchi/v8 fork (branch `share-non-extensible-dictionary-maps`). If the branch is rewritten (for example to reset the author), update the link. Everything below the line is the issue body.

---

**Summary**

`Object.freeze`, `Object.seal` and `Object.preventExtensions` copy the map of every dictionary-mode object they are applied to. Objects frozen this way never share a map, so a property access site that sees many of them goes megamorphic. Loads on such objects are about 5x slower than on the same objects unfrozen in V8 main (9.5 vs 1.8 ns), and about 7x slower in Node 22 / V8 12.4 (37 vs 5 ns).

Affected: frozen (sealed, non-extensible) `Object.create(null)` objects, `{__proto__: null, ...}` literals (unless `--fast-null-proto-literals`), and any object that went to dictionary mode, e.g. after `delete`. Fast-mode objects are not affected: their integrity-level maps are shared through transitions.

**Repro** (d8 or node, no flags)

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

d8 (main, release x64): 13.40 ns per load with `FREEZE = true`, 2.05 ns with `FREEZE = false`. Node 22: 37.47 vs 4.93 ns.

The objects do not share a map:

```
d8 --allow-natives-syntax -e 'const f = () => Object.freeze(Object.create(null)); print(%HaveSameMap(f(), f()))'
false
```

**Cause**

`JSObject::PreventExtensionsWithTransition`, dictionary-mode path (src/objects/js-objects.cc:4957 at 7591f7e):

```cpp
    // Create a new map, since other objects with this map may be extensible.
    // TODO(adamk): Extend the NormalizedMapCache to handle non-extensible maps.
    DirectHandle<Map> new_map =
        Map::Copy(isolate, direct_handle(object->map(), isolate),
                  "SlowCopyForPreventExtensions");
    new_map->set_is_extensible(false);
```

The TODO dates from "Make Object.freeze fast" (2013, https://codereview.chromium.org/14888005/). The review noted the worry that putting these maps into the NormalizedMapCache could slow down more important cases.

For a dictionary-mode object, the integrity level lives in its property dictionary (and element dictionary). The copied map differs from the original only in `is_extensible` and the elements kind, so it depends on nothing but the original map and the new elements kind, and could be shared.

The symptom is the same as in crrev.com/c/8397811 (per-object dictionary maps making accesses megamorphic, seen in vitest), through a different path.

**Measurements**

V8 main 7591f7e, release x64 d8, 4-core VM. Medians of 7, about ±20% between runs. "load" is ns per property load at a site that sees 1000 such objects. "prototype" is the patch described below.

| case | create ns, base → prototype | load ns, base → prototype | maps per 1000 objects |
|---|---|---|---|
| `Object.freeze(Object.create(null) + a, b, c)` | 128 → 86 | 9.48 → 1.86 | 1000 → 1 |
| `Object.freeze({__proto__: null, a, b, c})` | 118 → 79 | 15.39 → 1.90 | 1000 → 1 |
| `Object.freeze(o)` after `delete o.d` | 296 → 234 | 9.55 → 1.97 | 1000 → 1 |
| `Object.create(null) + a, b, c` (not frozen) | 43 → 40 | 1.82 → 1.84 | 1 → 1 |
| `Object.freeze({a, b, c})` (fast mode) | 28 → 27 | 0.44 → 0.47 | 1 → 1 |

Memory: 132 → 92 bytes per frozen `Object.create(null)` object (the extra 40 bytes are the map). Creating and freezing 1e6 such objects puts about 34 MB of maps into old space and triggers a mark-compact (none with the prototype).

With `--fast-null-proto-literals` (crrev.com/c/8476491), the `{__proto__: null}` literal case is already solved, and better (fast mode: 30 ns create, 0.44 ns load). The `Object.create(null)` case and the `delete` case do not change with that flag.

**Prototype fix** (https://github.com/mizchi/v8/commit/c77104059c493fd6ce2393faa23cf8214c682b3c)

- Cache the non-extensible copy as a weak side-step transition on the original dictionary map (new kind `kNonExtensibleDictionaryMap`). Objects that had the same map then share the copy.
- The cached map is reused only while it still matches the original: prototype, constructor, instance type and size, bit_field, and elements kind.
- Only `JS_OBJECT_TYPE` maps that are neither prototype maps nor read-only. Arrays, functions, arguments objects, API objects and so on keep the per-object copy.
- An already non-extensible dictionary map (seal, then freeze) is kept when the elements kind does not change. Only the dictionaries change.
- Flag `--share-non-extensible-dictionary-maps` (on in the prototype), so the old behavior is one flag away.
- Tests:
  - New mjsunit test.
  - Whole mjsunit and test262 on release and debug builds: no new failures.
  - Whole mjsunit and test262 on a debug build with slow DCHECKs: no new failures.
  - Rebased onto main 5797a670 without conflicts and reran the tests there (release and slow-DCHECK debug builds): the same results. The numbers above are from 7591f7e.

**Questions before sending a CL**

1. With this change, dictionary maps get a TransitionArray for the first time; today `PutPrototypeTransition` and the clone IC skip them. Is a side-step transition an acceptable place for this, or would you prefer another cache?
2. The original map can be a map from the NormalizedMapCache (e.g. after `delete`). The slow DCHECK in `Map::Normalize` (src/objects/map.cc:1459) compares a cached map with a fresh one, including `transitions_or_prototype_info_`, so the new transition trips it. The prototype excludes that field for non-prototype maps too, and checks that the cached map has no regular transitions. An alternative is to not reuse cached maps that have side-step transitions. Which do you prefer?
3. Given `--fast-null-proto-literals` and the intent that null-prototype objects are dictionaries, is this still worth doing for `Object.create(null)` objects and objects normalized by `delete`?

I can upload the CL for review. The prototype patch and the measurements were made with the help of an AI coding agent.

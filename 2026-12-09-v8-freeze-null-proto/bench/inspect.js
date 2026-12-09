// node --allow-natives-syntax inspect.js
// Prints the object representation V8 picks for each way of making an object.
const cases = {
  "literal {a,b}": () => ({ a: 1, b: 2 }),
  "Object.create(null) + a,b": () => { const o = Object.create(null); o.a = 1; o.b = 2; return o; },
  "{__proto__:null, a, b}": () => ({ __proto__: null, a: 1, b: 2 }),
  "setPrototypeOf({a,b}, null)": () => Object.setPrototypeOf({ a: 1, b: 2 }, null),
  "{__proto__:null, ...{a,b}}": () => ({ __proto__: null, ...{ a: 1, b: 2 } }),
  "Object.create(proto) + a,b": (() => { const p = {}; return () => { const o = Object.create(p); o.a = 1; o.b = 2; return o; }; })(),
  "freeze({a,b})": () => Object.freeze({ a: 1, b: 2 }),
  "freeze(Object.create(null)+a,b)": () => { const o = Object.create(null); o.a = 1; o.b = 2; return Object.freeze(o); },
  "freeze(setPrototypeOf({a,b},null))": () => Object.freeze(Object.setPrototypeOf({ a: 1, b: 2 }, null)),
  "{a,b} then delete b": () => { const o = { a: 1, b: 2 }; delete o.b; return o; },
  "freeze({a,b} then delete b)": () => { const o = { a: 1, b: 2, c: 3 }; delete o.b; return Object.freeze(o); },
  "freeze([1,2,3])": () => Object.freeze([1, 2, 3]),
  "freeze([1.5,2.5])": () => Object.freeze([1.5, 2.5]),
};

const rows = [];
for (const [name, make] of Object.entries(cases)) {
  const x = make(), y = make();
  rows.push({
    case: name,
    fastProps: %HasFastProperties(x),
    dictElems: %HasDictionaryElements(x),
    sameMap: %HaveSameMap(x, y),
    frozen: Object.isFrozen(x),
  });
}
console.log(`node ${process.version} / V8 ${process.versions.v8}`);
console.table(rows);

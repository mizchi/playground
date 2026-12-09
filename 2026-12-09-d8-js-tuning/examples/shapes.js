// d8 --allow-natives-syntax examples/shapes.js
// Check how V8 represents objects: fast / dictionary properties, shared maps,
// elements kinds.

function check(label, a, b) {
  print(`${label.padEnd(36)} fast=${%HasFastProperties(a)} sameMap=${%HaveSameMap(a, b)}`);
}

check("{x, y} literal", { x: 1, y: 2 }, { x: 3, y: 4 });
check("{x, y} vs {y, x}", { x: 1, y: 2 }, { y: 4, x: 3 });
check("Object.create(null)", Object.create(null), Object.create(null));

const d1 = { a: 1, b: 2 }; delete d1.a;     // delete -> dictionary (in V8 main, even for the last property)
const d2 = { a: 1, b: 2 }; delete d2.a;
check("after delete", d1, d2);

const f1 = Object.freeze({ a: 1 }), f2 = Object.freeze({ a: 2 });
check("Object.freeze({a})", f1, f2);

print("");
print(`[1, 2, 3]          smi=${%HasSmiElements([1, 2, 3])} packed=${%HasFastPackedElements([1, 2, 3])}`);
// Note: %HasPackedElements means PACKED_ELEMENTS (object elements) only.
print(`["a", "b"]         object=${%HasObjectElements(["a", "b"])} PACKED_ELEMENTS=${%HasPackedElements(["a", "b"])}`);
print(`[1.5, 2]           double=${%HasDoubleElements([1.5, 2])}`);
print(`[1, , 3]           holey=${%HasHoleyElements([1, , 3])}`);
const big = []; big[100000] = 1;
print(`big[100000] = 1    dictionary=${%HasDictionaryElements(big)}`);

print("");
%DebugPrint({ x: 1, y: 2 });

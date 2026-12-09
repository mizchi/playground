// node --log-ic --logfile=ic.log --no-logfile-per-isolate ic-state.js && python3 ic-summary.py ic.log
// One load site per case. Case k puts its load on line k+2 of its generated
// function, so ic-summary.py can tell the cases apart in the IC log.
"use strict";
const mk = {
  "literal": (i) => ({ a: i }),
  "freeze(literal)": (i) => Object.freeze({ a: i }),
  "Object.create(null)": (i) => { const o = Object.create(null); o.a = i; return o; },
  "freeze(Object.create(null))": (i) => { const o = Object.create(null); o.a = i; return Object.freeze(o); },
  "setProto(literal,null)": (i) => Object.setPrototypeOf({ a: i }, null),
  "freeze(setProto(literal,null))": (i) => Object.freeze(Object.setPrototypeOf({ a: i }, null)),
};
Object.entries(mk).forEach(([name, make], k) => {
  const pool = Array.from({ length: 20 }, (_, i) => make(i));
  const read = new Function("pool", "\n".repeat(k) + "let s = 0; for (const o of pool) s += o.a; return s;");
  for (let r = 0; r < 3; r++) read(pool);
});
console.log(Object.keys(mk).join("\n"));

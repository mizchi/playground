// d8 --prof --logfile=prof.log --no-logfile-per-isolate examples/prof.js
// <v8>/tools/linux-tick-processor prof.log    (or: node --prof-process prof.log)
//
// Two ways to build the same records. The second one spends its time in the
// C++ runtime: Object.freeze on dictionary-mode objects copies a map for every
// object, and the reads go megamorphic.

function makeFast(i) { return Object.freeze({ id: i, name: "n" + (i & 7), score: i * 2 }); }
function makeDict(i) {
  const o = Object.create(null);
  o.id = i; o.name = "n" + (i & 7); o.score = i * 2;
  return Object.freeze(o);
}

function total(records) {
  let s = 0;
  for (let i = 0; i < records.length; i++) s += records[i].id + records[i].score;
  return s;
}

function run(make, n) {
  const records = [];
  for (let i = 0; i < n; i++) records.push(make(i));
  let s = 0;
  for (let r = 0; r < 20; r++) s += total(records);
  return s;
}

for (let k = 0; k < 5; k++) {
  run(makeFast, 100_000);
  run(makeDict, 100_000);
}
print("done");

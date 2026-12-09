// d8 --no-lazy-feedback-allocation --log-ic --logfile=ic.log --no-logfile-per-isolate examples/ic.js
// python3 tools/ic-summary.py ic.log
//
// Four read sites (o.x), each fed with objects of a different variety.

// n objects that all have x as their first property, plus one extra property
// with a different name each: n different maps, but x is at the same offset.
function sameOffset(n) {
  const objs = [];
  for (let i = 0; i < n; i++) objs.push({ x: i, ["p" + i]: 0 });
  return objs;
}
// n objects where x comes after 0..n-1 other properties: different maps and
// a different offset for x.
function differentOffsets(n) {
  const objs = [];
  for (let i = 0; i < n; i++) {
    const o = {};
    for (let j = 0; j < i; j++) o["q" + j] = j;
    o.x = i;
    objs.push(o);
  }
  return objs;
}

function readMono(o) { return o.x; }      // 1 map
function readPoly(o) { return o.x; }      // 3 maps, different offsets
function readHomo(o) { return o.x; }      // 10 maps, same offset
function readMega(o) { return o.x; }      // 10 maps, different offsets

const mono = sameOffset(1), poly = differentOffsets(3);
const homo = sameOffset(10), mega = differentOffsets(10);
let sum = 0;
for (let r = 0; r < 3; r++) {
  for (let i = 0; i < mono.length; i++) sum += readMono(mono[i]);
  for (let i = 0; i < poly.length; i++) sum += readPoly(poly[i]);
  for (let i = 0; i < homo.length; i++) sum += readHomo(homo[i]);
  for (let i = 0; i < mega.length; i++) sum += readMega(mega[i]);
}
print(sum);

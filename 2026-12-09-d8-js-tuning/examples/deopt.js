// d8 --trace-opt --trace-deopt examples/deopt.js
// A hot function is optimized for the shapes it has seen, then deoptimizes
// when a new shape arrives. No natives syntax: tiering happens on its own.

function norm(p) { return Math.sqrt(p.x * p.x + p.y * p.y); }

function run(make, n) {
  let s = 0;
  for (let i = 0; i < n; i++) s += norm(make(i));
  return s;
}

print("phase 1: {x, y}");
run((i) => ({ x: i, y: 1 }), 200000);
print("phase 2: {y, x} (a different map)");
run((i) => ({ y: 1, x: i }), 200000);
print("phase 3: {x: double, y}");
run((i) => ({ x: i + 0.5, y: 1 }), 200000);
print("done");

// d8 --allow-natives-syntax examples/tiers.js
// Force a function through the tiers (Ignition -> Sparkplug -> Maglev ->
// TurboFan) and read back which tier it is running in.

// Bits of %GetOptimizationStatus (src/runtime/runtime.h, enum OptimizationStatus).
const BITS = [
  "IsFunction", "NeverOptimize", "MaybeDeopted", "Optimized", "Maglevved",
  "TurboFanned", "Interpreted", "MarkedForOptimization",
  "MarkedForConcurrentOptimization", "OptimizingConcurrently", "IsExecuting",
  "TopmostFrameIsTurboFanned", "LiteMode", "MarkedForDeoptimization",
  "Baseline", "TopmostFrameIsInterpreted", "TopmostFrameIsBaseline", "IsLazy",
  "TopmostFrameIsMaglev", "OptimizeOnNextCallOptimizesToMaglev",
  "OptimizeMaglevOptimizesToTurbofan", "MarkedForMaglevOptimization",
  "MarkedForConcurrentMaglevOptimization",
];
function tier(f) {
  if (%ActiveTierIsTurbofan(f)) return "TurboFan";
  if (%ActiveTierIsMaglev(f)) return "Maglev";
  if (%ActiveTierIsSparkplug(f)) return "Sparkplug";
  if (%ActiveTierIsIgnition(f)) return "Ignition";
  return "-";
}
function status(f) {
  const s = %GetOptimizationStatus(f);
  const bits = BITS.filter((_, i) => s & (1 << i)).filter((n) => n !== "IsFunction");
  return `${tier(f).padEnd(10)} [${bits.join(" ")}]`;
}

function add(a, b) { return a + b; }

print(`lazy (never called):   ${status(add)}`);
%PrepareFunctionForOptimization(add);   // keep feedback; needed before forcing a tier
add(1, 2); add(3, 4);
print(`after 2 calls:         ${status(add)}`);
%CompileBaseline(add);
print(`%CompileBaseline:      ${status(add)}`);
%OptimizeMaglevOnNextCall(add);
add(5, 6);
print(`%OptimizeMaglev...:    ${status(add)}`);
%OptimizeFunctionOnNextCall(add);
add(7, 8);
print(`%OptimizeFunction...:  ${status(add)}`);
add("x", "y");                          // feedback said "Smi + Smi": deopt
print(`add("x", "y"):         ${status(add)}`);
add(9, 10);
print(`next call:             ${status(add)}`);

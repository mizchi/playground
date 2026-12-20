import Bench

/-- `f` を `reps` 回呼び、最速の時間 (ナノ秒) と結果を返す。 -/
def timeIt (reps : Nat) (f : Unit → UInt64) : IO (Nat × UInt64) := do
  let mut best := 0
  let mut r : UInt64 := 0
  for k in [0:reps] do
    let t0 ← IO.monoNanosNow
    r := f ()
    let t1 ← IO.monoNanosNow
    if k == 0 || t1 - t0 < best then best := t1 - t0
  return (best, r)

def main (args : List String) : IO Unit := do
  let scale := (args.headD "1").toNat!
  let benches : List (String × (Unit → UInt64)) := [
    ("collatz", fun _ => collatzBench (1000000 * scale.toUInt64)),
    ("sieve",   fun _ => sieveBench (10000000 * scale.toUInt64)),
    ("sieve-bytes", fun _ => sieveBytesBench (10000000 * scale.toUInt64)),
    ("tree",    fun _ => treeBench 20 (10 * scale.toUInt64)),
    ("search",  fun _ => searchBench 1000000 (3000000 * scale.toUInt64)),
    ("sort",    fun _ => sortBench (1000000 * scale.toUInt64))
  ]
  for (name, f) in benches do
    let (ns, r) ← timeIt 10 f
    IO.println s!"lean-native\t{name}\t{ns / 1000000}\t{r}"

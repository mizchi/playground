/-!
ベンチマークの核。Lean で直接コンパイルするものと、inlean で Rust に変換するものが同じこのファイルを使う。
各関数は仕事全体をして、検算用の値を 1 つ返す。境界を何度も越えないようにするため。
-/

/-! ## 1. スカラーだけ: Collatz の手数の合計 -/

def collatzSteps (fuel x s : UInt64) : UInt64 :=
  if h : fuel = 0 then s
  else if x ≤ 1 then s
  else collatzSteps (fuel - 1) (if x % 2 == 0 then x / 2 else 3 * x + 1) (s + 1)
termination_by fuel.toNat
decreasing_by
  have : fuel.toNat ≠ 0 := by
    intro h'; apply h; exact UInt64.toNat_inj.mp (by simpa using h')
  rw [UInt64.toNat_sub_of_le _ _ (by
    rw [UInt64.le_iff_toNat_le]; simp; omega)]
  simp; omega

set_option linter.unusedVariables false in
def collatzSum (i n acc : UInt64) : UInt64 :=
  if h : n ≤ i then acc
  else collatzSum (i + 1) n (acc + collatzSteps 1000 i 0)
termination_by n.toNat - i.toNat
decreasing_by
  have hi : i.toNat < n.toNat := by
    rw [UInt64.le_iff_toNat_le] at h; omega
  have hn : n.toNat < 2 ^ 64 := UInt64.toNat_lt_size n
  have : (i + 1).toNat = i.toNat + 1 := by
    rw [UInt64.toNat_add]; simp; omega
  omega

@[export collatz_bench]
def collatzBench (n : UInt64) : UInt64 := collatzSum 1 n 0

/-! ## 2. 配列の破壊的更新: エラトステネスのふるい -/

def clearMultiples (a : Array Bool) (j step n : Nat) : Array Bool :=
  if j ≤ n ∧ 0 < step then clearMultiples (a.set! j false) (j + step) step n else a
termination_by n + 1 - j

def sieve (n : Nat) : Array Bool := Id.run do
  let mut a := Array.replicate (n + 1) true
  a := a.set! 0 false
  a := a.set! 1 false
  for i in [2:n + 1] do
    if i * i > n then break
    if a[i]! then
      a := clearMultiples a (i * i) i n
  return a

@[export sieve_bench]
def sieveBench (n : UInt64) : UInt64 :=
  (sieve n.toNat).foldl (fun c b => if b then c + 1 else c) 0

/-- 同じふるいを、要素を詰めて並べる `ByteArray` で書いたもの。 -/
def clearMultiplesB (a : ByteArray) (j step n : Nat) : ByteArray :=
  if j ≤ n ∧ 0 < step then clearMultiplesB (a.set! j 0) (j + step) step n else a
termination_by n + 1 - j

def sieveB (n : Nat) : ByteArray := Id.run do
  let mut a := ByteArray.emptyWithCapacity (n + 1)
  for _ in [0:n + 1] do
    a := a.push 1
  a := a.set! 0 0
  a := a.set! 1 0
  for i in [2:n + 1] do
    if i * i > n then break
    if a[i]! == 1 then
      a := clearMultiplesB a (i * i) i n
  return a

@[export sieve_bytes_bench]
def sieveBytesBench (n : UInt64) : UInt64 :=
  (sieveB n.toNat).foldl (fun c b => c + b.toUInt64) 0

/-! ## 3. ヒープ上の木: 作って、たどって、捨てる -/

inductive Tree where
  | leaf
  | node (l : Tree) (v : UInt64) (r : Tree)

def Tree.make : Nat → UInt64 → Tree
  | 0, _ => .leaf
  | d + 1, v => .node (make d (2 * v)) v (make d (2 * v + 1))

def Tree.sum : Tree → UInt64
  | .leaf => 0
  | .node l v r => l.sum + v + r.sum

@[export tree_bench]
def treeBench (depth iters : UInt64) : UInt64 := Id.run do
  let mut acc : UInt64 := 0
  for i in [0:iters.toNat] do
    acc := acc + (Tree.make depth.toNat i.toUInt64).sum
  return acc

/-! ## 4. 二分探索 (中点の定理つき) -/

def midpoint (lo hi : UInt64) : UInt64 := lo + (hi - lo) / 2

theorem midpoint_ge (lo hi : UInt64) (h : lo ≤ hi) : lo ≤ midpoint lo hi := by
  grind [midpoint]

theorem midpoint_le (lo hi : UInt64) (h : lo ≤ hi) : midpoint lo hi ≤ hi := by
  grind [midpoint]

/-- `a` の中で `key` 以上の最初の位置。`fuel` は 64 で足りる。 -/
def lowerBound (a : Array UInt64) (key : UInt64) : Nat → UInt64 → UInt64 → UInt64
  | 0, lo, _ => lo
  | fuel + 1, lo, hi =>
    if lo < hi then
      let m := midpoint lo hi
      if a[m.toNat]! < key then lowerBound a key fuel (m + 1) hi
      else lowerBound a key fuel lo m
    else lo

def xorshift (x : UInt64) : UInt64 :=
  let x := x ^^^ (x <<< 13)
  let x := x ^^^ (x >>> 7)
  x ^^^ (x <<< 17)

@[export search_bench]
def searchBench (n queries : UInt64) : UInt64 := Id.run do
  let a := (Array.range n.toNat).map (fun i => (3 * i).toUInt64)
  let mut acc : UInt64 := 0
  let mut x : UInt64 := 88172645463325252
  for _ in [0:queries.toNat] do
    x := xorshift x
    acc := acc + lowerBound a (x % (3 * n)) 64 0 n
  return acc

/-! ## 5. 標準ライブラリのソート (クロージャと多相) -/

@[export sort_bench]
def sortBench (n : UInt64) : UInt64 := Id.run do
  let mut a : Array UInt64 := Array.mkEmpty n.toNat
  let mut x : UInt64 := 88172645463325252
  for _ in [0:n.toNat] do
    x := xorshift x
    a := a.push x
  let s := a.qsort (· < ·)
  let mut acc : UInt64 := 0
  for i in [0:s.size] do
    acc := acc * 31 + s[i]!
  return acc

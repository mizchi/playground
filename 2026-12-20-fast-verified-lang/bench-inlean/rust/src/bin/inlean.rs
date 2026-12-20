//! lean/Bench.lean を inlean で Rust に変換したもの。
//!
//! 後半のブロックは inlean だけで動く変種。`import Inlean` の `Vec` は Rust の `Vec` そのもので、
//! Lean の `Array` と違って要素を箱に入れない。

inlean::lean_file!("../lean/Bench.lean");

inlean::lean! {
    import Inlean
    open Inlean

    instantiate Vec UInt64
    instantiate Vec UInt8

    def xorshiftV (x : UInt64) : UInt64 :=
      let x := x ^^^ (x <<< 13)
      let x := x ^^^ (x >>> 7)
      x ^^^ (x <<< 17)

    def lowerBoundV (a : Vec UInt64) (key : UInt64) : Nat -> UInt64 -> UInt64 -> UInt64
      | 0, lo, _ => lo
      | fuel + 1, lo, hi =>
        if lo < hi then
          let m := lo + (hi - lo) / 2
          if a.getD m.toNat 0 < key then lowerBoundV a key fuel (m + 1) hi
          else lowerBoundV a key fuel lo m
        else lo

    @[export search_vec_bench]
    def searchVecBench (n queries : UInt64) : UInt64 := Id.run do
      let mut a : Vec UInt64 := Vec.empty
      for i in [0:n.toNat] do
        a := a.push (3 * i).toUInt64
      let mut acc : UInt64 := 0
      let mut x : UInt64 := 88172645463325252
      for _ in [0:queries.toNat] do
        x := xorshiftV x
        acc := acc + lowerBoundV a (x % (3 * n)) 64 0 n
      return acc

    def clearMultiplesV (a : Vec UInt8) (j step n : Nat) : Vec UInt8 :=
      if j <= n && 0 < step then clearMultiplesV (a.set j 0) (j + step) step n else a
    termination_by n + 1 - j
    decreasing_by simp_all; omega

    @[export sieve_vec_bench]
    def sieveVecBench (n : UInt64) : UInt64 := Id.run do
      let n := n.toNat
      let mut a : Vec UInt8 := Vec.empty
      for _ in [0:n + 1] do
        a := a.push 1
      a := a.set 0 0
      a := a.set 1 0
      for i in [2:n + 1] do
        if i * i > n then break
        if a.getD i 0 == 1 then
          a := clearMultiplesV a (i * i) i n
      return a.foldl (fun c b => c + b.toUInt64) 0
}

fn main() {
    bench_inlean::run(
        "inlean",
        &[
            ("collatz", &|s| collatz_bench(1_000_000 * s)),
            ("sieve", &|s| sieve_bench(10_000_000 * s)),
            ("sieve-bytes", &|s| sieve_bytes_bench(10_000_000 * s)),
            ("sieve-vec", &|s| sieve_vec_bench(10_000_000 * s)),
            ("tree", &|s| tree_bench(20, 10 * s)),
            ("search", &|s| search_bench(1_000_000, 3_000_000 * s)),
            ("search-vec", &|s| search_vec_bench(1_000_000, 3_000_000 * s)),
            ("sort", &|s| sort_bench(1_000_000 * s)),
        ],
    );
}

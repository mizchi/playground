// 計測側。ここは検証しない (main パッケージは proof_enabled にしていない)。

///|
fn time_it(f : () -> UInt64) -> (UInt64, UInt64) {
  let mut best = 0xFFFFFFFFFFFFFFFFUL
  let mut r = 0UL
  for _ in 0..<10 {
    let t0 = @env.now()
    r = f()
    let dt = @env.now() - t0
    if dt < best {
      best = dt
    }
  }
  (best, r)
}

///|
fn main {
  let args = @env.args()
  let s = if args.length() > 1 {
    @string.parse_int(args[args.length() - 1]) catch {
      _ => 1
    }
  } else {
    1
  }
  let benches : Array[(String, () -> UInt64)] = [
    ("collatz", fn() { @k.collatz_bench(1_000_000 * s).to_uint64() }),
    ("collatz-u64", fn() { @k.collatz_bench_u64(1_000_000UL * s.to_uint64()) }),
    ("sieve", fn() { @k.sieve_bench(10_000_000 * s).to_uint64() }),
    ("tree", fn() { @k.tree_bench(20, 10 * s) }),
    ("search", fn() { @k.search_bench(1_000_000, 3_000_000 * s) }),
    ("sort", fn() { @k.sort_bench(1_000_000 * s) }),
  ]
  for b in benches {
    let (name, f) = b
    let (ms, r) = time_it(f)
    println("moonbit\t\{name}\t\{ms}\t\{r}")
  }
}

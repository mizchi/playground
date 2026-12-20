// ベンチマークの題材。`moon prove` で契約と不変条件を検証する。
// 注意: moon prove は整数を数学の整数として扱い、桁あふれを調べない。

// ---------------------------------------------------------------- collatz

///|
/// x から 1 に着くまでの手数。1000 手で打ち切る。
/// 他の実装は UInt64 だが、moon prove は UInt64 の割り算を証明できなかった
/// (`x / 2UL <= x` が時間切れになる) ので Int64 で書いた。1〜100 万の範囲では
/// 途中の値は 2^63 を超えないので、結果は変わらない。
/// 手数は Int で数える。Int64 で数えるループは、自動で付く停止性の証明が通らなかった。
pub fn collatz_steps(
  x0 : Int64,
) -> Int32 where {
  proof_require: 0L <= x0,
  proof_ensure: result => 0 <= result && result <= 1000,
} {
  // moon prove はループの停止性の尺度を条件 `i < 1000` から自動で作る
  // (`i < 1000 && x > 1L` や break では作れず、尺度を書く構文もない)。
  // そのため、1 に着いたら i を 1000 に飛ばしてループを抜ける。
  for i = 0, x = x0, steps = 0; i < 1000; {
    if x <= 1L {
      continue 1000, x, steps
    }
    let next = if x % 2L == 0L { x / 2L } else { x * 3L + 1L }
    continue i + 1, next, steps + 1
  } nobreak {
    steps
  } where {
    proof_invariant: 0 <= i,
    proof_invariant: 0 <= steps,
    proof_invariant: steps <= i,
    proof_invariant: i <= 1000,
    proof_invariant: 0L <= x,
  }
}

///|
/// 1 から n - 1 までの手数の合計。合計が 1000 * n 以下であることを証明する。
/// Int と Int64 の変換は証明の中で使えないので、Int の i と、同じ値を Int64 で持つ x を
/// 並べて回す (両者が等しいことは書けない)。
/// 合計は Int (32 ビット)。実際の合計は n = 100 万で約 1.3 億なので収まるが、
/// moon prove は桁あふれを調べないので、そのことは証明されていない。
pub fn collatz_bench(
  n : Int32,
) -> Int32 where {
  proof_require: 1 <= n,
  proof_ensure: result => 0 <= result && result <= 1000 * n,
} {
  for i = 1, x = 1L, s = 0; i < n; {
    continue i + 1, x + 1L, s + collatz_steps(x)
  } nobreak {
    s
  } where {
    proof_invariant: 1 <= i,
    proof_invariant: i <= n,
    proof_invariant: 1L <= x,
    proof_invariant: 0 <= s,
    proof_invariant: s <= 1000 * i,
  }
}

///|
/// 比較用: 他の実装と同じ UInt64 で書いた版。契約は付けていない (検証しない)。
pub fn collatz_bench_u64(n : UInt64) -> UInt64 {
  let mut s = 0UL
  for i = 1UL; i < n; i = i + 1UL {
    let mut x = i
    for _ in 0..<1000 {
      if x <= 1UL {
        break
      }
      x = if x % 2UL == 0UL { x / 2UL } else { x * 3UL + 1UL }
      s = s + 1UL
    }
  }
  s
}

// ---------------------------------------------------------------- sieve

///|
/// i * i, i * i + i, ... を消す。ループを関数に分けないと証明が通らなかった。
fn clear_multiples(
  a : FixedArray[Bool],
  i : Int32,
  m : Int32,
) -> Unit where {
  proof_require: a.length() == m,
  proof_require: 2 <= i,
  proof_ensure: a.length() == m,
} {
  for j = i * i; j < m; {
    a[j] = false
    continue j + i
  } where {
    proof_invariant: 0 <= j,
  }
}

///|
/// n 以下の素数の個数 (エラトステネスのふるい)。
/// 添字が範囲内であることと、結果が 0 以上 n + 1 以下であることを証明する。
/// ループの条件は `j <= n` ではなく `j < m` (m = n + 1) と書いた。`<=` で書くと、
/// 配列を書き換えるループの証明が通らなかった。
pub fn sieve_bench(
  n : Int32,
) -> Int32 where {
  proof_require: 1 <= n,
  proof_ensure: result => 0 <= result && result <= n + 1,
} {
  let m = n + 1
  let a : FixedArray[Bool] = FixedArray::make(m, true)
  a[0] = false
  a[1] = false
  // 条件を `i * i < m` と書くと停止性の尺度が作られないので、
  // `i < m` で回して、i * i >= m になったら i を m に飛ばす。
  for i = 2; i < m; {
    if i * i >= m {
      continue m
    }
    if a[i] {
      clear_multiples(a, i, m)
    }
    continue i + 1
  } where {
    proof_invariant: 2 <= i,
    proof_invariant: a.length() == m,
  }
  for k = 0, c = 0; k < m; {
    continue k + 1, if a[k] { c + 1 } else { c }
  } nobreak {
    c
  } where {
    proof_invariant: 0 <= k,
    proof_invariant: k <= m,
    proof_invariant: 0 <= c,
    proof_invariant: c <= k,
    proof_invariant: a.length() == m,
  }
}

// ---------------------------------------------------------------- tree

///|
pub enum Tree {
  Leaf
  Node(Tree, UInt64, Tree)
}

///|
fn make(d : Int32, v : UInt64) -> Tree {
  if d <= 0 {
    Leaf
  } else {
    Node(make(d - 1, v * 2UL), v, make(d - 1, v * 2UL + 1UL))
  }
}

///|
fn sum(t : Tree) -> UInt64 {
  match t {
    Leaf => 0UL
    Node(l, v, r) => sum(l) + v + sum(r)
  }
}

///|
/// 深さ depth の木を iters 回作って合計する。証明は付けていない。
pub fn tree_bench(depth : Int32, iters : Int32) -> UInt64 {
  for i = 0, acc = 0UL; i < iters; {
    continue i + 1, acc + sum(make(depth, i.to_uint64()))
  } nobreak {
    acc
  }
}

// ---------------------------------------------------------------- search

///|
/// ビット演算は moon prove が扱えないので、契約を「仮定」にする (proof_axiomatized)。
pub fn xorshift(
  x0 : UInt64,
) -> UInt64 where {
  proof_ensure: result => 0UL <= result,
  proof_axiomatized: true,
} {
  let x = x0 ^ (x0 << 13)
  let x = x ^ (x >> 7)
  x ^ (x << 17)
}

///|
/// 0, 3, 6, ... の n 要素の配列。整列していることを証明する。
pub fn make_sorted(
  n : Int32,
) -> FixedArray[Int32] where {
  proof_require: 0 <= n,
  proof_ensure: result => result.length() == n && sorted(result),
} {
  let a : FixedArray[Int32] = FixedArray::make(n, 0)
  for i = 0; i < n; {
    a[i] = 3 * i
    continue i + 1
  } where {
    proof_invariant: 0 <= i,
    proof_invariant: i <= n,
    proof_invariant: a.length() == n,
    proof_invariant: ∀ k : Int32, 0 <= k && k < i → a[k] == 3 * k,
  }
  a
}

///|
/// 整列した配列で、key 以上の最初の位置を返す。
pub fn lower_bound(
  a : FixedArray[Int32],
  key : Int32,
) -> Int32 where {
  proof_require: sorted(a),
  proof_ensure: result => lower_bound_ok(a, key, result),
} {
  for lo = 0, hi = a.length(); lo < hi; {
    let mid = lo + (hi - lo) / 2
    if a[mid] < key {
      continue mid + 1, hi
    } else {
      continue lo, mid
    }
  } nobreak {
    lo
  } where {
    proof_invariant: 0 <= lo,
    proof_invariant: lo <= hi,
    proof_invariant: hi <= a.length(),
    proof_invariant: all_less_before(a, key, lo),
    proof_invariant: all_geq_from(a, key, hi),
  }
}

///|
/// n 要素の配列に queries 回の二分探索をして、結果の位置を合計する。
/// Int と UInt64 の変換は moon prove が扱えないので、この関数には契約を付けない。
/// そのため、ここから lower_bound を呼ぶときの事前条件 (sorted) は検査されない。
pub fn search_bench(n : Int32, queries : Int32) -> UInt64 {
  let a = make_sorted(n)
  let m = 3UL * n.to_uint64()
  for q = 0, x = 88172645463325252UL, acc = 0UL; q < queries; {
    let x = xorshift(x)
    let key = (x % m).to_int()
    continue q + 1, x, acc + lower_bound(a, key).to_uint64()
  } nobreak {
    acc
  }
}

// ---------------------------------------------------------------- sort

///|
fn swap(
  a : FixedArray[UInt64],
  i : Int32,
  j : Int32,
) -> Unit where {
  proof_require: in_bounds_u(a, i) && in_bounds_u(a, j),
} {
  let t = a[i]
  a[i] = a[j]
  a[j] = t
}

///|
/// Lean の `Array.qsort` と同じ手順の quicksort。a[lo..=hi] を整列する。
/// 証明しているのは添字が範囲内であることと停止性だけ (理由は README)。
fn qsort(
  a : FixedArray[UInt64],
  lo : Int32,
  hi : Int32,
) -> Unit where {
  proof_require: 0 <= lo,
  proof_require: hi < a.length(),
  proof_decrease: span(lo, hi),
} {
  if lo < hi {
    let mid = (lo + hi) / 2
    if a[mid] < a[lo] {
      swap(a, lo, mid)
    }
    if a[hi] < a[lo] {
      swap(a, lo, hi)
    }
    if a[mid] < a[hi] {
      swap(a, mid, hi)
    }
    let pivot = a[hi]
    let i = for k = lo, i = lo; k < hi; {
      if a[k] < pivot {
        swap(a, i, k)
        continue k + 1, i + 1
      } else {
        continue k + 1, i
      }
    } nobreak {
      i
    } where {
      proof_invariant: lo <= i,
      proof_invariant: i <= k,
      proof_invariant: k <= hi,
    }
    swap(a, i, hi)
    // Lean と同じく、軸を含む左側 [lo, i] と右側 [i + 1, hi] を順に整列する。
    if i < hi {
      qsort(a, lo, i)
      qsort(a, i + 1, hi)
    }
  }
}

///|
/// n 個の乱数を quicksort で整列し、ハッシュを返す。
pub fn sort_bench(n : Int32) -> UInt64 where { proof_require: 0 <= n, } {
  let a : FixedArray[UInt64] = FixedArray::make(n, 0UL)
  let mut x = 88172645463325252UL
  for i = 0; i < n; {
    x = xorshift(x)
    a[i] = x
    continue i + 1
  } where {
    proof_invariant: 0 <= i,
    proof_invariant: a.length() == n,
  }
  if n > 0 {
    qsort(a, 0, n - 1)
  }
  let mut h = 0UL
  for i = 0; i < n; {
    h = h * 31UL + a[i]
    continue i + 1
  } where {
    proof_invariant: 0 <= i,
    proof_invariant: a.length() == n,
  }
  h
}

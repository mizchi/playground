//! lean/Bench.lean と同じアルゴリズムを、手で普通の Rust に書いたもの (基準)。

fn collatz_steps(mut x: u64) -> u64 {
    let mut s = 0;
    for _ in 0..1000 {
        if x <= 1 {
            break;
        }
        x = if x % 2 == 0 { x / 2 } else { x.wrapping_mul(3).wrapping_add(1) };
        s += 1;
    }
    s
}

fn collatz_bench(n: u64) -> u64 {
    (1..n).map(collatz_steps).fold(0, u64::wrapping_add)
}

fn sieve_bench(n: u64) -> u64 {
    let n = n as usize;
    let mut a = vec![true; n + 1];
    a[0] = false;
    a[1] = false;
    let mut i = 2;
    while i * i <= n {
        if a[i] {
            let mut j = i * i;
            while j <= n {
                a[j] = false;
                j += i;
            }
        }
        i += 1;
    }
    a.iter().filter(|&&b| b).count() as u64
}

enum Tree {
    Leaf,
    Node(Box<Tree>, u64, Box<Tree>),
}

fn make(d: u32, v: u64) -> Tree {
    if d == 0 {
        Tree::Leaf
    } else {
        Tree::Node(
            Box::new(make(d - 1, v.wrapping_mul(2))),
            v,
            Box::new(make(d - 1, v.wrapping_mul(2).wrapping_add(1))),
        )
    }
}

fn sum(t: &Tree) -> u64 {
    match t {
        Tree::Leaf => 0,
        Tree::Node(l, v, r) => sum(l).wrapping_add(*v).wrapping_add(sum(r)),
    }
}

fn tree_bench(depth: u64, iters: u64) -> u64 {
    (0..iters).fold(0, |acc, i| acc.wrapping_add(sum(&make(depth as u32, i))))
}

fn xorshift(mut x: u64) -> u64 {
    x ^= x << 13;
    x ^= x >> 7;
    x ^ (x << 17)
}

fn lower_bound(a: &[u64], key: u64, mut lo: u64, mut hi: u64) -> u64 {
    while lo < hi {
        let m = lo + (hi - lo) / 2;
        if a[m as usize] < key {
            lo = m + 1;
        } else {
            hi = m;
        }
    }
    lo
}

fn search_bench(n: u64, queries: u64) -> u64 {
    let a: Vec<u64> = (0..n).map(|i| 3 * i).collect();
    let mut acc = 0u64;
    let mut x = 88172645463325252u64;
    for _ in 0..queries {
        x = xorshift(x);
        acc = acc.wrapping_add(lower_bound(&a, x % (3 * n), 0, n));
    }
    acc
}

fn sort_bench(n: u64) -> u64 {
    let mut x = 88172645463325252u64;
    let mut a: Vec<u64> = (0..n)
        .map(|_| {
            x = xorshift(x);
            x
        })
        .collect();
    a.sort_unstable();
    a.iter().fold(0, |acc, &v| acc.wrapping_mul(31).wrapping_add(v))
}

/// Lean の `Array.qsort` を同じ手順で書き写したもの (中央値の選び方と分割が同じ)。
fn qsort(a: &mut [u64], lo: usize, hi: usize) {
    if lo >= hi {
        return;
    }
    let mid = (lo + hi) / 2;
    if a[mid] < a[lo] {
        a.swap(lo, mid);
    }
    if a[hi] < a[lo] {
        a.swap(lo, hi);
    }
    if a[mid] < a[hi] {
        a.swap(mid, hi);
    }
    let pivot = a[hi];
    let mut i = lo;
    for k in lo..hi {
        if a[k] < pivot {
            a.swap(i, k);
            i += 1;
        }
    }
    a.swap(i, hi);
    if i >= hi {
        return;
    }
    // Lean と同じく、軸を含む左側 [lo, i] と右側 [i + 1, hi] を順に整列する。
    qsort(a, lo, i);
    qsort(a, i + 1, hi);
}

fn sort_qsort_bench(n: u64) -> u64 {
    let mut x = 88172645463325252u64;
    let mut a: Vec<u64> = (0..n)
        .map(|_| {
            x = xorshift(x);
            x
        })
        .collect();
    if !a.is_empty() {
        let hi = a.len() - 1;
        qsort(&mut a, 0, hi);
    }
    a.iter().fold(0, |acc, &v| acc.wrapping_mul(31).wrapping_add(v))
}

fn main() {
    bench_inlean::run(
        "rust-hand",
        &[
            ("collatz", &|s| collatz_bench(1_000_000 * s)),
            ("sieve", &|s| sieve_bench(10_000_000 * s)),
            ("tree", &|s| tree_bench(20, 10 * s)),
            ("search", &|s| search_bench(1_000_000, 3_000_000 * s)),
            ("sort", &|s| sort_qsort_bench(1_000_000 * s)),
            ("sort-std", &|s| sort_bench(1_000_000 * s)),
        ],
    );
}

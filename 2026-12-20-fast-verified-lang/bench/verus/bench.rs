//! ../lean/Bench.lean と同じ題材を Verus で書いたもの。
//!
//! Verus は、すべての算術がオーバーフローしないことと、すべての添字が範囲内であることを
//! 証明させる。wrap させたいところ (検算用の和、Collatz の 3x + 1、乱数) は
//! `wrapping_*` と明示する。各関数の `requires` / `ensures` / `invariant` / `decreases` が仕様で、
//! コンパイル時に消える。`main` と計測は verus! の外にあり、検証しない。

use vstd::prelude::*;

verus! {

global size_of usize == 8;

// ---------------------------------------------------------------------------
// 1. スカラーだけ: Collatz の手数の合計

fn collatz_steps(x0: u64) -> (r: u64)
    ensures
        r <= 1000,
{
    let mut x = x0;
    let mut s: u64 = 0;
    while s < 1000
        invariant
            s <= 1000,
        decreases 1000 - s,
    {
        if x <= 1 {
            break;
        }
        x = if x % 2 == 0 { x / 2 } else { x.wrapping_mul(3).wrapping_add(1) };
        s = s + 1;
    }
    s
}

/// 1 回の手数が 1000 以下なので、n が 10^12 以下なら和は桁あふれしない。それを証明する。
pub fn collatz_bench(n: u64) -> (r: u64)
    requires
        n <= 1_000_000_000_000,
    ensures
        r <= 1000 * n,
{
    let mut acc: u64 = 0;
    let mut i: u64 = 1;
    while i < n
        invariant
            1 <= i <= n + 1,
            n <= 1_000_000_000_000,
            acc <= 1000 * (i - 1),
        decreases n - i,
    {
        acc = acc + collatz_steps(i);
        i = i + 1;
    }
    acc
}

// ---------------------------------------------------------------------------
// 2. 配列の破壊的更新: エラトステネスのふるい (安全性と停止性のみ)

fn clear_multiples(a: &mut Vec<bool>, start: usize, step: usize, n: usize)
    requires
        old(a).len() == n + 1,
        2 <= step < 0x1_0000_0000,
        start <= n < 0x1_0000_0000,
    ensures
        final(a).len() == n + 1,
{
    let mut j = start;
    while j <= n
        invariant
            a.len() == n + 1,
            2 <= step < 0x1_0000_0000,
            j <= n + step,
            n < 0x1_0000_0000,
        decreases n + step - j,
    {
        a.set(j, false);
        j = j + step;
    }
}

pub fn sieve_bench(n: u64) -> (r: u64)
    requires
        2 <= n < 0x1_0000_0000,
    ensures
        r <= n + 1,
{
    let n = n as usize;
    let mut a: Vec<bool> = Vec::with_capacity(n + 1);
    let mut k: usize = 0;
    while k <= n
        invariant
            a.len() == k,
            k <= n + 1,
            n < 0x1_0000_0000,
        decreases n + 1 - k,
    {
        a.push(true);
        k = k + 1;
    }
    a.set(0, false);
    a.set(1, false);
    let mut i: usize = 2;
    while i <= n
        invariant
            a.len() == n + 1,
            2 <= i <= n + 1,
            n < 0x1_0000_0000,
        decreases n + 1 - i,
    {
        assert(i * i < 0x1_0000_0000_0000_0000) by (nonlinear_arith)
            requires
                i < 0x1_0000_0000,
        ;
        if i * i > n {
            break;
        }
        if a[i] {
            clear_multiples(&mut a, i * i, i, n);
        }
        i = i + 1;
    }
    let mut c: u64 = 0;
    let mut k: usize = 0;
    while k < a.len()
        invariant
            a.len() == n + 1,
            c <= k <= n + 1,
        decreases a.len() - k,
    {
        if a[k] {
            c = c + 1;
        }
        k = k + 1;
    }
    c
}

// ---------------------------------------------------------------------------
// 3. ヒープ上の木 (停止性のみ)

pub enum Tree {
    Leaf,
    Node(Box<Tree>, u64, Box<Tree>),
}

fn make(d: u32, v: u64) -> (t: Tree)
    decreases d,
{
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

fn sum(t: &Tree) -> (r: u64)
    decreases *t,
{
    match t {
        Tree::Leaf => 0,
        Tree::Node(l, v, r) => sum(l).wrapping_add(*v).wrapping_add(sum(r)),
    }
}

pub fn tree_bench(depth: u32, iters: u64) -> (r: u64) {
    let mut acc: u64 = 0;
    let mut i: u64 = 0;
    while i < iters
        decreases iters - i,
    {
        let t = make(depth, i);
        acc = acc.wrapping_add(sum(&t));
        i = i + 1;
    }
    acc
}

// ---------------------------------------------------------------------------
// 4. 二分探索 (結果が lower bound であることまで証明する)

pub open spec fn sorted(s: Seq<u64>) -> bool {
    forall|i: int, j: int| 0 <= i <= j < s.len() ==> #[trigger] s[i] <= #[trigger] s[j]
}

fn lower_bound(a: &Vec<u64>, key: u64) -> (r: usize)
    requires
        sorted(a@),
    ensures
        r <= a.len(),
        forall|i: int| 0 <= i < r ==> #[trigger] a@[i] < key,
        forall|i: int| r <= i < a.len() ==> #[trigger] a@[i] >= key,
{
    let mut lo: usize = 0;
    let mut hi: usize = a.len();
    while lo < hi
        invariant
            lo <= hi <= a.len(),
            sorted(a@),
            forall|i: int| 0 <= i < lo ==> #[trigger] a@[i] < key,
            forall|i: int| hi <= i < a.len() ==> #[trigger] a@[i] >= key,
        decreases hi - lo,
    {
        let m = lo + (hi - lo) / 2;
        if a[m] < key {
            assert forall|i: int| 0 <= i <= m implies #[trigger] a@[i] < key by {
                assert(a@[i] <= a@[m as int]);
            }
            lo = m + 1;
        } else {
            assert forall|i: int| m <= i < a.len() implies #[trigger] a@[i] >= key by {
                assert(a@[m as int] <= a@[i]);
            }
            hi = m;
        }
    }
    lo
}

fn xorshift(x: u64) -> u64 {
    let x = x ^ (x << 13u64);
    let x = x ^ (x >> 7u64);
    x ^ (x << 17u64)
}

pub fn search_bench(n: u64, queries: u64) -> (r: u64)
    requires
        1 <= n < 0x1_0000_0000,
{
    let mut a: Vec<u64> = Vec::with_capacity(n as usize);
    let mut i: u64 = 0;
    while i < n
        invariant
            a.len() == i,
            i <= n < 0x1_0000_0000,
            forall|k: int| 0 <= k < a.len() ==> #[trigger] a@[k] == 3 * k,
        decreases n - i,
    {
        a.push(3 * i);
        i = i + 1;
    }
    assert(sorted(a@));
    let mut acc: u64 = 0;
    let mut x: u64 = 88172645463325252;
    let mut q: u64 = 0;
    while q < queries
        invariant
            sorted(a@),
            1 <= n < 0x1_0000_0000,
        decreases queries - q,
    {
        x = xorshift(x);
        acc = acc.wrapping_add(lower_bound(&a, x % (3 * n)) as u64);
        q = q + 1;
    }
    acc
}

// ---------------------------------------------------------------------------
// 5. Lean の Array.qsort と同じ手順の quicksort。
//    結果が整列していて、元の列の並べ替え (多重集合が同じ) であることまで証明する。

/// s[lo..=hi] が整列している。
pub open spec fn sorted_between(s: Seq<u64>, lo: int, hi: int) -> bool {
    forall|i: int, j: int| lo <= i <= j <= hi ==> #[trigger] s[i] <= #[trigger] s[j]
}

/// 値 v が s[lo..=hi] のどこかにある。
pub open spec fn occurs_in(s: Seq<u64>, v: u64, lo: int, hi: int) -> bool {
    exists|j: int| lo <= j <= hi && #[trigger] s[j] == v
}

/// s2 は s1 の [lo, hi] の中だけを並べ替えたもの。
/// 多重集合が同じで、範囲の外は変わらず、範囲の中の値はどれも元の範囲の中にあった。
pub open spec fn rearranged(s1: Seq<u64>, s2: Seq<u64>, lo: int, hi: int) -> bool {
    &&& s2.len() == s1.len()
    &&& s2.to_multiset() == s1.to_multiset()
    &&& forall|t: int| 0 <= t < s1.len() && !(lo <= t <= hi) ==> #[trigger] s2[t] == s1[t]
    &&& forall|t: int| lo <= t <= hi ==> occurs_in(s1, #[trigger] s2[t], lo, hi)
}

proof fn lemma_rearranged_refl(s: Seq<u64>, lo: int, hi: int)
    ensures
        rearranged(s, s, lo, hi),
{
    assert forall|t: int| lo <= t <= hi implies occurs_in(s, #[trigger] s[t], lo, hi) by {
        assert(s[t] == s[t]);
    }
}

proof fn lemma_rearranged_trans(s1: Seq<u64>, s2: Seq<u64>, s3: Seq<u64>, lo: int, hi: int)
    requires
        rearranged(s1, s2, lo, hi),
        rearranged(s2, s3, lo, hi),
    ensures
        rearranged(s1, s3, lo, hi),
{
    assert forall|t: int| lo <= t <= hi implies occurs_in(s1, #[trigger] s3[t], lo, hi) by {
        let j = choose|j: int| lo <= j <= hi && #[trigger] s2[j] == s3[t];
        assert(occurs_in(s1, s2[j], lo, hi));
    }
}

/// 狭い範囲での並べ替えは、それを含む広い範囲での並べ替えでもある。
proof fn lemma_rearranged_widen(s1: Seq<u64>, s2: Seq<u64>, lo: int, hi: int, lo2: int, hi2: int)
    requires
        rearranged(s1, s2, lo, hi),
        0 <= lo2 <= lo,
        hi <= hi2 < s1.len(),
    ensures
        rearranged(s1, s2, lo2, hi2),
{
    assert forall|t: int| lo2 <= t <= hi2 implies occurs_in(s1, #[trigger] s2[t], lo2, hi2) by {
        if lo <= t <= hi {
            let j = choose|j: int| lo <= j <= hi && #[trigger] s1[j] == s2[t];
            assert(s1[j] == s2[t]);
        } else {
            assert(s1[t] == s2[t]);
        }
    }
}

proof fn lemma_swap_rearranged(s: Seq<u64>, i: int, j: int, lo: int, hi: int)
    requires
        0 <= lo <= i <= hi,
        lo <= j <= hi,
        hi < s.len(),
    ensures
        rearranged(s, s.update(i, s[j]).update(j, s[i]), lo, hi),
{
    broadcast use vstd::seq_lib::to_multiset_update, vstd::multiset::group_multiset_properties;

    let s1 = s.update(i, s[j]);
    let s2 = s1.update(j, s[i]);
    s.to_multiset_ensures();
    assert(s.contains(s[i]));
    assert(s1.to_multiset() == s.to_multiset().insert(s[j]).remove(s[i]));
    assert(s2.to_multiset() == s1.to_multiset().insert(s[i]).remove(s1[j]));
    assert(s2.to_multiset() =~= s.to_multiset());
    assert forall|t: int| lo <= t <= hi implies occurs_in(s, #[trigger] s2[t], lo, hi) by {
        if t == j {
            assert(s[i] == s2[t]);
        } else if t == i {
            assert(s[j] == s2[t]);
        } else {
            assert(s[t] == s2[t]);
        }
    }
}

/// a[i] と a[j] を入れ替える。`s0` / `lo` / `hi` は証明のためだけの引数で、実行時には消える。
fn swap(
    a: &mut Vec<u64>,
    i: usize,
    j: usize,
    Ghost(s0): Ghost<Seq<u64>>,
    Ghost(lo): Ghost<int>,
    Ghost(hi): Ghost<int>,
)
    requires
        0 <= lo <= i <= hi,
        lo <= j <= hi,
        hi < old(a).len(),
        rearranged(s0, old(a)@, lo, hi),
    ensures
        final(a)@ == old(a)@.update(i as int, old(a)@[j as int]).update(j as int, old(a)@[i as int]),
        rearranged(s0, final(a)@, lo, hi),
{
    let ghost before = a@;
    let t = a[i];
    let u = a[j];
    a.set(i, u);
    a.set(j, t);
    proof {
        lemma_swap_rearranged(before, i as int, j as int, lo, hi);
        lemma_rearranged_trans(s0, before, a@, lo, hi);
    }
}

/// 3 つの中央値を軸として a[hi] に置き、分割して、軸の最終位置 m を返す。
/// m < hi になる (a[mid] は軸以上なので、軸より小さい側が [lo, hi) 全体になることはない)。
fn partition(a: &mut Vec<u64>, lo: usize, hi: usize) -> (m: usize)
    requires
        lo < hi < old(a).len(),
    ensures
        rearranged(old(a)@, final(a)@, lo as int, hi as int),
        lo <= m < hi,
        forall|t: int| lo <= t < m ==> #[trigger] final(a)@[t] < final(a)@[m as int],
        forall|t: int| m < t <= hi ==> #[trigger] final(a)@[t] >= final(a)@[m as int],
{
    let ghost s0 = a@;
    let ghost l = lo as int;
    let ghost h = hi as int;
    proof {
        lemma_rearranged_refl(s0, l, h);
    }
    let mid = lo + (hi - lo) / 2;
    if a[mid] < a[lo] {
        swap(a, lo, mid, Ghost(s0), Ghost(l), Ghost(h));
    }
    if a[hi] < a[lo] {
        swap(a, lo, hi, Ghost(s0), Ghost(l), Ghost(h));
    }
    if a[mid] < a[hi] {
        swap(a, mid, hi, Ghost(s0), Ghost(l), Ghost(h));
    }
    let ghost s1 = a@;
    let pivot = a[hi];
    let mut i = lo;
    let mut k = lo;
    while k < hi
        invariant
            lo <= i <= k <= hi,
            lo <= mid < hi,
            hi < a.len(),
            l == lo,
            h == hi,
            rearranged(s0, a@, l, h),
            a@[hi as int] == pivot,
            s1[mid as int] >= pivot,
            forall|t: int| k <= t < hi ==> #[trigger] a@[t] == s1[t],
            k > mid ==> i < k,
            forall|t: int| lo <= t < i ==> #[trigger] a@[t] < pivot,
            forall|t: int| i <= t < k ==> #[trigger] a@[t] >= pivot,
        decreases hi - k,
    {
        if a[k] < pivot {
            swap(a, i, k, Ghost(s0), Ghost(l), Ghost(h));
            i = i + 1;
        }
        k = k + 1;
    }
    swap(a, i, hi, Ghost(s0), Ghost(l), Ghost(h));
    i
}

fn qsort(a: &mut Vec<u64>, lo: usize, hi: usize)
    requires
        lo <= hi < old(a).len(),
    ensures
        rearranged(old(a)@, final(a)@, lo as int, hi as int),
        sorted_between(final(a)@, lo as int, hi as int),
    decreases hi - lo,
{
    let ghost s0 = a@;
    if lo >= hi {
        proof {
            lemma_rearranged_refl(s0, lo as int, hi as int);
        }
        return;
    }
    let m = partition(a, lo, hi);
    let ghost s1 = a@;
    if m >= hi {
        // partition は m < hi を保証するので、ここには来ない。Lean の qsort と同じ形にするために残す。
        return;
    }
    qsort(a, lo, m);
    let ghost s2 = a@;
    qsort(a, m + 1, hi);
    let ghost s3 = a@;
    proof {
        let p = s1[m as int];
        // 左半分 [lo, m] の値はどれも軸以下。
        assert forall|t: int| lo <= t <= m implies #[trigger] s2[t] <= p by {
            let j = choose|j: int| lo <= j <= m && #[trigger] s1[j] == s2[t];
            assert(s1[j] == s2[t]);
        }
        // 右半分 [m + 1, hi] の値はどれも軸以上。
        assert forall|t: int| m + 1 <= t <= hi implies #[trigger] s3[t] >= p by {
            let j = choose|j: int| m + 1 <= j <= hi && #[trigger] s2[j] == s3[t];
            assert(s2[j] == s3[t]);
            assert(s2[j] == s1[j]);
        }
        assert forall|i: int, j: int| lo <= i <= j <= hi implies #[trigger] s3[i] <= #[trigger] s3[j] by {
            if j <= m {
                assert(s3[i] == s2[i] && s3[j] == s2[j]);
            } else if i > m {
            } else {
                assert(s3[i] == s2[i]);
                assert(s2[i] <= p);
            }
        }
        lemma_rearranged_widen(s1, s2, lo as int, m as int, lo as int, hi as int);
        lemma_rearranged_widen(s2, s3, m + 1, hi as int, lo as int, hi as int);
        lemma_rearranged_trans(s0, s1, s2, lo as int, hi as int);
        lemma_rearranged_trans(s0, s2, s3, lo as int, hi as int);
    }
}

/// 整列し、元の列の並べ替えであることを保証する。
fn quicksort(a: &mut Vec<u64>)
    ensures
        sorted(final(a)@),
        final(a)@.to_multiset() == old(a)@.to_multiset(),
{
    if a.len() == 0 {
        return;
    }
    let hi = a.len() - 1;
    qsort(a, 0, hi);
}

pub fn sort_bench(n: u64) -> (r: u64)
    requires
        1 <= n < 0x1_0000_0000,
{
    let mut a: Vec<u64> = Vec::with_capacity(n as usize);
    let mut x: u64 = 88172645463325252;
    let mut i: u64 = 0;
    while i < n
        invariant
            a.len() == i,
            i <= n,
        decreases n - i,
    {
        x = xorshift(x);
        a.push(x);
        i = i + 1;
    }
    quicksort(&mut a);
    let mut acc: u64 = 0;
    let mut k: usize = 0;
    while k < a.len()
        decreases a.len() - k,
    {
        acc = acc.wrapping_mul(31).wrapping_add(a[k]);
        k = k + 1;
    }
    acc
}

} // verus!

// ---------------------------------------------------------------------------
// 計測 (検証しない普通の Rust)。rust/src/lib.rs と同じ形式で出力する。

fn time_it(reps: usize, mut f: impl FnMut() -> u64) -> (u128, u64) {
    let mut best = u128::MAX;
    let mut r = 0;
    for _ in 0..reps {
        let t0 = std::time::Instant::now();
        r = std::hint::black_box(f());
        best = best.min(t0.elapsed().as_nanos());
    }
    (best / 1_000_000, r)
}

fn main() {
    let s: u64 = std::env::args().nth(1).map_or(1, |s| s.parse().unwrap());
    let s = std::hint::black_box(s);
    let benches: [(&str, &dyn Fn() -> u64); 5] = [
        ("collatz", &|| collatz_bench(1_000_000 * s)),
        ("sieve", &|| sieve_bench(10_000_000 * s)),
        ("tree", &|| tree_bench(20, 10 * s)),
        ("search", &|| search_bench(1_000_000, 3_000_000 * s)),
        ("sort", &|| sort_bench(1_000_000 * s)),
    ];
    for (name, f) in benches {
        let (ms, r) = time_it(10, f);
        println!("verus\t{name}\t{ms}\t{r}");
    }
}

//! 計測の共通部分。

use std::time::Instant;

/// `f` を `reps` 回呼び、最速の時間 (ミリ秒) と結果を返す。
pub fn time_it(reps: usize, mut f: impl FnMut() -> u64) -> (u128, u64) {
    let mut best = u128::MAX;
    let mut r = 0;
    for _ in 0..reps {
        let t0 = Instant::now();
        r = std::hint::black_box(f());
        best = best.min(t0.elapsed().as_nanos());
    }
    (best / 1_000_000, r)
}

pub fn scale() -> u64 {
    std::env::args().nth(1).map_or(1, |s| s.parse().unwrap())
}

pub fn run(label: &str, benches: &[(&str, &dyn Fn(u64) -> u64)]) {
    let s = scale();
    for (name, f) in benches {
        let (ms, r) = time_it(10, || f(std::hint::black_box(s)));
        println!("{label}\t{name}\t{ms}\t{r}");
    }
}

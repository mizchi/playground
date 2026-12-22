//! `dgemm::par`. Its own test binary, so no other test holds the pool.

use std::panic::catch_unwind;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

/// A job finding the pool busy runs on one thread: the tests take turns.
static POOL: Mutex<()> = Mutex::new(());

#[test]
fn run_covers_every_participant() {
    let _pool = POOL.lock().unwrap_or_else(|e| e.into_inner());
    let hits = AtomicUsize::new(0);
    let np = dgemm::par::run(4, |tid, np| {
        assert!(tid < np);
        hits.fetch_add(1, Relaxed);
    });
    assert_eq!(hits.into_inner(), np);
    assert_eq!(np, 4.min(dgemm::par::pool_size()).max(1));
}

/// A participant panicking before a barrier: the others are released, the
/// original panic reaches the caller, and the pool runs parallel jobs again.
#[test]
fn panic_before_barrier_does_not_hang_or_disable_the_pool() {
    let _pool = POOL.lock().unwrap_or_else(|e| e.into_inner());
    if dgemm::par::pool_size() < 2 {
        return;
    }
    for _ in 0..3 {
        let r = catch_unwind(|| {
            dgemm::par::team(4, |tid, np, bar| {
                if tid == np - 1 {
                    panic!("boom");
                }
                bar.wait();
                bar.wait();
            })
        });
        let e = r.expect_err("the panic must reach the caller");
        assert_eq!(e.downcast_ref::<&str>(), Some(&"boom"));
        let np = dgemm::par::team(4, |_, _, bar| bar.wait());
        assert!(np > 1, "pool fell back to one thread after a panic");
    }
}

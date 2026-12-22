//! A small persistent thread pool for GEMM.
//!
//! Why not rayon: a GEMM call on a 256..1024 matrix takes 0.1..10 ms, and the
//! rayon version did 2 fork-joins per (jc, pc) iteration, each of which may
//! have to wake sleeping workers. Here
//! - workers spin for `DGEMM_SPIN_US` (default 2000 us) after a job before parking,
//!   so back-to-back calls find them awake (OpenBLAS does the same);
//! - one call = one dispatch; phases inside the call are separated by a spin
//!   barrier, and work items are claimed from atomic counters (dynamic schedule);
//! - the calling thread is participant 0, so `threads = 4` uses 3 workers.

use std::any::Any;
use std::cell::UnsafeCell;
use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::*};
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock, TryLockError};
use std::time::{Duration, Instant};

/// Job signature: `(participant id, number of participants)`.
type Job = dyn Fn(usize, usize) + Sync;

pub(crate) struct Pool {
    /// Participants including the caller.
    size: usize,
    spin: Duration,
    epoch: AtomicUsize,
    job: UnsafeCell<*const Job>,
    participants: AtomicUsize,
    pending: AtomicUsize,
    panicked: AtomicBool,
    panic_payload: Mutex<Option<Box<dyn Any + Send>>>,
    sleepers: AtomicUsize,
    sleep_lock: Mutex<()>,
    wake: Condvar,
    dispatch: Mutex<()>,
}

// `job` is only written by the dispatcher while it holds `dispatch` and all
// workers are idle; workers read it after observing the new epoch (Acquire).
unsafe impl Sync for Pool {}
unsafe impl Send for Pool {}

static POOL: OnceLock<&'static Pool> = OnceLock::new();

pub(crate) fn global() -> &'static Pool {
    POOL.get_or_init(|| {
        let size = std::env::var("DGEMM_THREADS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or_else(|| std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1))
            .max(1);
        let spin_us = std::env::var("DGEMM_SPIN_US").ok().and_then(|v| v.parse().ok()).unwrap_or(2000);
        let pool: &'static Pool = Box::leak(Box::new(Pool {
            size,
            spin: Duration::from_micros(spin_us),
            epoch: AtomicUsize::new(0),
            job: UnsafeCell::new(std::ptr::null::<fn(usize, usize)>() as *const Job),
            participants: AtomicUsize::new(0),
            pending: AtomicUsize::new(0),
            panicked: AtomicBool::new(false),
            panic_payload: Mutex::new(None),
            sleepers: AtomicUsize::new(0),
            sleep_lock: Mutex::new(()),
            wake: Condvar::new(),
            dispatch: Mutex::new(()),
        }));
        for tid in 1..size {
            std::thread::Builder::new()
                .name(format!("dgemm-{tid}"))
                .spawn(move || pool.worker(tid))
                .expect("spawn dgemm worker");
        }
        pool
    })
}

impl Pool {
    fn worker(&self, tid: usize) {
        let mut seen = 0;
        loop {
            seen = self.wait_for_epoch(seen);
            let np = self.participants.load(Acquire);
            if tid < np {
                let job = unsafe { &**self.job.get() };
                if let Err(e) = catch_unwind(AssertUnwindSafe(|| job(tid, np))) {
                    self.panicked.store(true, Relaxed);
                    // Keep the first real panic, not a peer's `BarrierPoisoned`.
                    let mut slot = self.panic_payload.lock().unwrap_or_else(|p| p.into_inner());
                    if slot.as_ref().is_none_or(|old| old.is::<BarrierPoisoned>()) {
                        *slot = Some(e);
                    }
                }
            }
            self.pending.fetch_sub(1, Release);
        }
    }

    /// Spin until the epoch moves past `seen`, then park on the condvar.
    fn wait_for_epoch(&self, seen: usize) -> usize {
        let start = Instant::now();
        let mut spins = 0u32;
        loop {
            let e = self.epoch.load(Acquire);
            if e != seen {
                return e;
            }
            std::hint::spin_loop();
            spins = spins.wrapping_add(1);
            if spins % 256 == 0 && start.elapsed() >= self.spin {
                break;
            }
        }
        // Dekker-style handshake with `run`: we publish `sleepers` then re-check
        // the epoch; the dispatcher bumps the epoch then checks `sleepers` (all SeqCst).
        let mut g = self.sleep_lock.lock().unwrap();
        self.sleepers.fetch_add(1, SeqCst);
        loop {
            let e = self.epoch.load(SeqCst);
            if e != seen {
                self.sleepers.fetch_sub(1, SeqCst);
                return e;
            }
            g = self.wake.wait(g).unwrap();
        }
    }

    pub(crate) fn size(&self) -> usize {
        self.size
    }

    /// Reserves the pool for one job with `min(threads, size)` participants.
    /// Returns `None` if that is 1 or the pool is busy (a concurrent or nested
    /// call): the caller then runs sequentially. The participant count is known
    /// before the job is built, so barriers and work splits can rely on it.
    pub(crate) fn lease(&self, threads: usize) -> Option<Lease<'_>> {
        let np = threads.clamp(1, self.size);
        if np <= 1 {
            return None;
        }
        let guard = match self.dispatch.try_lock() {
            Ok(g) => g,
            // A job that panicked unwound through its lease. `run` waited for
            // every worker and cleared the panic state first, so the pool is idle.
            Err(TryLockError::Poisoned(p)) => p.into_inner(),
            Err(TryLockError::WouldBlock) => return None,
        };
        Some(Lease { pool: self, np, _guard: guard })
    }
}

pub(crate) struct Lease<'p> {
    pool: &'p Pool,
    np: usize,
    _guard: MutexGuard<'p, ()>,
}

impl Lease<'_> {
    pub(crate) fn participants(&self) -> usize {
        self.np
    }

    /// Runs `f(tid, np)` on all participants (the caller is tid 0) and returns
    /// when every one of them is done.
    pub(crate) fn run<F: Fn(usize, usize) + Sync>(self, f: F) {
        let (pool, np) = (self.pool, self.np);
        let job: &(dyn Fn(usize, usize) + Sync + '_) = &f;
        // Lifetime erased: we do not return before every worker is done with it.
        let job: *const Job = unsafe { std::mem::transmute::<&(dyn Fn(usize, usize) + Sync + '_), &'static Job>(job) };
        unsafe { *pool.job.get() = job };
        pool.participants.store(np, Relaxed);
        pool.pending.store(pool.size - 1, Relaxed);
        pool.epoch.fetch_add(1, SeqCst);
        if pool.sleepers.load(SeqCst) > 0 {
            let _g = pool.sleep_lock.lock().unwrap();
            pool.wake.notify_all();
        }
        let mine = catch_unwind(AssertUnwindSafe(|| f(0, np)));
        // Must wait even if we panicked: workers borrow `f` from this frame.
        while pool.pending.load(Acquire) != 0 {
            std::hint::spin_loop();
        }
        // Clear the workers' panic state in every case, so the next job starts clean.
        let theirs = if pool.panicked.swap(false, Relaxed) {
            Some(pool.panic_payload.lock().unwrap_or_else(|p| p.into_inner()).take().unwrap_or_else(|| Box::new("dgemm worker panicked")))
        } else {
            None
        };
        // Re-raise the first real panic: a participant released from a poisoned
        // barrier only reports that a peer panicked.
        match (mine, theirs) {
            (Err(m), Some(t)) if m.is::<BarrierPoisoned>() => resume_unwind(t),
            (Err(m), _) => resume_unwind(m),
            (Ok(()), Some(t)) => resume_unwind(t),
            (Ok(()), None) => {}
        }
    }
}

/// Panic payload of a participant released from a poisoned [`Barrier`].
pub(crate) struct BarrierPoisoned;

/// Sense-free spin barrier for the participants of one job.
pub(crate) struct Barrier {
    n: usize,
    count: AtomicUsize,
    generation: AtomicUsize,
    poisoned: AtomicBool,
}

impl Barrier {
    pub(crate) fn new(n: usize) -> Self {
        Self { n, count: AtomicUsize::new(0), generation: AtomicUsize::new(0), poisoned: AtomicBool::new(false) }
    }

    /// A participant is unwinding and will not arrive: release the waiters (they
    /// unwind with `BarrierPoisoned`), so the job ends and its panic is re-raised.
    pub(crate) fn poison(&self) {
        self.poisoned.store(true, Release);
    }

    pub(crate) fn wait(&self) {
        if self.n <= 1 {
            return;
        }
        let g = self.generation.load(Acquire);
        if self.count.fetch_add(1, AcqRel) + 1 == self.n {
            self.count.store(0, Relaxed);
            self.generation.fetch_add(1, Release);
        } else {
            let mut spins = 0u32;
            while self.generation.load(Acquire) == g {
                if self.poisoned.load(Acquire) {
                    resume_unwind(Box::new(BarrierPoisoned));
                }
                std::hint::spin_loop();
                spins = spins.wrapping_add(1);
                // On an oversubscribed VM a participant may be descheduled.
                if spins % 4096 == 0 {
                    std::thread::yield_now();
                }
            }
        }
    }
}

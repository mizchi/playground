//! FP64 GEMM emulated with INT8 AMX GEMMs: Ozaki scheme II (CRT variant).
//!
//! 1. Scale: A'_i = trunc(2^{s_i} A_i), B'_j = trunc(2^{t_j} B_j) (row / column
//!    powers of two) so that, by Cauchy-Schwarz, |(A'B')_ij| <= ||A'_i|| ||B'_j|| <= M/4,
//!    where M = m_1 * ... * m_N (pairwise coprime moduli <= 256).
//! 2. For every modulus: A'_l = A' mod m_l, B'_l = B' mod m_l as symmetric int8,
//!    Y_l = A'_l B'_l on AMX (exact in int32 for k < 2^17).
//! 3. CRT: with W_l = (M/m_l) * ((M/m_l)^-1 mod m_l), S = sum_l (Y_l mod m_l) W_l and
//!    q = round(sum_l (Y_l mod m_l) * (W_l / M)) (f64), the exact integer product is
//!    C' = S - q M (wrapping 128-bit arithmetic is enough because |C'| < 2^127).
//! 4. C = 2^{-s_i - t_j} C'.
//!
//! The only rounding errors are the truncations in step 1 and the final
//! conversion of C' to f64, so the accuracy is set by the number of moduli N.
//! Steps 2-3 run per output block (all moduli of one block before the next) so
//! that the CRT accumulators stay in cache.
//!
//! Limitations of this experiment: C = A * B only (alpha = 1, beta = 0),
//! column-major inputs, finite inputs well inside the exponent range.

use crate::amx;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::time::Instant;

/// Moduli and CRT constants for N moduli.
#[derive(Clone, Debug)]
pub struct Crt {
    pub m: Vec<u64>,
    pub big_m: u128,
    /// W_l = (M/m_l) * inv(M/m_l mod m_l), < M.
    pub w: Vec<u128>,
    /// W_l / M as f64.
    pub wfrac: Vec<f64>,
    /// Exponent bound: ||A'_i||_2 <= 2^e and ||B'_j||_2 <= 2^e, with 2^{2e} <= M/4.
    pub e: i32,
}

fn gcd(a: u64, b: u64) -> u64 {
    if b == 0 { a } else { gcd(b, a % b) }
}

fn mod_inv(a: u64, m: u64) -> u64 {
    // Extended Euclid on small numbers.
    let (mut r0, mut r1) = (m as i64, (a % m) as i64);
    let (mut t0, mut t1) = (0i64, 1i64);
    while r1 != 0 {
        let q = r0 / r1;
        (r0, r1) = (r1, r0 - q * r1);
        (t0, t1) = (t1, t0 - q * t1);
    }
    assert_eq!(r0, 1, "not invertible");
    t0.rem_euclid(m as i64) as u64
}

/// Largest number of moduli whose product still fits the 128-bit CRT.
pub const MAX_MODULI: usize = 16;

impl Crt {
    /// The `n` largest pairwise coprime moduli <= 256 (greedy from the top).
    pub fn new(n: usize) -> Self {
        assert!((1..=MAX_MODULI).contains(&n), "1..={MAX_MODULI} moduli");
        let mut m = Vec::new();
        let mut c = 256u64;
        while m.len() < n {
            if m.iter().all(|&x| gcd(x, c) == 1) {
                m.push(c);
            }
            c -= 1;
        }
        let big_m = m.iter().fold(1u128, |p, &x| p.checked_mul(x as u128).expect("M overflows u128"));
        let w: Vec<u128> = m
            .iter()
            .map(|&ml| {
                let mm = big_m / ml as u128;
                // inv < ml, so mm * inv < M: no overflow.
                mm * mod_inv((mm % ml as u128) as u64, ml) as u128
            })
            .collect();
        let wfrac = w.iter().map(|&x| x as f64 / big_m as f64).collect();
        let log2m = (big_m as f64).log2();
        let e = (((log2m - 2.0) / 2.0 - 1e-9).floor() as i32).min(62);
        Self { m, big_m, w, wfrac, e }
    }

    pub fn log2_m(&self) -> f64 {
        (self.big_m as f64).log2()
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Config {
    pub moduli: usize,
    pub threads: usize,
    /// Output block (multiples of 32) and k-chunk (multiple of 64).
    pub mb: usize,
    pub nb: usize,
    pub kc: usize,
}

impl Default for Config {
    fn default() -> Self {
        Self { moduli: 14, threads: 1, mb: 64, nb: 256, kc: 512 }
    }
}

/// Wall time of the phases (prep, main, total) and CPU time inside the main
/// phase summed over threads (gemm, fold, finalize), in seconds.
#[derive(Clone, Copy, Debug, Default)]
pub struct Stats {
    pub prep: f64,
    pub main: f64,
    pub total: f64,
    pub gemm_cpu: f64,
    pub fold_cpu: f64,
    pub finalize_cpu: f64,
}

/// Reusable workspace (packed residues for all moduli).
#[derive(Default)]
pub struct Ozaki {
    ap: amx::Aligned<i8>,
    bp: amx::Aligned<i8>,
    sa: Vec<f64>,
    sb: Vec<f64>,
}

/// Per-modulus constants for the vectorized residue computation.
#[derive(Clone, Copy)]
struct ModC {
    m: f64,
    inv: f64,
    /// 2^31 mod m.
    c31: f64,
    /// residues >= half are mapped to r - m (symmetric range).
    half: f64,
}

impl ModC {
    fn new(m: u64) -> Self {
        Self { m: m as f64, inv: 1.0 / m as f64, c31: ((1u64 << 31) % m) as f64, half: m.div_ceil(2) as f64 }
    }
}

/// x mod m in [0, m) for an integer-valued f64 |x| < 2^52.
#[inline(always)]
fn fmod_pos(x: f64, mc: &ModC) -> f64 {
    let q = (x * mc.inv).floor();
    let mut r = x - q * mc.m;
    if r < 0.0 {
        r += mc.m;
    }
    if r >= mc.m {
        r -= mc.m;
    }
    r
}

/// Symmetric int8 residues of x = h * 2^31 + l for a block of values.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn residues(h: &[f64], l: &[f64], mc: &ModC, out: &mut [i8]) {
    for ((o, &h), &l) in out.iter_mut().zip(h).zip(l) {
        let y = h * mc.c31 + l; // |y| < 2^40: exact
        let mut r = fmod_pos(y, mc);
        if r >= mc.half {
            r -= mc.m;
        }
        // r is in [-128, 127]: the unchecked conversion vectorizes (cvttpd2dq + vpmovdb),
        // the saturating `as` did not.
        *o = unsafe { r.to_int_unchecked::<i32>() } as i8;
    }
}

/// ceil(log2(x)) for finite x > 0, with a small safety margin for rounding in x.
fn ceil_log2(x: f64) -> i32 {
    let x = x * (1.0 + f64::EPSILON * 64.0);
    let bits = x.to_bits();
    let exp = ((bits >> 52) & 0x7ff) as i32 - 1023;
    let mant = bits & ((1u64 << 52) - 1);
    assert!(exp > -1023, "subnormal row/column norm not supported");
    if mant == 0 { exp } else { exp + 1 }
}

fn pow2(e: i32) -> f64 {
    assert!((-1022..=1023).contains(&e), "scale out of range");
    f64::from_bits(((e + 1023) as u64) << 52)
}

/// In place: x -> h, and l, with trunc(x) = h * 2^31 + l, 0 <= l < 2^31.
/// Requires finite |x| < 2^63 (guaranteed by the scaling, |x| <= 2^62).
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn split(h: &mut [f64], l: &mut [f64]) {
    for (h, l) in h.iter_mut().zip(l.iter_mut()) {
        let v = unsafe { h.to_int_unchecked::<i64>() };
        *h = (v >> 31) as f64;
        *l = (v & ((1 << 31) - 1)) as f64;
    }
}

/// Two's-complement 128-bit integer to f64 without the `__floattidf` libcall:
/// hi * 2^64 + lo with two roundings (relative error <= ~2^-52, which is below
/// the truncation error of the scaled inputs).
#[inline(always)]
fn i128_to_f64(x: u128) -> f64 {
    let hi = (x >> 64) as i64;
    let lo = x as u64;
    hi as f64 * 18446744073709551616.0 + lo as f64
}

#[derive(Clone, Copy)]
struct SendPtr<T>(*mut T);
unsafe impl<T> Send for SendPtr<T> {}
unsafe impl<T> Sync for SendPtr<T> {}
impl<T> SendPtr<T> {
    fn get(self) -> *mut T {
        self.0
    }
}

/// Runs `f()` on `threads` threads (the caller included) and returns their results.
fn on_threads<R: Send>(threads: usize, f: impl Fn() -> R + Sync) -> Vec<R> {
    std::thread::scope(|s| {
        let hs: Vec<_> = (1..threads).map(|_| s.spawn(&f)).collect();
        let mut out = vec![f()];
        out.extend(hs.into_iter().map(|h| h.join().unwrap()));
        out
    })
}

impl Ozaki {
    pub fn new() -> Self {
        Self::default()
    }

    /// C (m x n, column-major, ldc) = A (m x k, col-major, lda) * B (k x n, col-major, ldb).
    #[allow(clippy::too_many_arguments)]
    pub fn dgemm(&mut self, cfg: &Config, m: usize, n: usize, k: usize, a: &[f64], lda: usize, b: &[f64], ldb: usize, c: &mut [f64], ldc: usize) -> Stats {
        assert!(amx::available(), "AMX not available");
        assert!(k < (1 << 17), "int32 accumulation is exact only for k < 2^17");
        assert!(cfg.mb % 32 == 0 && cfg.nb % 32 == 0 && cfg.kc % 64 == 0 && cfg.mb > 0 && cfg.nb > 0 && cfg.kc > 0);
        if m == 0 || n == 0 {
            return Stats::default();
        }
        assert!(lda >= m && ldb >= k && ldc >= m);
        assert!(a.len() >= lda * (k.max(1) - 1) + m && b.len() >= ldb * (n - 1) + k && c.len() >= ldc * (n - 1) + m);
        let t_start = Instant::now();
        let crt = Crt::new(cfg.moduli);
        let nm = crt.m.len();
        let mods: Vec<ModC> = crt.m.iter().map(|&x| ModC::new(x)).collect();
        let (mp, np, kt) = (m.div_ceil(32), n.div_ceil(32), k.div_ceil(64).max(1));
        let a_mod = mp * kt * 2048; // bytes per modulus
        let b_mod = np * kt * 2048;
        self.ap.ensure(nm * a_mod);
        self.bp.ensure(nm * b_mod);
        self.sa.resize(m, 0.0);
        self.sb.resize(n, 0.0);
        let threads = cfg.threads.max(1);

        // ---- 1-2a. scale + residues + pack (parallel over 32-row / 32-column pairs)
        {
            let (ap, bp) = (SendPtr(self.ap.as_mut_ptr()), SendPtr(self.bp.as_mut_ptr()));
            let (sa, sb) = (SendPtr(self.sa.as_mut_ptr()), SendPtr(self.sb.as_mut_ptr()));
            let next = AtomicUsize::new(0);
            on_threads(threads, || {
                let mut h = vec![0.0f64; 2048];
                let mut l = vec![0.0f64; 2048];
                loop {
                    let task = next.fetch_add(1, Relaxed);
                    if task >= mp + np {
                        break;
                    }
                    if task < mp {
                        // A rows 32*rp .. : row norms, scale, then each 32x64 block.
                        let rp = task;
                        let rows = 32.min(m - rp * 32);
                        let mut nrm = [0.0f64; 32];
                        for p in 0..k {
                            for (i, v) in nrm.iter_mut().enumerate().take(rows) {
                                let x = a[(rp * 32 + i) + p * lda];
                                *v += x * x;
                            }
                        }
                        let mut scale = [0.0f64; 32];
                        for i in 0..rows {
                            let r = nrm[i].sqrt();
                            let s = if r == 0.0 { 0 } else { crt.e - ceil_log2(r) };
                            scale[i] = pow2(s);
                            unsafe { *sa.get().add(rp * 32 + i) = pow2(-s) };
                        }
                        for t in 0..kt {
                            for kk in 0..64 {
                                let p = t * 64 + kk;
                                let col = if p < k { &a[rp * 32 + p * lda..][..rows] } else { &[][..] };
                                // local layout = [half][r][kk] = i*64 + kk
                                for i in 0..32 {
                                    h[i * 64 + kk] = if i < col.len() { col[i] * scale[i] } else { 0.0 };
                                }
                            }
                            unsafe { split(&mut h, &mut l) };
                            for (mi, mc) in mods.iter().enumerate() {
                                let dst = unsafe { std::slice::from_raw_parts_mut(ap.get().add(mi * a_mod + (rp * kt + t) * 2048), 2048) };
                                unsafe { residues(&h, &l, mc, dst) };
                            }
                        }
                    } else {
                        // B columns 32*cp .. (contiguous in memory).
                        let cp = task - mp;
                        let cols = 32.min(n - cp * 32);
                        let mut scale = [0.0f64; 32];
                        for j in 0..cols {
                            let col = &b[(cp * 32 + j) * ldb..][..k];
                            let r = col.iter().map(|x| x * x).sum::<f64>().sqrt();
                            let s = if r == 0.0 { 0 } else { crt.e - ceil_log2(r) };
                            scale[j] = pow2(s);
                            unsafe { *sb.get().add(cp * 32 + j) = pow2(-s) };
                        }
                        for t in 0..kt {
                            for j in 0..32 {
                                let (half, jj) = (j / 16, j % 16);
                                let col = if j < cols { &b[(cp * 32 + j) * ldb..][..k] } else { &[][..] };
                                for kk in 0..64 {
                                    let p = t * 64 + kk;
                                    let idx = half * 1024 + (kk / 4) * 64 + jj * 4 + kk % 4;
                                    h[idx] = if p < col.len() { col[p] * scale[j] } else { 0.0 };
                                }
                            }
                            unsafe { split(&mut h, &mut l) };
                            for (mi, mc) in mods.iter().enumerate() {
                                let dst = unsafe { std::slice::from_raw_parts_mut(bp.get().add(mi * b_mod + (cp * kt + t) * 2048), 2048) };
                                unsafe { residues(&h, &l, mc, dst) };
                            }
                        }
                    }
                }
            });
        }
        let t_prep = t_start.elapsed().as_secs_f64();

        // ---- 2b-4. per output block: all moduli (AMX + fold), then finalize.
        let (mbp, nbp, kct) = (cfg.mb / 32, cfg.nb / 32, cfg.kc / 64);
        let (nbi, nbj) = (mp.div_ceil(mbp), np.div_ceil(nbp));
        let next = AtomicUsize::new(0);
        let cptr = SendPtr(c.as_mut_ptr());
        let (ap, bp, sa, sb) = (&self.ap, &self.bp, &self.sa, &self.sb);
        let crt = &crt;
        let t_main = Instant::now();
        let per_thread = on_threads(threads, || {
            amx::configure();
            let (bm, bn) = (cfg.mb, cfg.nb);
            let mut acc = amx::Aligned::<i32>::zeroed(bm * bn);
            // S = sum_l y_l W_l kept as 4 u64 lanes of 32-bit limbs (structure of arrays):
            // y_l < 2^8 and a limb < 2^32, so 16 terms stay below 2^44 per lane.
            let mut s_acc: [Vec<u64>; 4] = std::array::from_fn(|_| vec![0u64; bm * bn]);
            let mut q_acc = vec![0.0f64; bm * bn];
            let (mut tg, mut tf, mut tz) = (0.0, 0.0, 0.0);
            loop {
                let blk = next.fetch_add(1, Relaxed);
                if blk >= nbi * nbj {
                    break;
                }
                let (bi, bj) = (blk % nbi, blk / nbi);
                let (rp0, cp0) = (bi * mbp, bj * nbp);
                let (nrp, ncp) = (mbp.min(mp - rp0), nbp.min(np - cp0));
                let ldacc = ncp * 32; // row stride of the block accumulators
                for v in s_acc.iter_mut() {
                    v[..nrp * 32 * ldacc].fill(0);
                }
                q_acc[..nrp * 32 * ldacc].fill(0.0);
                for (mi, mc) in mods.iter().enumerate() {
                    let t0 = Instant::now();
                    let (am, bmod) = (&ap[mi * a_mod..], &bp[mi * b_mod..]);
                    for k0 in (0..kt).step_by(kct) {
                        let kc = kct.min(kt - k0);
                        for cpl in 0..ncp {
                            let bptr = bmod[((cp0 + cpl) * kt + k0) * 2048..].as_ptr();
                            for rpl in 0..nrp {
                                unsafe {
                                    amx::kernel(
                                        am[((rp0 + rpl) * kt + k0) * 2048..].as_ptr(),
                                        bptr,
                                        kc,
                                        acc.as_mut_ptr().add(rpl * 32 * ldacc + cpl * 32),
                                        ldacc * 4,
                                        k0 > 0,
                                    )
                                };
                            }
                        }
                    }
                    let t1 = Instant::now();
                    let len = nrp * 32 * ldacc;
                    let w = crt.w[mi];
                    let limbs = [w as u32, (w >> 32) as u32, (w >> 64) as u32, (w >> 96) as u32];
                    let [s0, s1, s2, s3] = &mut s_acc;
                    unsafe { fold(&acc[..len], mc, limbs, crt.wfrac[mi], &mut s0[..len], &mut s1[..len], &mut s2[..len], &mut s3[..len], &mut q_acc[..len]) };
                    tg += (t1 - t0).as_secs_f64();
                    tf += t1.elapsed().as_secs_f64();
                }
                let t2 = Instant::now();
                for jl in 0..ncp * 32 {
                    let j = cp0 * 32 + jl;
                    if j >= n {
                        break;
                    }
                    for il in 0..nrp * 32 {
                        let i = rp0 * 32 + il;
                        if i >= m {
                            break;
                        }
                        let idx = il * ldacc + jl;
                        let q = q_acc[idx].round() as u128;
                        let sum = (s_acc[0][idx] as u128)
                            .wrapping_add((s_acc[1][idx] as u128) << 32)
                            .wrapping_add((s_acc[2][idx] as u128) << 64)
                            .wrapping_add((s_acc[3][idx] as u128) << 96);
                        let cp = sum.wrapping_sub(q.wrapping_mul(crt.big_m));
                        unsafe { *cptr.get().add(i + j * ldc) = i128_to_f64(cp) * sa[i] * sb[j] };
                    }
                }
                tz += t2.elapsed().as_secs_f64();
            }
            amx::release();
            (tg, tf, tz)
        });
        let t_end = t_start.elapsed().as_secs_f64();
        let mut st = Stats { prep: t_prep, main: t_main.elapsed().as_secs_f64(), total: t_end, ..Default::default() };
        for (g, f, z) in per_thread {
            st.gemm_cpu += g;
            st.fold_cpu += f;
            st.finalize_cpu += z;
        }
        st
    }
}

/// S += (Y mod m) * W, limb by limb; q += (Y mod m) * (W / M).
/// Written so that LLVM vectorizes it (8 lanes, vpmuludq for the limbs).
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
#[allow(clippy::too_many_arguments)]
unsafe fn fold(acc: &[i32], mc: &ModC, w: [u32; 4], wfrac: f64, s0: &mut [u64], s1: &mut [u64], s2: &mut [u64], s3: &mut [u64], q: &mut [f64]) {
    let n = acc.len();
    let (s0, s1, s2, s3, q) = (&mut s0[..n], &mut s1[..n], &mut s2[..n], &mut s3[..n], &mut q[..n]);
    for i in 0..n {
        let r = fmod_pos(acc[i] as f64, mc);
        let ri = unsafe { r.to_int_unchecked::<u32>() } as u64; // 0 <= r < 256
        s0[i] += ri * w[0] as u64;
        s1[i] += ri * w[1] as u64;
        s2[i] += ri * w[2] as u64;
        s3[i] += ri * w[3] as u64;
        q[i] += r * wfrac;
    }
}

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
//! Steps 2-3 run per output block: every modulus' product is reduced to a byte
//! residue in a block buffer, and the CRT combination runs once per block.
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
    /// Rows per task and the most columns per block (multiples of 32), and the
    /// k chunk (multiple of 64) whose A strip piece stays in L1.
    pub mb: usize,
    pub nb: usize,
    pub kc: usize,
    /// Bytes of packed B (one modulus) kept in L2 while A streams past: the
    /// block's columns are min(nb, b_bytes / k); for larger k, k is split.
    pub b_bytes: usize,
    /// Reduce each 32 x 32 block inside the GEMM loop, while it is in L1 (its
    /// time then counts as GEMM time in `Stats`); otherwise per strip afterwards.
    pub fuse_reduce: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self { moduli: 14, threads: 1, mb: 2048, nb: 512, kc: 512, b_bytes: 1 << 20, fuse_reduce: false }
    }
}

impl Config {
    /// Blocking of the main loop for depth k: column pairs (32 columns) per B
    /// block, and k-steps (64) per outer k block. The B block keeps the whole of
    /// k unless even 8 column pairs would exceed `b_bytes`; then k is split, and
    /// each further outer block reduces into the block's residues once more.
    pub fn blocking(&self, k: usize) -> (usize, usize) {
        let kt = k.div_ceil(64).max(1);
        let kct = self.kc / 64;
        let max_cp = (self.nb / 32).max(1);
        let fit = self.b_bytes / (kt * 2048); // column pairs whose whole-k panels fit
        let ncp_blk = fit.clamp(8.min(max_cp), max_cp);
        let ko = if ncp_blk * kt * 2048 <= self.b_bytes { kt } else { (self.b_bytes / (ncp_blk * 2048) / kct * kct).max(kct) };
        (ncp_blk, ko)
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
    /// The same in f32 for `reduce`, and the symmetric residue of 2^20.
    m32: f32,
    inv32: f32,
    r20: f32,
    /// For `residues`: the symmetric residues of 2^0, 2^8, .., 2^24 (`rlo`) and
    /// 2^32, .., 2^56 (`rhi`) as packed signed bytes, and -(2^62 mod m).
    rlo: i32,
    rhi: i32,
    c62: i32,
}

impl ModC {
    fn new(m: u64) -> Self {
        let r20 = ((1u64 << 20) % m) as i64;
        let r20 = if 2 * r20 > m as i64 { r20 - m as i64 } else { r20 };
        // |sym(2^8j mod m)| <= 127 for odd m <= 255; for m = 256 they are 1, 0, .., 0.
        let sym = |e: u32| {
            let r = ((1u128 << e) % m as u128) as i64;
            if 2 * r > m as i64 { r - m as i64 } else { r }
        };
        let pack = |j0: u32| (0..4).fold(0u32, |acc, j| acc | ((sym(8 * (j0 + j)) as i8 as u8 as u32) << (8 * j))) as i32;
        Self {
            m: m as f64,
            inv: 1.0 / m as f64,
            c31: ((1u64 << 31) % m) as f64,
            m32: m as f32,
            inv32: 1.0 / m as f32,
            r20: r20 as f32,
            rlo: pack(0),
            rhi: pack(4),
            c62: -(((1u64 << 62) % m) as i32),
        }
    }
}

/// x - round(x / m) * m for an integer-valued f64 |x| < 2^41.
/// The quotient's computed value is off by less than 2^-11 from x / m, while x / m
/// is at least 1/(2m) >= 2^-9 away from a half-integer for odd m, so the rounding
/// is exact and the result lies in [-(m-1)/2, (m-1)/2]. For m = 256 (exact
/// arithmetic) ties give +-128, which the truncating i32 -> i8 conversion maps to
/// -128, the same class mod 256.
#[inline(always)]
fn sym_mod(x: f64, mc: &ModC) -> f64 {
    x - (x * mc.inv).round_ties_even() * mc.m
}

/// Symmetric int8 residues of the integers u - 2^62, u = hi * 2^32 + lo (see
/// `split_u`), for a block of 16k values.
///
/// u mod m = sum_j byte_j(u) (2^8j mod m): two VNNI `vpdpbusd` (unsigned bytes
/// of u times the signed residues of 2^8j, four products per lane) give
/// t = -(2^62 mod m) + sum_j byte_j r_j, an integer with |t| < 2^18, congruent to
/// u - 2^62. Then r = t - round(t / m) m in f32, with the magic constant
/// M = 1.5 * 2^23 (float spacing 1 in [2^23, 2^24)) in place of conversions:
/// - the accumulator starts at bits(M) - (2^62 mod m), so the integer sum
///   reinterpreted as f32 is M + t exactly (|t| < 2^22);
/// - fma(t, 1/m, M) rounds t / m to the nearest integer (ties to even) and adds
///   M; the computed quotient is off by at most |t/m| 2^-24 < 2^-6 / m from the
///   exact one, below the 1/(2m) margin for odd m (exact for m = 256);
/// - M + t - q m = M + r is exact, and the low byte of its bits is r mod 256.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl,avx512vnni")]
unsafe fn residues(lo: &[u32], hi: &[u32], mc: &ModC, out: &mut [i8]) {
    use std::arch::x86_64::*;
    assert!(lo.len().is_multiple_of(16) && hi.len() >= lo.len() && out.len() >= lo.len());
    const MAGIC: f32 = 12582912.0; // 1.5 * 2^23
    let (rlo, rhi) = (_mm512_set1_epi32(mc.rlo), _mm512_set1_epi32(mc.rhi));
    let c = _mm512_set1_epi32(MAGIC.to_bits() as i32 + mc.c62);
    let (m, inv, magic) = (_mm512_set1_ps(mc.m32), _mm512_set1_ps(mc.inv32), _mm512_set1_ps(MAGIC));
    for i in (0..lo.len()).step_by(16) {
        unsafe {
            let a = _mm512_loadu_si512(lo.as_ptr().add(i).cast());
            let b = _mm512_loadu_si512(hi.as_ptr().add(i).cast());
            let xm = _mm512_castsi512_ps(_mm512_dpbusd_epi32(_mm512_dpbusd_epi32(c, a, rlo), b, rhi)); // M + t
            let qm = _mm512_fmadd_ps(_mm512_sub_ps(xm, magic), inv, magic); // M + q
            let rm = _mm512_fnmadd_ps(_mm512_sub_ps(qm, magic), m, xm); // M + r
            _mm_storeu_si128(out.as_mut_ptr().add(i).cast(), _mm512_cvtepi32_epi8(_mm512_castps_si512(rm)));
        }
    }
}

/// `residues` with conversions and `vrndscaleps` (the first version), for `bench_residues`.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl,avx512vnni")]
unsafe fn residues_cvt(lo: &[u32], hi: &[u32], mc: &ModC, out: &mut [i8]) {
    use std::arch::x86_64::*;
    let (rlo, rhi, c) = (_mm512_set1_epi32(mc.rlo), _mm512_set1_epi32(mc.rhi), _mm512_set1_epi32(mc.c62));
    let (m, inv) = (_mm512_set1_ps(mc.m32), _mm512_set1_ps(mc.inv32));
    for i in (0..lo.len()).step_by(16) {
        unsafe {
            let a = _mm512_loadu_si512(lo.as_ptr().add(i).cast());
            let b = _mm512_loadu_si512(hi.as_ptr().add(i).cast());
            let x = _mm512_cvtepi32_ps(_mm512_dpbusd_epi32(_mm512_dpbusd_epi32(c, a, rlo), b, rhi));
            let q = _mm512_roundscale_ps::<{ _MM_FROUND_TO_NEAREST_INT | _MM_FROUND_NO_EXC }>(_mm512_mul_ps(x, inv));
            let r = _mm512_cvttps_epi32(_mm512_fnmadd_ps(q, m, x));
            _mm_storeu_si128(out.as_mut_ptr().add(i).cast(), _mm512_cvtepi32_epi8(r));
        }
    }
}

/// ns per element and modulus of the residue step on L1-resident data (one
/// 32 x 64 block, `nm` moduli): 0 = f64 (h * 2^31 + l), 1 = VNNI with
/// conversions, 2 = VNNI with the magic constant (used).
pub fn bench_residues(nm: usize, variant: usize) -> f64 {
    let crt = Crt::new(nm);
    let mods: Vec<ModC> = crt.m.iter().map(|&x| ModC::new(x)).collect();
    let x: Vec<f64> = (0..2048).map(|i| ((i as f64 * 0.618034).fract() - 0.5) * 2f64.powi(50)).collect();
    let (mut h, mut l) = (x.clone(), vec![0.0; 2048]);
    let (mut lo, mut hi) = (vec![0u32; 2048], vec![0u32; 2048]);
    unsafe {
        split(&mut h, &mut l);
        split_u(&x, &mut lo, &mut hi);
    }
    let mut out = vec![0i8; 2048 * nm];
    let reps = 20000;
    let mut best = f64::INFINITY;
    for _ in 0..5 {
        let t = Instant::now();
        for _ in 0..reps {
            for (mi, mc) in mods.iter().enumerate() {
                let o = &mut out[mi * 2048..][..2048];
                unsafe {
                    match variant {
                        0 => residues_f64(&h, &l, mc, o),
                        1 => residues_cvt(&lo, &hi, mc, o),
                        _ => residues(&lo, &hi, mc, o),
                    }
                }
            }
            std::hint::black_box(&mut out);
        }
        best = best.min(t.elapsed().as_secs_f64());
    }
    best * 1e9 / (reps * 2048 * nm) as f64
}

/// x -> u = trunc(x) + 2^62 as lo = u mod 2^32, hi = u >> 32 (0 <= u <= 2^63).
/// Requires finite |x| <= 2^62 (guaranteed by the scaling).
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn split_u(x: &[f64], lo: &mut [u32], hi: &mut [u32]) {
    assert!(x.len().is_multiple_of(8) && lo.len() >= x.len() && hi.len() >= x.len());
    unsafe { split_u8(x.as_ptr(), 1.0, lo.as_mut_ptr(), hi.as_mut_ptr(), x.len()) };
}

/// Symmetric int8 residues of x = h * 2^31 + l for a block of values.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn residues_f64(h: &[f64], l: &[f64], mc: &ModC, out: &mut [i8]) {
    for ((o, &h), &l) in out.iter_mut().zip(h).zip(l) {
        let r = sym_mod(h * mc.c31 + l, mc); // |h * c31 + l| < 2^40: exact
        // The unchecked conversion vectorizes (cvttpd2dq + vpmovdb), `as` did not.
        *o = unsafe { r.to_int_unchecked::<i32>() } as i8;
    }
}

/// ceil(log2(x)) for finite x > 0, with a small safety margin for rounding in x.
pub(crate) fn ceil_log2(x: f64) -> i32 {
    let x = x * (1.0 + f64::EPSILON * 64.0);
    let bits = x.to_bits();
    let exp = ((bits >> 52) & 0x7ff) as i32 - 1023;
    let mant = bits & ((1u64 << 52) - 1);
    assert!(exp > -1023, "subnormal row/column norm not supported");
    if mant == 0 { exp } else { exp + 1 }
}

pub(crate) fn pow2(e: i32) -> f64 {
    assert!((-1022..=1023).contains(&e), "scale out of range");
    f64::from_bits(((e + 1023) as u64) << 52)
}

/// Exponent c with ||x||_2 <= 2^c (with a small margin) from the sum of squares,
/// or None for a zero vector. The row / column scale is 2^{e - c}. Shared with the
/// error bound in `auto`, which must use exactly the same exponents.
pub(crate) fn norm_exp(sq: f64) -> Option<i32> {
    let r = sq.sqrt();
    if r == 0.0 { None } else { Some(ceil_log2(r)) }
}

/// Smallest sum of squares `norm_exp` is used on. Below it, squares of small
/// entries may have underflowed (a line of 1e-200 sums to 0): each loses less
/// than 2^-1074, at most k * 2^-1074 <= 2^-1057 in all, far inside the margin of
/// `ceil_log2` above 2^-960. Above f64::MAX (entries of 1e200) the sum is infinite.
pub(crate) const SQ_MIN: f64 = f64::from_bits((1023 - 960) << 52);

pub(crate) fn sq_usable(sq: f64) -> bool {
    sq.is_finite() && sq >= SQ_MIN
}

/// `norm_exp` for the direct path, also when the sum of squares under- or
/// overflowed (`!sq_usable`): the line is then summed again scaled by
/// 2^-floor(log2 max |x|), so the exponent is still an upper bound. None only
/// for a zero line. (`auto` instead sends such inputs to native: see `line_from`.)
pub(crate) fn line_exp(sq: f64, line: impl Iterator<Item = f64> + Clone) -> Option<i32> {
    if sq_usable(sq) {
        return norm_exp(sq);
    }
    let mx = line.clone().fold(0.0f64, |m, x| m.max(x.abs()));
    if mx == 0.0 {
        return None;
    }
    let s = (mx.to_bits() >> 52) as i32 - 1023; // floor(log2 mx) for normal mx, -1023 for subnormal
    let inv = 2f64.powi(-s);
    let q: f64 = line.map(|x| (x * inv) * (x * inv)).sum();
    Some(ceil_log2(q.sqrt()) + s)
}

/// Sums of squares of rows i0 .. i0 + rows of a column-major A (k columns).
/// (Vectorized across rows; the order of each row's sum is fixed, so the result
/// does not depend on the vector width.)
pub(crate) fn row_sq(a: &[f64], lda: usize, i0: usize, rows: usize, k: usize) -> [f64; 32] {
    unsafe { row_sq_avx512(a, lda, i0, rows, k) }
}

#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn row_sq_avx512(a: &[f64], lda: usize, i0: usize, rows: usize, k: usize) -> [f64; 32] {
    let mut nrm = [0.0f64; 32];
    for p in 0..k {
        // Independent accumulators over i: vectorizes.
        for (v, &x) in nrm.iter_mut().zip(&a[i0 + p * lda..][..rows]) {
            *v += x * x;
        }
    }
    nrm
}

/// Sum of squares with 32 independent partial sums: four vector accumulators,
/// since one (8 lanes) is a chain of dependent FMAs (4 cycles per 8 elements).
/// A plain `.sum()` is one serial chain: ~4 cycles per element.
pub(crate) fn sum_sq(x: &[f64]) -> f64 {
    unsafe { sum_sq_avx512(x) }
}

#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn sum_sq_avx512(x: &[f64]) -> f64 {
    let mut acc = [0.0f64; 32];
    let mut it = x.chunks_exact(32);
    for c in &mut it {
        for (s, &v) in acc.iter_mut().zip(c) {
            *s += v * v;
        }
    }
    let tail: f64 = it.remainder().iter().map(|v| v * v).sum();
    acc.iter().sum::<f64>() + tail
}

/// h[i * 64 + kk] = a[i + kk * lda] * scale[i] for a full 32 x 64 block of A
/// (column-major), via 8 x 8 register transposes.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn gather_a(a: &[f64], lda: usize, scale: &[f64; 32], h: &mut [f64]) {
    use std::arch::x86_64::*;
    assert!(a.len() >= 63 * lda + 32 && h.len() >= 2048);
    let (ap, hp) = (a.as_ptr(), h.as_mut_ptr());
    let lo2 = _mm512_setr_epi64(0, 1, 8, 9, 4, 5, 12, 13);
    let hi2 = _mm512_setr_epi64(2, 3, 10, 11, 6, 7, 14, 15);
    let lo4 = _mm512_setr_epi64(0, 1, 2, 3, 8, 9, 10, 11);
    let hi4 = _mm512_setr_epi64(4, 5, 6, 7, 12, 13, 14, 15);
    for i0 in (0..32).step_by(8) {
        let sc = unsafe { _mm512_loadu_pd(scale.as_ptr().add(i0)) };
        for kk0 in (0..64).step_by(8) {
            // r[c] = column kk0 + c, rows i0 .. i0 + 8.
            let r: [__m512d; 8] = std::array::from_fn(|c| unsafe { _mm512_mul_pd(_mm512_loadu_pd(ap.add(i0 + (kk0 + c) * lda)), sc) });
            let t: [__m512d; 8] = std::array::from_fn(|x| {
                let (p, q) = (r[x & !1], r[x | 1]);
                if x % 2 == 0 { _mm512_unpacklo_pd(p, q) } else { _mm512_unpackhi_pd(p, q) }
            });
            // u[0..4] from t[0..4] (columns 0-3), u[4..8] from t[4..8] (columns 4-7);
            // u[g*4 + e]: element pairs e (0, 4), (1, 5), (2, 6), (3, 7) of four columns.
            let u: [__m512d; 8] = std::array::from_fn(|x| {
                let g = (x / 4) * 4;
                let e = x % 4;
                let (p, q) = (t[g + (e & 1)], t[g + 2 + (e & 1)]);
                if e < 2 { _mm512_permutex2var_pd(p, lo2, q) } else { _mm512_permutex2var_pd(p, hi2, q) }
            });
            for e in 0..4 {
                let (p, q) = (u[e], u[4 + e]);
                unsafe {
                    _mm512_storeu_pd(hp.add((i0 + e) * 64 + kk0), _mm512_permutex2var_pd(p, lo4, q));
                    _mm512_storeu_pd(hp.add((i0 + e + 4) * 64 + kk0), _mm512_permutex2var_pd(p, hi4, q));
                }
            }
        }
    }
}

/// `gather_a` without scaling (h[i * 64 + kk] = a[i + kk * lda]), adding the
/// squares of each row to nrm[i] in the order of kk, as `row_sq` does (`*v += x * x`,
/// not fused), so a strip's norms come out of the same pass as its transpose.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn gather_a_nrm(a: &[f64], lda: usize, h: &mut [f64], nrm: &mut [f64; 32]) {
    use std::arch::x86_64::*;
    assert!(a.len() >= 63 * lda + 32 && h.len() >= 2048);
    let (ap, hp) = (a.as_ptr(), h.as_mut_ptr());
    let lo2 = _mm512_setr_epi64(0, 1, 8, 9, 4, 5, 12, 13);
    let hi2 = _mm512_setr_epi64(2, 3, 10, 11, 6, 7, 14, 15);
    let lo4 = _mm512_setr_epi64(0, 1, 2, 3, 8, 9, 10, 11);
    let hi4 = _mm512_setr_epi64(4, 5, 6, 7, 12, 13, 14, 15);
    for i0 in (0..32).step_by(8) {
        let mut acc = unsafe { _mm512_loadu_pd(nrm.as_ptr().add(i0)) };
        for kk0 in (0..64).step_by(8) {
            let r: [__m512d; 8] = std::array::from_fn(|c| unsafe { _mm512_loadu_pd(ap.add(i0 + (kk0 + c) * lda)) });
            for x in &r {
                acc = _mm512_add_pd(acc, _mm512_mul_pd(*x, *x));
            }
            let t: [__m512d; 8] = std::array::from_fn(|x| {
                let (p, q) = (r[x & !1], r[x | 1]);
                if x % 2 == 0 { _mm512_unpacklo_pd(p, q) } else { _mm512_unpackhi_pd(p, q) }
            });
            let u: [__m512d; 8] = std::array::from_fn(|x| {
                let g = (x / 4) * 4;
                let e = x % 4;
                let (p, q) = (t[g + (e & 1)], t[g + 2 + (e & 1)]);
                if e < 2 { _mm512_permutex2var_pd(p, lo2, q) } else { _mm512_permutex2var_pd(p, hi2, q) }
            });
            for e in 0..4 {
                let (p, q) = (u[e], u[4 + e]);
                unsafe {
                    _mm512_storeu_pd(hp.add((i0 + e) * 64 + kk0), _mm512_permutex2var_pd(p, lo4, q));
                    _mm512_storeu_pd(hp.add((i0 + e + 4) * 64 + kk0), _mm512_permutex2var_pd(p, hi4, q));
                }
            }
        }
        unsafe { _mm512_storeu_pd(nrm.as_mut_ptr().add(i0), acc) };
    }
}

/// `split_u` of a 32 x 64 A block (h[i * 64 + kk]) scaled per row: x = h * scale[i].
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn split_u_rows(h: &[f64], scale: &[f64; 32], lo: &mut [u32], hi: &mut [u32]) {
    assert!(h.len() >= 2048 && lo.len() >= 2048 && hi.len() >= 2048);
    for (i, &s) in scale.iter().enumerate() {
        unsafe { split_u8(h.as_ptr().add(i * 64), s, lo.as_mut_ptr().add(i * 64), hi.as_mut_ptr().add(i * 64), 64) };
    }
}

/// u = trunc(x * s) + 2^62 split into 32-bit halves, n a multiple of 8.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
#[inline]
unsafe fn split_u8(x: *const f64, s: f64, lo: *mut u32, hi: *mut u32, n: usize) {
    use std::arch::x86_64::*;
    let (sc, off) = (_mm512_set1_pd(s), _mm512_set1_epi64(1 << 62));
    for j in (0..n).step_by(8) {
        unsafe {
            let u = _mm512_add_epi64(_mm512_cvttpd_epi64(_mm512_mul_pd(_mm512_loadu_pd(x.add(j)), sc)), off);
            _mm256_storeu_si256(lo.add(j).cast(), _mm512_cvtepi64_epi32(u));
            _mm256_storeu_si256(hi.add(j).cast(), _mm512_cvtepi64_epi32(_mm512_srli_epi64::<32>(u)));
        }
    }
}

/// Scalar version of `gather_a` for partial blocks (zero padding).
#[allow(clippy::too_many_arguments)]
fn gather_a_edge(a: &[f64], lda: usize, rp: usize, t: usize, rows: usize, k: usize, scale: &[f64; 32], h: &mut [f64]) {
    for kk in 0..64 {
        let p = t * 64 + kk;
        let col = if p < k { &a[rp * 32 + p * lda..][..rows] } else { &[][..] };
        for i in 0..32 {
            h[i * 64 + kk] = if i < col.len() { col[i] * scale[i] } else { 0.0 };
        }
    }
}

/// VNNI layout of a full 64 x 32 block of B (column j contiguous in k):
/// h[half * 1024 + (kk / 4) * 64 + jj * 4 + kk % 4] = b[kk + j * ldb] * scale[j],
/// j = 16 * half + jj. Four consecutive k of a column are one 256-bit lane, so the
/// layout is a shuffle of 256-bit halves.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn gather_b(b: &[f64], ldb: usize, scale: &[f64; 32], h: &mut [f64]) {
    use std::arch::x86_64::*;
    assert!(b.len() >= 31 * ldb + 64 && h.len() >= 2048);
    let (bp, hp) = (b.as_ptr(), h.as_mut_ptr());
    for half in 0..2 {
        for kk0 in (0..64).step_by(8) {
            for q in 0..8 {
                let (j0, j1) = (half * 16 + 2 * q, half * 16 + 2 * q + 1);
                unsafe {
                    let c0 = _mm512_mul_pd(_mm512_loadu_pd(bp.add(kk0 + j0 * ldb)), _mm512_set1_pd(scale[j0]));
                    let c1 = _mm512_mul_pd(_mm512_loadu_pd(bp.add(kk0 + j1 * ldb)), _mm512_set1_pd(scale[j1]));
                    let base = hp.add(half * 1024 + (kk0 / 4) * 64 + q * 8);
                    _mm512_storeu_pd(base, _mm512_shuffle_f64x2::<0x44>(c0, c1));
                    _mm512_storeu_pd(base.add(64), _mm512_shuffle_f64x2::<0xEE>(c0, c1));
                }
            }
        }
    }
}

/// Scalar version of `gather_b` for partial blocks (zero padding).
#[allow(clippy::too_many_arguments)]
fn gather_b_edge(b: &[f64], ldb: usize, cp: usize, t: usize, cols: usize, k: usize, scale: &[f64; 32], h: &mut [f64]) {
    for j in 0..32 {
        let (half, jj) = (j / 16, j % 16);
        let col = if j < cols { &b[(cp * 32 + j) * ldb..][..k] } else { &[][..] };
        for kk in 0..64 {
            let p = t * 64 + kk;
            let idx = half * 1024 + (kk / 4) * 64 + jj * 4 + kk % 4;
            h[idx] = if p < col.len() { col[p] * scale[j] } else { 0.0 };
        }
    }
}

/// One 32 x 64 block of A (row pair rp, k tile t) scaled per row, in the AMX
/// A-tile layout h[i * 64 + kk] (zero padded at the edges).
#[allow(clippy::too_many_arguments)]
pub(crate) fn gather_block_a(a: &[f64], lda: usize, rp: usize, t: usize, rows: usize, k: usize, scale: &[f64; 32], h: &mut [f64]) {
    if rows == 32 && (t + 1) * 64 <= k {
        unsafe { gather_a(&a[rp * 32 + t * 64 * lda..], lda, scale, h) };
    } else {
        gather_a_edge(a, lda, rp, t, rows, k, scale, h);
    }
}

/// One 64 x 32 block of B (column pair cp, k tile t) scaled per column, in the
/// AMX VNNI B-tile layout (zero padded at the edges).
#[allow(clippy::too_many_arguments)]
pub(crate) fn gather_block_b(b: &[f64], ldb: usize, cp: usize, t: usize, cols: usize, k: usize, scale: &[f64; 32], h: &mut [f64]) {
    if cols == 32 && (t + 1) * 64 <= k {
        unsafe { gather_b(&b[cp * 32 * ldb + t * 64..], ldb, scale, h) };
    } else {
        gather_b_edge(b, ldb, cp, t, cols, k, scale, h);
    }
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
        self.dgemm_exps(cfg, m, n, k, a, lda, b, ldb, c, ldc, None)
    }

    /// `dgemm` with precomputed row / column exponents (`norm_exp` of the sums of
    /// squares, `line_exp` without them; None for a zero line). The automatic path computes them for its
    /// error bound and hands them over, so the bound and the scaling agree by
    /// construction and the norm pass is not repeated.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn dgemm_exps(
        &mut self,
        cfg: &Config,
        m: usize,
        n: usize,
        k: usize,
        a: &[f64],
        lda: usize,
        b: &[f64],
        ldb: usize,
        c: &mut [f64],
        ldc: usize,
        exps: Option<(&[Option<i32>], &[Option<i32>])>,
    ) -> Stats {
        if let Some((ea, eb)) = exps {
            assert!(ea.len() >= m && eb.len() >= n);
        }
        assert!(amx::available(), "AMX not available");
        // The residue step uses AVX512-VNNI (every AMX processor has it).
        assert!(
            std::is_x86_feature_detected!("avx512vnni") && std::is_x86_feature_detected!("avx512ifma") && std::is_x86_feature_detected!("avx512vbmi"),
            "AVX512-VNNI, -IFMA and -VBMI required"
        );
        assert!(k < (1 << 17), "int32 accumulation is exact only for k < 2^17");
        assert!(cfg.mb % 32 == 0 && cfg.nb % 32 == 0 && cfg.kc % 64 == 0 && cfg.mb > 0 && cfg.nb > 0 && cfg.kc > 0);
        if m == 0 || n == 0 {
            return Stats::default();
        }
        if k == 0 {
            // C = 0; A and B are empty and never read.
            assert!(ldc >= m && c.len() >= ldc * (n - 1) + m);
            for j in 0..n {
                c[j * ldc..][..m].fill(0.0);
            }
            return Stats::default();
        }
        assert!(lda >= m && ldb >= k && ldc >= m);
        assert!(a.len() >= lda * (k - 1) + m && b.len() >= ldb * (n - 1) + k && c.len() >= ldc * (n - 1) + m);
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
                let (mut ulo, mut uhi) = (vec![0u32; 2048], vec![0u32; 2048]);
                // A strip transposed (unscaled), for the one-pass path.
                let mut hs = vec![0.0f64; if m >= 32 && k.is_multiple_of(64) { kt * 2048 } else { 0 }];
                loop {
                    let task = next.fetch_add(1, Relaxed);
                    if task >= mp + np {
                        break;
                    }
                    if task < mp && m - task * 32 >= 32 && k.is_multiple_of(64) {
                        // A rows 32*rp .. (a full strip): one strided pass over A that
                        // transposes the strip's blocks into `hs` and sums the row
                        // squares; then scale (powers of 2, exact) and residues from
                        // `hs`. Reading the strip twice (norms, then gather) touched a
                        // new 4 KiB page per column twice.
                        let rp = task;
                        let mut nrm = [0.0f64; 32];
                        for t in 0..kt {
                            unsafe { gather_a_nrm(&a[rp * 32 + t * 64 * lda..], lda, &mut hs[t * 2048..][..2048], &mut nrm) };
                        }
                        let mut scale = [0.0f64; 32];
                        for i in 0..32 {
                            let ce = match exps {
                                Some((ea, _)) => ea[rp * 32 + i],
                                None => line_exp(nrm[i], (0..k).map(|p| a[rp * 32 + i + p * lda])),
                            };
                            let s = ce.map_or(0, |c| crt.e - c);
                            scale[i] = pow2(s);
                            unsafe { *sa.get().add(rp * 32 + i) = pow2(-s) };
                        }
                        for t in 0..kt {
                            unsafe { split_u_rows(&hs[t * 2048..][..2048], &scale, &mut ulo, &mut uhi) };
                            for (mi, mc) in mods.iter().enumerate() {
                                let dst = unsafe { std::slice::from_raw_parts_mut(ap.get().add(mi * a_mod + (rp * kt + t) * 2048), 2048) };
                                unsafe { residues(&ulo, &uhi, mc, dst) };
                            }
                        }
                    } else if task < mp {
                        // A rows 32*rp .. : row norms, scale, then each 32x64 block.
                        let rp = task;
                        let rows = 32.min(m - rp * 32);
                        let nrm = if exps.is_none() { row_sq(a, lda, rp * 32, rows, k) } else { [0.0; 32] };
                        let mut scale = [0.0f64; 32];
                        for i in 0..rows {
                            let ce = match exps {
                                Some((ea, _)) => ea[rp * 32 + i],
                                None => line_exp(nrm[i], (0..k).map(|p| a[rp * 32 + i + p * lda])),
                            };
                            let s = ce.map_or(0, |c| crt.e - c);
                            scale[i] = pow2(s);
                            unsafe { *sa.get().add(rp * 32 + i) = pow2(-s) };
                        }
                        for t in 0..kt {
                            if rows == 32 && (t + 1) * 64 <= k {
                                unsafe { gather_a(&a[rp * 32 + t * 64 * lda..], lda, &scale, &mut h) };
                            } else {
                                gather_a_edge(a, lda, rp, t, rows, k, &scale, &mut h);
                            }
                            unsafe { split_u(&h, &mut ulo, &mut uhi) };
                            for (mi, mc) in mods.iter().enumerate() {
                                let dst = unsafe { std::slice::from_raw_parts_mut(ap.get().add(mi * a_mod + (rp * kt + t) * 2048), 2048) };
                                unsafe { residues(&ulo, &uhi, mc, dst) };
                            }
                        }
                    } else {
                        // B columns 32*cp .. (contiguous in memory).
                        let cp = task - mp;
                        let cols = 32.min(n - cp * 32);
                        let mut scale = [0.0f64; 32];
                        for j in 0..cols {
                            let col = &b[(cp * 32 + j) * ldb..][..k];
                            let ce = match exps {
                                Some((_, eb)) => eb[cp * 32 + j],
                                None => line_exp(sum_sq(col), col.iter().copied()),
                            };
                            let s = ce.map_or(0, |c| crt.e - c);
                            scale[j] = pow2(s);
                            unsafe { *sb.get().add(cp * 32 + j) = pow2(-s) };
                        }
                        for t in 0..kt {
                            if cols == 32 && (t + 1) * 64 <= k {
                                unsafe { gather_b(&b[cp * 32 * ldb + t * 64..], ldb, &scale, &mut h) };
                            } else {
                                gather_b_edge(b, ldb, cp, t, cols, k, &scale, &mut h);
                            }
                            unsafe { split_u(&h, &mut ulo, &mut uhi) };
                            for (mi, mc) in mods.iter().enumerate() {
                                let dst = unsafe { std::slice::from_raw_parts_mut(bp.get().add(mi * b_mod + (cp * kt + t) * 2048), 2048) };
                                unsafe { residues(&ulo, &uhi, mc, dst) };
                            }
                        }
                    }
                }
            });
        }
        let t_prep = t_start.elapsed().as_secs_f64();

        // ---- 2b-4. per output block: all moduli (AMX + fold), then finalize.
        // Blocking (GotoBLAS-like): per modulus, the block's B panels over k (at
        // most b_bytes) stay in L2 while the A panels stream through 32-row
        // strips; per strip, k chunks of kct k-steps keep the A piece in L1, and
        // the int32 accumulators cover only the strip (32 x block columns). An
        // earlier version kept int32 accumulators for a whole 512 x 512 block in
        // L2 (1 MiB): the streaming panels evicted them, and the panels of every
        // block came from memory (2x slower).
        let kct = cfg.kc / 64;
        // Column pairs per B block, and k-steps per outer k block (all of k unless
        // the B block would not fit).
        let (ncp_blk, ko) = cfg.blocking(k);
        let mut mbp = (cfg.mb / 32).max(1);
        while threads > 1 && mp.div_ceil(mbp) * np.div_ceil(ncp_blk) < 2 * threads && mbp > 1 {
            mbp /= 2;
        }
        let (nbi, nbj) = (mp.div_ceil(mbp), np.div_ceil(ncp_blk));
        let next = AtomicUsize::new(0);
        let cptr = SendPtr(c.as_mut_ptr());
        let (ap, bp, sa, sb) = (&self.ap, &self.bp, &self.sa, &self.sb);
        let crt = &crt;
        let t_main = Instant::now();
        let tab = CrtTab::new(&crt);
        // Rows of the CRT output buffered per write to C (a multiple of 8), and whether
        // C goes out with non-temporal stores: from 1 MiB of C (at n = 512, 2 MiB,
        // they were still ~10% faster; a small C stays in the caches for the caller).
        let crt_rows = 32;
        let fuse = cfg.fuse_reduce;
        let nt = m * n * 8 > 1 << 20;
        let per_thread = on_threads(threads, || {
            amx::configure();
            let bn = ncp_blk * 32;
            let mut acc = amx::Aligned::<i32>::zeroed(32 * bn);
            // Residues (Y_l mod m_l) of every modulus for the block, 1 byte each:
            // the CRT combination runs once per block, after the last modulus.
            // Per-modulus stride padded by 256 bytes: with a power-of-two stride the 14-16
            // residue streams of `crt_row` all map to one L1 set (12 ways).
            let mut res = vec![0u8; nm * (mbp * 32 * bn + 256)];
            let mut out_rows = vec![0.0f64; crt_rows * bn];
            let mut carry = vec![0.0f64; 8 * bn];
            let (mut tg, mut tf, mut tz) = (0.0, 0.0, 0.0);
            loop {
                let blk = next.fetch_add(1, Relaxed);
                if blk >= nbi * nbj {
                    break;
                }
                let (bi, bj) = (blk % nbi, blk / nbi);
                let (rp0, cp0) = (bi * mbp, bj * ncp_blk);
                let (nrp, ncp) = (mbp.min(mp - rp0), ncp_blk.min(np - cp0));
                let ldacc = ncp * 32; // row stride of the accumulators and residues
                let len = nrp * 32 * ldacc;
                let rstride = len + 256;
                for (mi, mc) in mods.iter().enumerate() {
                    let (am, bmod) = (&ap[mi * a_mod..], &bp[mi * b_mod..]);
                    for o0 in (0..kt).step_by(ko) {
                        let oe = (o0 + ko).min(kt);
                        for rpl in 0..nrp {
                            let t0 = Instant::now();
                            let strip = (rp0 + rpl) * kt;
                            for k0 in (o0..oe).step_by(kct) {
                                let kc = kct.min(oe - k0);
                                let aptr = am[(strip + k0) * 2048..].as_ptr();
                                // The next A piece (this strip's next chunk, or the next
                                // strip's first), prefetched into L2 inside the kernels:
                                // call cpl covers kc x 256 bytes of it.
                                let nxt = if k0 + kct < oe {
                                    aptr.wrapping_add(kct * 2048)
                                } else if rpl + 1 < nrp {
                                    am[(strip + kt + o0) * 2048..].as_ptr()
                                } else {
                                    aptr
                                };
                                // In the last chunk, each 32 x 32 block is reduced right after
                                // the next block's kernel is issued, while its int32 rows are
                                // still in L1 (reducing the whole strip afterwards read 64 KiB
                                // back from L2). AMX and AVX-512 overlap only partly: while
                                // TDPBSSD runs, 512-bit vector work gets port 5 alone
                                // (`bench amx-overlap`), and a few rows after every k-step
                                // instead stalled the AMX issue (slower than not fusing).
                                let last = fuse && k0 + kct >= oe;
                                let rout = unsafe { res.as_mut_ptr().add(mi * rstride + rpl * 32 * ldacc) };
                                let accp = acc.as_mut_ptr();
                                let red = |cpl: usize| unsafe { reduce_block(accp.add(cpl * 32), ldacc, rout.add(cpl * 32), ldacc, 32, mc, o0 > 0) };
                                for cpl in 0..ncp {
                                    unsafe {
                                        amx::kernel_pf(
                                            aptr,
                                            bmod[((cp0 + cpl) * kt + k0) * 2048..].as_ptr(),
                                            kc,
                                            accp.add(cpl * 32),
                                            ldacc * 4,
                                            k0 > o0,
                                            nxt.wrapping_add((cpl * kc * 256) % (kc * 2048)),
                                        )
                                    };
                                    if last && cpl > 0 {
                                        red(cpl - 1);
                                    }
                                }
                                if last {
                                    red(ncp - 1);
                                }
                            }
                            let t1 = Instant::now();
                            if !fuse {
                                let out = &mut res[mi * rstride + rpl * 32 * ldacc..][..32 * ldacc];
                                unsafe { reduce(&acc[..32 * ldacc], mc, out, o0 > 0) };
                            }
                            tg += (t1 - t0).as_secs_f64();
                            tf += t1.elapsed().as_secs_f64();
                        }
                    }
                }
                // CRT combination and conversion, one block row at a time, into a
                // buffer of up to crt_rows rows; then the buffer goes to (column-major) C
                // through 8 x 8 register transposes, crt_rows rows per column at a time.
                // Writing 8 rows per column (one cache line) touched a new 4 KiB page
                // every 8 elements once ldc * 8 >= 4 KiB, and the DTLB misses cost more
                // than the CRT itself at n = 2048 (4.4 ns against 2.5 ns per element).
                let t2 = Instant::now();
                let cols = ldacc.min(n - cp0 * 32);
                let rows = (nrp * 32).min(m - rp0 * 32);
                for il0 in (0..rows).step_by(crt_rows) {
                    let nr = crt_rows.min(rows - il0);
                    for r in 0..nr {
                        let il = il0 + r;
                        unsafe {
                            crt_row(&res[il * ldacc..], rstride, &tab, &sb[cp0 * 32..][..cols], sa[rp0 * 32 + il], &mut out_rows[r * bn..][..cols])
                        };
                    }
                    let run = nt.then_some(StoreRun { first: il0 == 0, last: il0 + nr == rows, carry: carry.as_mut_ptr() });
                    unsafe { store_cols(&out_rows, bn, nr, cols, cptr.get().add(rp0 * 32 + il0 + cp0 * 32 * ldc), ldc, run) };
                }
                tz += t2.elapsed().as_secs_f64();
            }
            amx::release();
            if nt {
                unsafe { std::arch::x86_64::_mm_sfence() };
            }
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

/// out = (r + 128) mod 256 as a byte, r the symmetric residue of Y mod m (see
/// `sym_mod`); with `add`, of Y + (the residue already in out): a partial sum over
/// a further k block, residues add. The bias makes the bytes unsigned for the CRT
/// (`crt8`): u - 128 is congruent to r mod m (for m = 256, r = 128 becomes -128).
///
/// In f32, 16 lanes (twice the f64 width): y = hi 2^20 + lo with |hi| <= 2^11
/// and 0 <= lo < 2^20, so x = hi r20 + lo (+ out) is an integer below 2^20.3
/// in magnitude, exact in f32 and congruent to Y. The computed x / m is off by
/// at most |x/m| 2^-24 < 2^-3.7 / m, less than the 1/(2m) distance of x / m
/// from a half-integer for odd m (for m = 256, 1/m and the product are exact).
/// The rounding is fma(x, 1/m, M) - M with M = 1.5 * 2^23 (see `residues`).
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn reduce(acc: &[i32], mc: &ModC, out: &mut [u8], add: bool) {
    use std::arch::x86_64::*;
    let n = acc.len().min(out.len());
    let k = RedK::new(mc);
    let mut i = 0;
    while i + 16 <= n {
        unsafe {
            let y = _mm512_loadu_si512(acc.as_ptr().add(i).cast());
            let prev = if add { Some(_mm_loadu_si128(out.as_ptr().add(i).cast())) } else { None };
            _mm_storeu_si128(out.as_mut_ptr().add(i).cast(), _mm512_cvtepi32_epi8(reduce16(y, prev, &k)));
        }
        i += 16;
    }
    for (o, &y) in out[i..n].iter_mut().zip(&acc[i..n]) {
        let x = y as f64 + if add { (*o ^ 0x80) as i8 as f64 } else { 0.0 };
        *o = (unsafe { sym_mod(x, mc).to_int_unchecked::<i32>() } as u8) ^ 0x80;
    }
}

/// Broadcast constants of `reduce16` for one modulus.
#[derive(Clone, Copy)]
struct RedK {
    m: std::arch::x86_64::__m512,
    inv: std::arch::x86_64::__m512,
    r20: std::arch::x86_64::__m512,
    mask: std::arch::x86_64::__m512i,
}

impl RedK {
    #[target_feature(enable = "avx512f")]
    fn new(mc: &ModC) -> Self {
        use std::arch::x86_64::*;
        Self { m: _mm512_set1_ps(mc.m32), inv: _mm512_set1_ps(mc.inv32), r20: _mm512_set1_ps(mc.r20), mask: _mm512_set1_epi32((1 << 20) - 1) }
    }
}

/// 16 lanes of `reduce`: the low byte of each 32-bit lane of the result is the
/// biased residue (r + 128) mod 256; `prev` holds 16 biased residues to add.
///
/// The byte comes out of the f32 bits without a conversion: with
/// C = 1.5 * 2^23 + 128, the value x + C - q m = r + C lies in [2^23, 2^24), where
/// the f32 significand field holds the integer value minus 2^23, that is
/// 2^22 + 128 + r, whose low byte is (r + 128) mod 256. x + C is exact (an integer
/// below 2^24) and so is the FMA (an exact result that fits).
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
#[inline]
unsafe fn reduce16(y: std::arch::x86_64::__m512i, prev: Option<std::arch::x86_64::__m128i>, k: &RedK) -> std::arch::x86_64::__m512i {
    use std::arch::x86_64::*;
    let magic = _mm512_set1_ps(12582912.0); // 1.5 * 2^23
    let hi = _mm512_cvtepi32_ps(_mm512_srai_epi32::<20>(y));
    let lo = _mm512_cvtepi32_ps(_mm512_and_si512(y, k.mask));
    let mut x = _mm512_fmadd_ps(hi, k.r20, lo);
    if let Some(p) = prev {
        let p = _mm_xor_si128(p, _mm_set1_epi8(-128));
        x = _mm512_add_ps(x, _mm512_cvtepi32_ps(_mm512_cvtepi8_epi32(p)));
    }
    let q = _mm512_sub_ps(_mm512_fmadd_ps(x, k.inv, magic), magic);
    _mm512_castps_si512(_mm512_fnmadd_ps(q, k.m, _mm512_add_ps(x, _mm512_set1_ps(12583040.0))))
}

/// `reduce` of a 32-column block of `rows` rows: int32 rows at stride `lda`
/// (elements), residue rows at stride `ldo`. Two vectors per row are packed into
/// 32 bytes with one `vpermt2b` (two `vpmovdb` cost two uops each).
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl,avx512vbmi")]
unsafe fn reduce_block(acc: *const i32, lda: usize, out: *mut u8, ldo: usize, rows: usize, mc: &ModC, add: bool) {
    use std::arch::x86_64::*;
    let k = RedK::new(mc);
    // Byte 4i of the first vector, then of the second (index bit 6 selects it).
    let idx = _mm512_set_epi8(
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 124, 120, 116, 112, 108, 104, 100, 96, 92, 88,
        84, 80, 76, 72, 68, 64, 60, 56, 52, 48, 44, 40, 36, 32, 28, 24, 20, 16, 12, 8, 4, 0,
    );
    for r in 0..rows {
        unsafe {
            let (a, o) = (acc.add(r * lda), out.add(r * ldo));
            let (p0, p1) = if add { (Some(_mm_loadu_si128(o.cast())), Some(_mm_loadu_si128(o.add(16).cast()))) } else { (None, None) };
            let v0 = reduce16(_mm512_loadu_si512(a.cast()), p0, &k);
            let v1 = reduce16(_mm512_loadu_si512(a.add(16).cast()), p1, &k);
            _mm256_storeu_si256(o.cast(), _mm512_castsi512_si256(_mm512_permutex2var_epi8(v0, idx, v1)));
        }
    }
}

/// Non-temporal mode of `store_cols` for one run of rows: whether it is the first
/// and the last run down these columns, and the carried vectors (8 per column).
#[derive(Clone, Copy)]
struct StoreRun {
    first: bool,
    last: bool,
    carry: *mut f64,
}

/// Writes `nr` rows of `cols` values from the row-major buffer `buf` (row stride
/// `ldb`) to column-major `c` (column stride `ldc`): 8 x 8 blocks are transposed in
/// registers, and each column receives its `nr` rows in one contiguous run.
///
/// With `nt`, whole cache lines go out as non-temporal stores (no read for
/// ownership: C is written once, and the RFO doubled the memory traffic of the
/// write). A column whose run does not start on a 64-byte boundary is realigned
/// in registers: the line that straddles two consecutive vectors is assembled with
/// one `vpermt2pd`, and only the first and last partial lines use ordinary masked
/// stores. Consecutive calls down the same columns pass the straddling line on
/// through `StoreRun::carry`, so that only the first call (`first`) and the last
/// (`last`) write partial lines; every call but the last must have `nr % 8 == 0`.
/// The caller issues `sfence` before C is read by another thread.
#[target_feature(enable = "avx512f")]
unsafe fn store_cols(buf: &[f64], ldb: usize, nr: usize, cols: usize, c: *mut f64, ldc: usize, nt: Option<StoreRun>) {
    use std::arch::x86_64::*;
    let (nr8, c8) = (nr / 8 * 8, cols / 8 * 8);
    let lane = _mm512_set_epi64(7, 6, 5, 4, 3, 2, 1, 0);
    let nt_on = nt.is_some();
    let (first, last, carry) = match nt {
        Some(StoreRun { first, last, carry }) => (first, last, carry),
        None => (true, true, std::ptr::null_mut()),
    };
    debug_assert!(last || nr == nr8);
    for j0 in (0..c8).step_by(8) {
        let mut prev = [_mm512_setzero_pd(); 8];
        if !first {
            for (jj, p) in prev.iter_mut().enumerate() {
                *p = unsafe { _mm512_loadu_pd(carry.add((j0 + jj) * 8)) };
            }
        }
        for r0 in (0..nr8).step_by(8) {
            unsafe {
                let p = buf.as_ptr().add(r0 * ldb + j0);
                let r: [__m512d; 8] = std::array::from_fn(|i| _mm512_loadu_pd(p.add(i * ldb)));
                let a: [__m512d; 8] = std::array::from_fn(|i| {
                    if i % 2 == 0 { _mm512_unpacklo_pd(r[i], r[i + 1]) } else { _mm512_unpackhi_pd(r[i - 1], r[i]) }
                });
                // a[2i]: columns 0, 2, 4, 6 of rows 2i, 2i + 1; a[2i + 1]: columns 1, 3, 5, 7.
                let b = [
                    _mm512_shuffle_f64x2::<0x88>(a[0], a[2]),
                    _mm512_shuffle_f64x2::<0xDD>(a[0], a[2]),
                    _mm512_shuffle_f64x2::<0x88>(a[1], a[3]),
                    _mm512_shuffle_f64x2::<0xDD>(a[1], a[3]),
                    _mm512_shuffle_f64x2::<0x88>(a[4], a[6]),
                    _mm512_shuffle_f64x2::<0xDD>(a[4], a[6]),
                    _mm512_shuffle_f64x2::<0x88>(a[5], a[7]),
                    _mm512_shuffle_f64x2::<0xDD>(a[5], a[7]),
                ];
                // b[0]: columns 0, 4 (rows 0-3); b[1]: 2, 6; b[2]: 1, 5; b[3]: 3, 7; b[4..]: rows 4-7.
                let col = [
                    _mm512_shuffle_f64x2::<0x88>(b[0], b[4]),
                    _mm512_shuffle_f64x2::<0x88>(b[2], b[6]),
                    _mm512_shuffle_f64x2::<0x88>(b[1], b[5]),
                    _mm512_shuffle_f64x2::<0x88>(b[3], b[7]),
                    _mm512_shuffle_f64x2::<0xDD>(b[0], b[4]),
                    _mm512_shuffle_f64x2::<0xDD>(b[2], b[6]),
                    _mm512_shuffle_f64x2::<0xDD>(b[1], b[5]),
                    _mm512_shuffle_f64x2::<0xDD>(b[3], b[7]),
                ];
                for (jj, v) in col.into_iter().enumerate() {
                    let dst = c.add(r0 + (j0 + jj) * ldc);
                    if !nt_on {
                        _mm512_storeu_pd(dst, v);
                        continue;
                    }
                    // o: offset of dst in its cache line (elements); the vector's first
                    // s = 8 - o elements end that line, the rest start the next one.
                    let o = (dst as usize / 8) % 8;
                    if o == 0 {
                        _mm512_stream_pd(dst, v);
                    } else {
                        // Every store below is aligned to its line: an unaligned masked
                        // store still claims both lines it spans, and a later
                        // non-temporal store to a line held in the cache was 3-5x slower
                        // than plain stores.
                        let s = 8 - o;
                        let idx = _mm512_add_epi64(lane, _mm512_set1_epi64(s as i64));
                        let line = _mm512_permutex2var_pd(prev[jj], idx, v); // prev[s..8], v[0..s]
                        if r0 == 0 && first {
                            _mm512_mask_storeu_pd(dst.sub(o), 0xFFu8 << o, line);
                        } else {
                            _mm512_stream_pd(dst.sub(o), line);
                        }
                        if r0 + 8 == nr8 {
                            if last {
                                let tail = _mm512_permutex2var_pd(v, idx, v); // v[s..8] first
                                _mm512_mask_storeu_pd(dst.add(s), (1u8 << o) - 1, tail);
                            } else {
                                // The rest of this line comes with the next run.
                                _mm512_storeu_pd(carry.add((j0 + jj) * 8), v);
                            }
                        }
                        prev[jj] = v;
                    }
                }
            }
        }
        if nt_on && last && !first && nr8 == 0 {
            // A last run shorter than 8 rows: the carried line ends here.
            for (jj, &v) in prev.iter().enumerate() {
                let dst = unsafe { c.add((j0 + jj) * ldc) };
                let o = (dst as usize / 8) % 8;
                if o != 0 {
                    unsafe {
                        let idx = _mm512_add_epi64(lane, _mm512_set1_epi64(8 - o as i64));
                        _mm512_mask_storeu_pd(dst.sub(o), (1u8 << o) - 1, _mm512_permutex2var_pd(v, idx, v));
                    }
                }
            }
        }
        for jj in j0..j0 + 8 {
            for r in nr8..nr {
                unsafe { *c.add(r + jj * ldc) = buf[r * ldb + jj] };
            }
        }
    }
    for jj in c8..cols {
        for r in 0..nr {
            unsafe { *c.add(r + jj * ldc) = buf[r * ldb + jj] };
        }
    }
}

const PIECE: u32 = 40;
const PIECE_MASK: i64 = (1 << PIECE) - 1;

/// CRT constants split into 40-bit pieces.
///
/// The residues arrive as bytes u_l = r_l + 128 (see `reduce`), and the sum
/// S' = sum_l u_l W_l accumulates exactly in 64-bit lanes with IFMA
/// (`vpmadd52luq`: u_l < 2^8 times a piece < 2^40 is below 2^48, inside the 52 bits
/// of the product, and 16 products stay below 2^52). The bias comes off through
/// K = 128 sum_l W_l mod M, subtracted piece by piece: the accumulators start at
/// -K_p. Then S'' = S' - K is congruent to S = sum_l r_l W_l, with |S''| < 2^12 M.
struct CrtTab {
    /// Number of pieces in use: ceil(log2 M / 40), 2..=4.
    pieces: usize,
    /// W_l pieces, as integers (IFMA) and as f64 (the signed-residue variant kept
    /// for `bench crt`).
    wi: Vec<[u64; 4]>,
    w: Vec<[f64; 4]>,
    neg_k: [i64; 4],
    m: [f64; 4],
    inv_m: f64,
}

impl CrtTab {
    fn new(crt: &Crt) -> Self {
        let split = |x: u128| -> [u64; 4] { std::array::from_fn(|p| (x >> (PIECE * p as u32)) as u64 & PIECE_MASK as u64) };
        let pieces = (128 - crt.big_m.leading_zeros()).div_ceil(PIECE).clamp(2, 4) as usize;
        let mm = crt.big_m;
        // (x + y) mod M for x, y < M without overflowing u128.
        let add_mod = |x: u128, y: u128| if x >= mm - y { x - (mm - y) } else { x + y };
        let mut k = crt.w.iter().fold(0, |k, &w| add_mod(k, w % mm));
        for _ in 0..7 {
            k = add_mod(k, k);
        }
        let kp = split(k);
        Self {
            pieces,
            wi: crt.w.iter().map(|&w| split(w)).collect(),
            w: crt.w.iter().map(|&w| split(w).map(|x| x as f64)).collect(),
            neg_k: kp.map(|x| -(x as i64)),
            m: split(mm).map(|x| x as f64),
            inv_m: 1.0 / mm as f64,
        }
    }
}

/// CRT combination and conversion of one block row: for each element j,
/// S'' = sum_l u_l W_l - K (in 40-bit pieces), q = round(S'' / M) and
/// out_j = (S'' - q M) * sa * sb_j. `res` holds the biased residues of modulus l at
/// `l * stride`.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl,avx512ifma")]
unsafe fn crt_row(res: &[u8], stride: usize, tab: &CrtTab, sb: &[f64], sa: f64, out: &mut [f64]) {
    let n = out.len();
    assert!(sb.len() >= n && res.len() >= (tab.wi.len() - 1) * stride + n);
    let mut j = 0;
    while j + 8 * CRT_E <= n {
        let (r, b, o) = unsafe { (res.as_ptr().add(j), sb.as_ptr().add(j), out.as_mut_ptr().add(j)) };
        unsafe {
            match tab.pieces {
                2 => crt8::<2, CRT_E>(r, stride, tab, b, sa, o),
                3 => crt8::<3, CRT_E>(r, stride, tab, b, sa, o),
                _ => crt8::<4, CRT_E>(r, stride, tab, b, sa, o),
            }
        }
        j += 8 * CRT_E;
    }
    while j + 8 <= n {
        let (r, b, o) = unsafe { (res.as_ptr().add(j), sb.as_ptr().add(j), out.as_mut_ptr().add(j)) };
        unsafe {
            match tab.pieces {
                2 => crt8::<2, 1>(r, stride, tab, b, sa, o),
                3 => crt8::<3, 1>(r, stride, tab, b, sa, o),
                _ => crt8::<4, 1>(r, stride, tab, b, sa, o),
            }
        }
        j += 8;
    }
    for j in j..n {
        out[j] = crt1(&res[j..], stride, tab) * sa * sb[j];
    }
}

/// Vectors of 8 elements per `crt8` call: independent accumulator chains, so that
/// the IFMA latency (4 cycles, one step per modulus) does not bound the loop.
const CRT_E: usize = 4;

/// 8 elements with explicit AVX-512, the moduli loop inside so that the piece
/// accumulators stay in registers (LLVM's own vectorization of the earlier
/// u64-limb version shuffled across lanes and ran ~3x slower).
///
/// Per modulus: one zero-extension of 8 bytes (port 5) and one IFMA per piece.
/// The earlier f64 version sign-extended, converted to f64 (`vcvtdq2pd`, two slots)
/// and used one FMA per piece, and normalized the pieces with 64-bit carries.
///
/// The tail stays in f64 and is exact: s_p = S''_p (|s_p| < 2^52) converts
/// exactly, d_p = s_p - q M_p is exact (|q| <= 2^12, M_p < 2^40), and the result
/// C' = sum_p d_p 2^{40p} is evaluated by Horner from the top piece. Each partial
/// sum h_p = (C' - sum_{i<p} d_i 2^{40i}) / 2^{40p} is below |C'| / 2^{40p} + 2^14,
/// so the pieces never cancel: every step is exact while |C'| < 2^53, and above
/// that only the last step rounds (correct rounding) unless |C'| >= 2^93.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl,avx512ifma")]
#[inline]
unsafe fn crt8<const P: usize, const E: usize>(res: *const u8, stride: usize, tab: &CrtTab, sb: *const f64, sa: f64, out: *mut f64) {
    use std::arch::x86_64::*;
    let mut s: [[__m512i; P]; E] = [std::array::from_fn(|p| _mm512_set1_epi64(tab.neg_k[p])); E];
    for (l, wl) in tab.wi.iter().enumerate() {
        for (e, se) in s.iter_mut().enumerate() {
            let u = _mm512_cvtepu8_epi64(unsafe { _mm_loadl_epi64(res.add(l * stride + 8 * e) as *const __m128i) });
            for p in 0..P {
                se[p] = _mm512_madd52lo_epu64(se[p], u, _mm512_set1_epi64(wl[p] as i64));
            }
        }
    }
    let p40 = _mm512_set1_pd((1u64 << PIECE) as f64);
    let magic = _mm512_set1_pd(6755399441055744.0); // 1.5 * 2^52: round to nearest
    for (e, se) in s.iter().enumerate() {
        let sp: [__m512d; P] = std::array::from_fn(|p| _mm512_cvtepi64_pd(se[p]));
        // q = round(S'' / M): the f64 value of S'' is accurate to ~2^-50 of its
        // largest term, below ~2^12 M, far inside the 1/4 margin (|C'| <= M/4).
        let mut sf = sp[P - 1];
        for p in (0..P - 1).rev() {
            sf = _mm512_fmadd_pd(sf, p40, sp[p]);
        }
        let q = _mm512_sub_pd(_mm512_fmadd_pd(sf, _mm512_set1_pd(tab.inv_m), magic), magic);
        let mut c = _mm512_fnmadd_pd(q, _mm512_set1_pd(tab.m[P - 1]), sp[P - 1]);
        for p in (0..P - 1).rev() {
            c = _mm512_fmadd_pd(c, p40, _mm512_fnmadd_pd(q, _mm512_set1_pd(tab.m[p]), sp[p]));
        }
        // (c * sa) * sb like the scalar tail: sa * sb alone can underflow (1e-150 inputs).
        let c = _mm512_mul_pd(c, _mm512_set1_pd(sa));
        unsafe { _mm512_storeu_pd(out.add(8 * e), _mm512_mul_pd(c, _mm512_loadu_pd(sb.add(8 * e)))) };
    }
}

/// Scalar CRT for one element (row tails): exact 128-bit arithmetic on the
/// residues u_l - 128.
fn crt1(res: &[u8], stride: usize, tab: &CrtTab) -> f64 {
    let (mut s, mut big) = (0i128, 0i128);
    for (l, wl) in tab.wi.iter().enumerate() {
        let r = res[l * stride] as i128 - 128;
        // W_l < 2^128 would overflow i128 for N = 16: sum the pieces apart.
        s += r * (wl[0] as i128 | (wl[1] as i128) << PIECE);
        big += r * (wl[2] as i128 | (wl[3] as i128) << PIECE);
    }
    let sf = big as f64 * 2f64.powi(2 * PIECE as i32) + s as f64;
    let q = (sf * tab.inv_m).round_ties_even() as i128;
    // C' = s + big 2^80 - q M, |C'| <= M / 4 < 2^126: exact in wrapping i128
    // arithmetic, then one rounding to f64.
    let mp = |p: usize| tab.m[p] as i128;
    let lo = s - q * (mp(0) | mp(1) << PIECE);
    let hi = big - q * (mp(2) | mp(3) << PIECE);
    hi.wrapping_shl(2 * PIECE).wrapping_add(lo) as f64
}

/// The previous CRT (signed residues, f64 FMAs, 64-bit carries), kept for
/// `bench crt`.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn crt_row_f64(res: &[i8], stride: usize, tab: &CrtTab, sb: &[f64], sa: f64, out: &mut [f64]) {
    let n = out.len() / 8 * 8;
    for j in (0..n).step_by(8) {
        let (r, b, o) = unsafe { (res.as_ptr().add(j), sb.as_ptr().add(j), out.as_mut_ptr().add(j)) };
        unsafe {
            match tab.pieces {
                2 => crt8_f64::<2>(r, stride, tab, b, sa, o),
                3 => crt8_f64::<3>(r, stride, tab, b, sa, o),
                _ => crt8_f64::<4>(r, stride, tab, b, sa, o),
            }
        }
    }
}

#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
#[inline]
unsafe fn crt8_f64<const P: usize>(res: *const i8, stride: usize, tab: &CrtTab, sb: *const f64, sa: f64, out: *mut f64) {
    use std::arch::x86_64::*;
    let mut s = [_mm512_setzero_pd(); P];
    for (l, wl) in tab.w.iter().enumerate() {
        let r = _mm512_cvtepi32_pd(unsafe { _mm256_cvtepi8_epi32(_mm_loadl_epi64(res.add(l * stride) as *const __m128i)) });
        for p in 0..P {
            s[p] = _mm512_fmadd_pd(r, _mm512_set1_pd(wl[p]), s[p]);
        }
    }
    let p40 = _mm512_set1_pd((1u64 << PIECE) as f64);
    let mut sf = s[P - 1];
    for p in (0..P - 1).rev() {
        sf = _mm512_fmadd_pd(sf, p40, s[p]);
    }
    let q = _mm512_roundscale_pd::<{ _MM_FROUND_TO_NEAREST_INT | _MM_FROUND_NO_EXC }>(_mm512_mul_pd(sf, _mm512_set1_pd(tab.inv_m)));
    let mask = _mm512_set1_epi64(PIECE_MASK);
    let mut v = [_mm512_setzero_si512(); P];
    let mut carry = _mm512_setzero_si512();
    for p in 0..P {
        let d = _mm512_add_epi64(_mm512_cvtpd_epi64(_mm512_fnmadd_pd(q, _mm512_set1_pd(tab.m[p]), s[p])), carry);
        if p + 1 < P {
            v[p] = _mm512_and_si512(d, mask);
            carry = _mm512_srai_epi64::<40>(d);
        } else {
            v[p] = d;
        }
    }
    let lo = _mm512_or_si512(v[0], _mm512_slli_epi64::<40>(v[1]));
    let hi = match P {
        2 => _mm512_srai_epi64::<24>(v[1]),
        3 => _mm512_or_si512(_mm512_srli_epi64::<24>(v[1]), _mm512_slli_epi64::<16>(v[2])),
        _ => _mm512_add_epi64(_mm512_or_si512(_mm512_srli_epi64::<24>(v[1]), _mm512_slli_epi64::<16>(v[2])), _mm512_slli_epi64::<56>(v[P - 1])),
    };
    let small = _mm512_cmpeq_epi64_mask(hi, _mm512_srai_epi64::<63>(lo));
    let big = _mm512_fmadd_pd(_mm512_cvtepi64_pd(hi), _mm512_set1_pd(18446744073709551616.0), _mm512_cvtepu64_pd(lo));
    let c = _mm512_mask_blend_pd(small, big, _mm512_cvtepi64_pd(lo));
    // (c * sa) * sb like the scalar tail: sa * sb alone can underflow (1e-150 inputs).
    let c = _mm512_mul_pd(c, _mm512_set1_pd(sa));
    unsafe { _mm512_storeu_pd(out, _mm512_mul_pd(c, _mm512_loadu_pd(sb))) };
}

/// The previous `reduce` (conversion back to int32, `vpmovdb`, xor), kept for
/// `bench reduce`.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn reduce_cvt(acc: &[i32], mc: &ModC, out: &mut [u8]) {
    use std::arch::x86_64::*;
    let (m, inv, r20) = (_mm512_set1_ps(mc.m32), _mm512_set1_ps(mc.inv32), _mm512_set1_ps(mc.r20));
    let magic = _mm512_set1_ps(12582912.0);
    let mask = _mm512_set1_epi32((1 << 20) - 1);
    let bias = _mm_set1_epi8(-128);
    for i in (0..acc.len().min(out.len()) / 16 * 16).step_by(16) {
        unsafe {
            let y = _mm512_loadu_si512(acc.as_ptr().add(i).cast());
            let x = _mm512_fmadd_ps(_mm512_cvtepi32_ps(_mm512_srai_epi32::<20>(y)), r20, _mm512_cvtepi32_ps(_mm512_and_si512(y, mask)));
            let q = _mm512_sub_ps(_mm512_fmadd_ps(x, inv, magic), magic);
            let r = _mm512_cvttps_epi32(_mm512_fnmadd_ps(q, m, x));
            _mm_storeu_si128(out.as_mut_ptr().add(i).cast(), _mm_xor_si128(_mm512_cvtepi32_epi8(r), bias));
        }
    }
}

/// Micro-benchmark helper: ns per int32 value of the reduce step over `rows` x
/// `cols` values (cols a multiple of 32), `variant` 0: previous version, 1:
/// `reduce` (bits of the f32 result), 2: `reduce_block` per 32-column block.
#[doc(hidden)]
pub fn bench_reduce(rows: usize, cols: usize, variant: usize) -> f64 {
    let mc = ModC::new(251);
    let acc: Vec<i32> = (0..rows * cols).map(|i| (i as i32).wrapping_mul(-1640531535) >> 4).collect();
    let mut out = vec![0u8; rows * cols];
    let reps = (1 << 22) / (rows * cols);
    let mut best = f64::INFINITY;
    for _ in 0..7 {
        let t = Instant::now();
        for _ in 0..reps {
            unsafe {
                match variant {
                    0 => reduce_cvt(&acc, &mc, &mut out),
                    1 => reduce(&acc, &mc, &mut out, false),
                    _ => {
                        for cb in 0..cols / 32 {
                            reduce_block(acc.as_ptr().add(cb * 32), cols, out.as_mut_ptr().add(cb * 32), cols, rows, &mc, false)
                        }
                    }
                }
            }
            std::hint::black_box(&mut out);
        }
        best = best.min(t.elapsed().as_secs_f64());
    }
    best * 1e9 / (reps * rows * cols) as f64
}

/// Micro-benchmark helper: ns per element of the CRT combination (`crt_row`, or
/// with `old` the previous f64 version) over `rows` rows of `cols` elements, with
/// `nm` moduli.
#[doc(hidden)]
pub fn bench_crt(nm: usize, rows: usize, cols: usize, old: bool) -> f64 {
    let tab = CrtTab::new(&Crt::new(nm));
    let len = rows * cols;
    let stride = len + 256;
    let res: Vec<u8> = (0..nm * stride).map(|i| (i * 2654435761 % 251) as u8).collect();
    let sb = vec![1.0; cols];
    let mut out = vec![0.0; cols];
    let mut best = f64::INFINITY;
    for _ in 0..20 {
        let t = Instant::now();
        for r in 0..rows {
            unsafe {
                if old {
                    crt_row_f64(std::slice::from_raw_parts(res[r * cols..].as_ptr().cast(), res.len() - r * cols), stride, &tab, &sb, 1.0, &mut out)
                } else {
                    crt_row(&res[r * cols..], stride, &tab, &sb, 1.0, &mut out)
                }
            };
            std::hint::black_box(&mut out);
        }
        best = best.min(t.elapsed().as_secs_f64());
    }
    best * 1e9 / len as f64
}

/// Micro-benchmark helper: ns per element of the CRT combination plus the write
/// to column-major C (`ldc`), `crt_rows` rows buffered per write; `rows` x `cols`
/// elements per block, `blocks` blocks down C (as consecutive row blocks); C starts
/// `off` elements past a 64-byte boundary.
#[doc(hidden)]
#[allow(clippy::too_many_arguments)]
pub fn bench_crt_store(nm: usize, rows: usize, cols: usize, blocks: usize, crt_rows: usize, nt: bool, write: bool, off: usize) -> f64 {
    let tab = CrtTab::new(&Crt::new(nm));
    let len = rows * cols;
    let stride = len + 256;
    let res: Vec<u8> = (0..nm * stride).map(|i| (i * 2654435761 % 251) as u8).collect();
    let sb = vec![1.0; cols];
    let ldc = rows * blocks;
    let mut c = crate::amx::Aligned::<f64>::zeroed(ldc * cols + off);
    let mut out_rows = vec![0.0; crt_rows * cols];
    let mut carry = vec![0.0; 8 * cols];
    let mut best = f64::INFINITY;
    for _ in 0..5 {
        let t = Instant::now();
        for blk in 0..blocks {
            for il0 in (0..rows).step_by(crt_rows) {
                let nr = crt_rows.min(rows - il0);
                for r in 0..nr {
                    unsafe { crt_row(&res[(il0 + r) * cols..], stride, &tab, &sb, 1.0, &mut out_rows[r * cols..][..cols]) };
                }
                if write {
                    let run = nt.then_some(StoreRun { first: il0 == 0, last: il0 + nr == rows, carry: carry.as_mut_ptr() });
                    unsafe { store_cols(&out_rows, cols, nr, cols, c.as_mut_ptr().add(off + blk * rows + il0), ldc, run) };
                } else {
                    std::hint::black_box(&mut out_rows);
                }
            }
        }
        best = best.min(t.elapsed().as_secs_f64());
    }
    std::hint::black_box(&c);
    best * 1e9 / (len * blocks) as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn residues_are_exact_up_to_2_62() {
        if !(std::is_x86_feature_detected!("avx512f") && std::is_x86_feature_detected!("avx512vnni")) {
            return;
        }
        let p62 = 2f64.powi(62);
        let mut x: Vec<f64> = vec![p62, -p62, p62 - 1024.0, -p62 + 1024.0, 0.0, 1.0, -1.0, 127.0, -128.0, 255.0, -256.0, 2f64.powi(32), -2f64.powi(32) - 1.0];
        let mut s = 0x243f6a8885a308d3u64;
        while x.len() < 2048 {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            let e = (s % 63) as i32;
            x.push(((s >> 11) as f64 / 2f64.powi(53) - 0.5) * 2f64.powi(e + 1));
        }
        let scale = [1.0f64; 32];
        let (mut lo, mut hi) = (vec![0u32; 2048], vec![0u32; 2048]);
        let (mut lo2, mut hi2) = (vec![0u32; 2048], vec![0u32; 2048]);
        unsafe {
            split_u(&x, &mut lo, &mut hi);
            split_u_rows(&x, &scale, &mut lo2, &mut hi2);
        }
        assert_eq!((&lo, &hi), (&lo2, &hi2));
        for &m in &Crt::new(MAX_MODULI).m {
            let mc = ModC::new(m);
            let mut out = vec![0i8; 2048];
            unsafe { residues(&lo, &hi, &mc, &mut out) };
            for (i, &v) in x.iter().enumerate() {
                let want = v.trunc() as i128;
                let r = out[i] as i128;
                assert_eq!((r - want).rem_euclid(m as i128), 0, "m={m} x={v}");
                assert!(r.abs() <= m as i128 / 2, "m={m} r={r}");
            }
        }
    }

    #[test]
    fn store_cols_transposes_at_any_alignment() {
        if !std::is_x86_feature_detected!("avx512f") {
            return;
        }
        // Rows and columns with tails, column strides of every residue mod 8 and
        // start offsets 0..8: every value lands once, nothing outside is touched.
        for (nr, cols) in [(64, 24), (37, 19), (8, 8), (5, 3)] {
            let buf: Vec<f64> = (0..nr * cols).map(|i| i as f64 + 0.5).collect();
            for ldc in nr + 1..nr + 9 {
                for off in 0..8 {
                    for nt in [false, true] {
                        let mut c = crate::amx::Aligned::<f64>::zeroed(off + ldc * cols + 8);
                        c.fill(-1.0);
                        // In non-temporal mode, as runs of 16 rows (the last one shorter).
                        let mut carry = vec![0.0; 8 * cols];
                        for r0 in (0..nr).step_by(if nt { 16 } else { nr }) {
                            let rn = (nr - r0).min(if nt { 16 } else { nr });
                            let run = nt.then_some(StoreRun { first: r0 == 0, last: r0 + rn == nr, carry: carry.as_mut_ptr() });
                            unsafe { store_cols(&buf[r0 * cols..], cols, rn, cols, c.as_mut_ptr().add(off + r0), ldc, run) };
                        }
                        for (i, &v) in c.iter().enumerate() {
                            let want = if i >= off && (i - off) % ldc < nr && (i - off) / ldc < cols {
                                let (r, j) = ((i - off) % ldc, (i - off) / ldc);
                                buf[r * cols + j]
                            } else {
                                -1.0
                            };
                            assert_eq!(v, want, "nr {nr} cols {cols} ldc {ldc} off {off} nt {nt} at {i}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn crt_is_exact() {
        if !(std::is_x86_feature_detected!("avx512dq") && std::is_x86_feature_detected!("avx512ifma")) {
            return;
        }
        // Integers C' with |C'| <= M/4, from tiny to the bound: the vector path
        // (`crt8`) returns C' rounded once to f64 for |C'| < 2^93 (exactly for
        // |C'| < 2^53) and within 1 ulp above; the scalar tail (`crt1`) always
        // rounds once. Residues as `reduce` stores them, with both signs of r = 128
        // for m = 256.
        let mut seed = 0x9e3779b97f4a7c15u64;
        let mut rnd = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        for nm in [8, 12, 14, 16] {
            let crt = Crt::new(nm);
            let tab = CrtTab::new(&crt);
            let quarter = (crt.big_m / 4) as i128;
            let cols = 8 * 7 + 3;
            for round in 0..40 {
                let vals: Vec<i128> = (0..cols)
                    .map(|j| {
                        let bits = 1 + (rnd() % 127) as u32;
                        let mag = ((rnd() as u128) << 64 | rnd() as u128) >> (128 - bits);
                        let v = match (round + j) % 7 {
                            0 => 0,
                            1 => 1,
                            2 => (1 << 53) - 1,
                            3 => quarter,
                            _ => (mag as i128).min(quarter),
                        };
                        if rnd() % 2 == 0 { -v } else { v }
                    })
                    .collect();
                let mut res = vec![0u8; nm * cols];
                for (l, &m) in crt.m.iter().enumerate() {
                    for (j, &v) in vals.iter().enumerate() {
                        let mut r = v.rem_euclid(m as i128);
                        if 2 * r > m as i128 || (2 * r == m as i128 && rnd() % 2 == 0) {
                            r -= m as i128;
                        }
                        res[l * cols + j] = (r as i8 as u8) ^ 0x80;
                    }
                }
                let (sb, mut out) = (vec![1.0; cols], vec![0.0; cols]);
                unsafe { crt_row(&res, cols, &tab, &sb, 1.0, &mut out) };
                for (j, (&v, &o)) in vals.iter().zip(&out).enumerate() {
                    if v.unsigned_abs() < 1 << 93 || j >= cols / 8 * 8 {
                        assert_eq!(o, v as f64, "N={nm} element {j}: {v}");
                    } else {
                        // Two roundings in the Horner steps: within 1 ulp.
                        let w = v as f64;
                        assert!((o - w).abs() <= w.abs() * f64::EPSILON, "N={nm} element {j}: {v} -> {o}");
                    }
                }
            }
        }
    }

    #[test]
    fn reduce_block_matches_reduce() {
        if !(std::is_x86_feature_detected!("avx512bw") && std::is_x86_feature_detected!("avx512vbmi")) {
            return;
        }
        // 3 blocks of 32 columns in rows of 100 (stride), 7 rows, with and without add.
        let (rows, ld) = (7, 100);
        let acc: Vec<i32> = (0..rows * ld).map(|i| (i as i32).wrapping_mul(-1640531535)).collect();
        for &m in &Crt::new(MAX_MODULI).m {
            let mc = ModC::new(m);
            let prev: Vec<u8> = (0..rows * ld).map(|i| (i * 37 % 251) as u8).collect();
            for add in [false, true] {
                let (mut want, mut got) = (prev.clone(), prev.clone());
                for r in 0..rows {
                    unsafe { reduce(&acc[r * ld..][..96], &mc, &mut want[r * ld..][..96], add) };
                }
                for cb in 0..3 {
                    unsafe { reduce_block(acc.as_ptr().add(cb * 32), ld, got.as_mut_ptr().add(cb * 32), ld, rows, &mc, add) };
                }
                assert_eq!(want, got, "m={m} add={add}");
            }
        }
    }

    #[test]
    fn reduce_is_exact_over_i32() {
        if !(std::is_x86_feature_detected!("avx512f") && std::is_x86_feature_detected!("avx512bw")) {
            return;
        }
        let mut x = 0x243f6a8885a308d3u64;
        let mut acc: Vec<i32> = vec![i32::MIN, i32::MAX, i32::MIN + 1, -1, 0, 1, (1 << 20) - 1, -(1 << 20), 128, -128, 255, -255];
        while acc.len() < 4096 + 7 {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            // Mix full-range values with small ones (near the half-integer cases).
            acc.push(if acc.len().is_multiple_of(2) { x as i32 } else { (x as i32) >> 20 });
        }
        for &m in &Crt::new(MAX_MODULI).m {
            let mc = ModC::new(m);
            let half = m as i64 / 2;
            let prev: Vec<i8> = acc.iter().map(|&y| (y as i64).rem_euclid(m as i64).min(127) as i8 - 60).collect();
            for add in [false, true] {
                // Stored with the bias of 128 (see `reduce`).
                let mut out: Vec<u8> = prev.iter().map(|&r| (r as u8) ^ 0x80).collect();
                unsafe { reduce(&acc, &mc, &mut out, add) };
                for i in 0..acc.len() {
                    let want = acc[i] as i64 + if add { prev[i] as i64 } else { 0 };
                    let r = (out[i] ^ 0x80) as i8 as i64;
                    assert_eq!((r - want).rem_euclid(m as i64), 0, "m={m} y={} add={add}", acc[i]);
                    assert!(r.abs() <= half, "m={m} r={r}");
                }
            }
        }
    }
}

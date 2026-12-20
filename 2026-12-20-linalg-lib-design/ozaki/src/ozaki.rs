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
}

impl Default for Config {
    fn default() -> Self {
        Self { moduli: 14, threads: 1, mb: 2048, nb: 512, kc: 512, b_bytes: 1 << 20 }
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
    /// squares; None for a zero line). The automatic path computes them for its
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
        assert!(std::is_x86_feature_detected!("avx512vnni"), "AVX512-VNNI not available");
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
                                None => norm_exp(nrm[i]),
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
                                None => norm_exp(nrm[i]),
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
                                None => norm_exp(sum_sq(col)),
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
        let max_cp = (cfg.nb / 32).max(1);
        let fit = cfg.b_bytes / (kt * 2048); // column pairs whose whole-k panels fit
        let ncp_blk = fit.clamp(8.min(max_cp), max_cp);
        // k-steps per outer k block (all of k unless the B block would not fit).
        let ko = if ncp_blk * kt * 2048 <= cfg.b_bytes { kt } else { (cfg.b_bytes / (ncp_blk * 2048) / kct * kct).max(kct) };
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
        let per_thread = on_threads(threads, || {
            amx::configure();
            let bn = ncp_blk * 32;
            let mut acc = amx::Aligned::<i32>::zeroed(32 * bn);
            // Residues (Y_l mod m_l) of every modulus for the block, 1 byte each:
            // the CRT combination runs once per block, after the last modulus.
            // Per-modulus stride padded by 256 bytes: with a power-of-two stride the 14-16
            // residue streams of `crt_row` all map to one L1 set (12 ways).
            let mut res = vec![0i8; nm * (mbp * 32 * bn + 256)];
            let mut out_rows = vec![0.0f64; 8 * bn];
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
                                for cpl in 0..ncp {
                                    unsafe {
                                        amx::kernel_pf(
                                            aptr,
                                            bmod[((cp0 + cpl) * kt + k0) * 2048..].as_ptr(),
                                            kc,
                                            acc.as_mut_ptr().add(cpl * 32),
                                            ldacc * 4,
                                            k0 > o0,
                                            nxt.wrapping_add((cpl * kc * 256) % (kc * 2048)),
                                        )
                                    };
                                }
                            }
                            let t1 = Instant::now();
                            let out = &mut res[mi * rstride + rpl * 32 * ldacc..][..32 * ldacc];
                            unsafe { reduce(&acc[..32 * ldacc], mc, out, o0 > 0) };
                            tg += (t1 - t0).as_secs_f64();
                            tf += t1.elapsed().as_secs_f64();
                        }
                    }
                }
                // CRT combination and conversion, one block row at a time; 8 rows are
                // buffered so that every write to (column-major) C fills a cache line.
                // Writing row by row put the whole row into one L1 set when ldc*8 is a
                // multiple of 4 KiB.
                let t2 = Instant::now();
                let cols = ldacc.min(n - cp0 * 32);
                let rows = (nrp * 32).min(m - rp0 * 32);
                for il0 in (0..rows).step_by(8) {
                    let nr = 8.min(rows - il0);
                    for r in 0..nr {
                        let il = il0 + r;
                        unsafe {
                            crt_row(&res[il * ldacc..], rstride, &tab, &sb[cp0 * 32..][..cols], sa[rp0 * 32 + il], &mut out_rows[r * bn..][..cols])
                        };
                    }
                    let i0 = rp0 * 32 + il0;
                    for jl in 0..cols {
                        let dst = unsafe { cptr.get().add(i0 + (cp0 * 32 + jl) * ldc) };
                        for r in 0..nr {
                            unsafe { *dst.add(r) = out_rows[r * bn + jl] };
                        }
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

/// out = symmetric residue of Y mod m as i8 (see `sym_mod`); with `add`, of
/// Y + out (a partial sum over a further k block: residues add).
///
/// In f32, 16 lanes (twice the f64 width): y = hi 2^20 + lo with |hi| <= 2^11
/// and 0 <= lo < 2^20, so x = hi r20 + lo (+ out) is an integer below 2^20.3
/// in magnitude, exact in f32 and congruent to Y. The computed x / m is off by
/// at most |x/m| 2^-24 < 2^-3.7 / m, less than the 1/(2m) distance of x / m
/// from a half-integer for odd m (for m = 256, 1/m and the product are exact).
/// The rounding is fma(x, 1/m, M) - M with M = 1.5 * 2^23 (see `residues`).
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn reduce(acc: &[i32], mc: &ModC, out: &mut [i8], add: bool) {
    use std::arch::x86_64::*;
    let n = acc.len().min(out.len());
    let (m, inv, r20) = (_mm512_set1_ps(mc.m32), _mm512_set1_ps(mc.inv32), _mm512_set1_ps(mc.r20));
    let magic = _mm512_set1_ps(12582912.0); // 1.5 * 2^23
    let mask = _mm512_set1_epi32((1 << 20) - 1);
    let mut i = 0;
    while i + 16 <= n {
        unsafe {
            let y = _mm512_loadu_si512(acc.as_ptr().add(i).cast());
            let hi = _mm512_cvtepi32_ps(_mm512_srai_epi32::<20>(y));
            let lo = _mm512_cvtepi32_ps(_mm512_and_si512(y, mask));
            let mut x = _mm512_fmadd_ps(hi, r20, lo);
            if add {
                let prev = _mm_loadu_si128(out.as_ptr().add(i).cast());
                x = _mm512_add_ps(x, _mm512_cvtepi32_ps(_mm512_cvtepi8_epi32(prev)));
            }
            let q = _mm512_sub_ps(_mm512_fmadd_ps(x, inv, magic), magic);
            let r = _mm512_cvttps_epi32(_mm512_fnmadd_ps(q, m, x));
            _mm_storeu_si128(out.as_mut_ptr().add(i).cast(), _mm512_cvtepi32_epi8(r));
        }
        i += 16;
    }
    for (o, &y) in out[i..n].iter_mut().zip(&acc[i..n]) {
        let x = y as f64 + if add { *o as f64 } else { 0.0 };
        *o = unsafe { sym_mod(x, mc).to_int_unchecked::<i32>() } as i8;
    }
}

const PIECE: u32 = 40;
const PIECE_MASK: i64 = (1 << PIECE) - 1;

/// CRT constants split into 40-bit pieces, so that sum_l r_l W_l accumulates
/// exactly in f64 with FMAs: |r_l| <= 128 and a piece < 2^40 give products below
/// 2^47, and 16 of them stay below 2^51 < 2^53.
struct CrtTab {
    /// Number of pieces in use: ceil(log2 M / 40), 2..=4.
    pieces: usize,
    w: Vec<[f64; 4]>,
    m: [f64; 4],
    inv_m: f64,
}

impl CrtTab {
    fn new(crt: &Crt) -> Self {
        let split = |x: u128| std::array::from_fn(|p| ((x >> (PIECE * p as u32)) as u64 & PIECE_MASK as u64) as f64);
        let pieces = (128 - crt.big_m.leading_zeros()).div_ceil(PIECE).clamp(2, 4) as usize;
        Self { pieces, w: crt.w.iter().map(|&w| split(w)).collect(), m: split(crt.big_m), inv_m: 1.0 / crt.big_m as f64 }
    }
}

/// CRT combination and conversion of one block row: for each element j,
/// S = sum_l r_l W_l (in 40-bit pieces), q = round(S / M) and
/// out_j = (S - q M) * sa * sb_j. `res` holds the residues of modulus l at `l * stride`.
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
unsafe fn crt_row(res: &[i8], stride: usize, tab: &CrtTab, sb: &[f64], sa: f64, out: &mut [f64]) {
    let n = out.len();
    assert!(sb.len() >= n && res.len() >= (tab.w.len() - 1) * stride + n);
    let mut j = 0;
    while j + 8 <= n {
        let (r, b, o) = unsafe { (res.as_ptr().add(j), sb.as_ptr().add(j), out.as_mut_ptr().add(j)) };
        unsafe {
            match tab.pieces {
                2 => crt8::<2>(r, stride, tab, b, sa, o),
                3 => crt8::<3>(r, stride, tab, b, sa, o),
                _ => crt8::<4>(r, stride, tab, b, sa, o),
            }
        }
        j += 8;
    }
    for j in j..n {
        out[j] = crt1(&res[j..], stride, tab) * sa * sb[j];
    }
}

/// 8 elements with explicit AVX-512, the moduli loop inside so that the piece
/// accumulators stay in registers (LLVM's own vectorization of the earlier
/// u64-limb version shuffled across lanes and ran ~3x slower).
#[target_feature(enable = "avx512f,avx512dq,avx512bw,avx512vl")]
#[inline]
unsafe fn crt8<const P: usize>(res: *const i8, stride: usize, tab: &CrtTab, sb: *const f64, sa: f64, out: *mut f64) {
    use std::arch::x86_64::*;
    let mut s = [_mm512_setzero_pd(); P];
    for (l, wl) in tab.w.iter().enumerate() {
        let r = _mm512_cvtepi32_pd(unsafe { _mm256_cvtepi8_epi32(_mm_loadl_epi64(res.add(l * stride) as *const __m128i)) });
        for p in 0..P {
            s[p] = _mm512_fmadd_pd(r, _mm512_set1_pd(wl[p]), s[p]);
        }
    }
    // q = round(S / M). The f64 value of S = sum_p s_p 2^{40p} is accurate to ~2^-50
    // of the largest term, and every term is below ~2^12 M, so S / M is within
    // ~2^-38 of its true value, far inside the 1/4 margin (|C'| <= M/4).
    let p40 = _mm512_set1_pd((1u64 << PIECE) as f64);
    let mut sf = s[P - 1];
    for p in (0..P - 1).rev() {
        sf = _mm512_fmadd_pd(sf, p40, s[p]);
    }
    let q = _mm512_roundscale_pd::<{ _MM_FROUND_TO_NEAREST_INT | _MM_FROUND_NO_EXC }>(_mm512_mul_pd(sf, _mm512_set1_pd(tab.inv_m)));
    // d_p = s_p - q M_p: exact (|q| < 2^12, M_p < 2^40), then carries in i64.
    let mask = _mm512_set1_epi64(PIECE_MASK);
    let mut v = [_mm512_setzero_si512(); P];
    let mut carry = _mm512_setzero_si512();
    for p in 0..P {
        let d = _mm512_add_epi64(_mm512_cvtpd_epi64(_mm512_fnmadd_pd(q, _mm512_set1_pd(tab.m[p]), s[p])), carry);
        if p + 1 < P {
            v[p] = _mm512_and_si512(d, mask);
            carry = _mm512_srai_epi64::<40>(d);
        } else {
            v[p] = d; // top piece keeps the sign
        }
    }
    // C' = sum_p v_p 2^{40p}, |C'| < 2^126: lo = C' mod 2^64, hi = C' >> 64.
    let lo = _mm512_or_si512(v[0], _mm512_slli_epi64::<40>(v[1]));
    let hi = match P {
        2 => _mm512_srai_epi64::<24>(v[1]),
        3 => _mm512_or_si512(_mm512_srli_epi64::<24>(v[1]), _mm512_slli_epi64::<16>(v[2])),
        _ => _mm512_add_epi64(_mm512_or_si512(_mm512_srli_epi64::<24>(v[1]), _mm512_slli_epi64::<16>(v[2])), _mm512_slli_epi64::<56>(v[P - 1])),
    };
    // If C' fits in i64 (hi is the sign extension of lo), convert it directly:
    // hi * 2^64 + lo would cancel catastrophically. Otherwise |C'| >= 2^63 and
    // rounding lo first costs at most 2^-52 relative.
    let small = _mm512_cmpeq_epi64_mask(hi, _mm512_srai_epi64::<63>(lo));
    let big = _mm512_fmadd_pd(_mm512_cvtepi64_pd(hi), _mm512_set1_pd(18446744073709551616.0), _mm512_cvtepu64_pd(lo));
    let c = _mm512_mask_blend_pd(small, big, _mm512_cvtepi64_pd(lo));
    let scale = _mm512_mul_pd(_mm512_set1_pd(sa), unsafe { _mm512_loadu_pd(sb) });
    unsafe { _mm512_storeu_pd(out, _mm512_mul_pd(c, scale)) };
}

/// Scalar CRT for one element (row tails): exact 128-bit arithmetic.
fn crt1(res: &[i8], stride: usize, tab: &CrtTab) -> f64 {
    let mut s = [0.0f64; 4];
    for (l, wl) in tab.w.iter().enumerate() {
        let r = res[l * stride] as f64;
        for p in 0..4 {
            s[p] = r.mul_add(wl[p], s[p]);
        }
    }
    let sf = s.iter().rev().fold(0.0, |acc, &x| acc * (1u64 << PIECE) as f64 + x);
    let q = (sf * tab.inv_m).round_ties_even();
    let mut c: i128 = 0;
    for p in 0..4 {
        c += ((s[p] - q * tab.m[p]) as i128) << (PIECE as usize * p);
    }
    c as f64
}

/// Micro-benchmark helper: ns per element of the CRT combination (`crt_row`)
/// over `rows` rows of `cols` elements, with `nm` moduli.
#[doc(hidden)]
pub fn bench_crt(nm: usize, rows: usize, cols: usize, pad: bool) -> f64 {
    let tab = CrtTab::new(&Crt::new(nm));
    let len = rows * cols;
    let stride = len + if pad { 256 } else { 0 };
    let res: Vec<i8> = (0..nm * stride).map(|i| (i * 2654435761 % 251) as i8).collect();
    let sb = vec![1.0; cols];
    let mut out = vec![0.0; cols];
    let mut best = f64::INFINITY;
    for _ in 0..20 {
        let t = Instant::now();
        for r in 0..rows {
            unsafe { crt_row(&res[r * cols..], stride, &tab, &sb, 1.0, &mut out) };
            std::hint::black_box(&mut out);
        }
        best = best.min(t.elapsed().as_secs_f64());
    }
    best * 1e9 / len as f64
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
                let mut out = prev.clone();
                unsafe { reduce(&acc, &mc, &mut out, add) };
                for i in 0..acc.len() {
                    let want = acc[i] as i64 + if add { prev[i] as i64 } else { 0 };
                    let r = out[i] as i64;
                    assert_eq!((r - want).rem_euclid(m as i64), 0, "m={m} y={} add={add}", acc[i]);
                    assert!(r.abs() <= half, "m={m} r={r}");
                }
            }
        }
    }
}

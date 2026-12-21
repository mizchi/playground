//! Micro-kernels: C[0..mr, 0..nr] = alpha * Apanel * Bpanel + beta * C.
//!
//! All SIMD kernels are instantiated from one const-generic template per ISA
//! (`MV` = number of vector registers along M, `NR` = columns), so a new tile
//! shape is one line in `KERNELS`. This is the "generate, don't hand-write"
//! idea from the survey, in its simplest form.

/// `k`: depth, `a`: packed A micro-panel (mr*k), `b`: packed B micro-panel (k*nr),
/// `c`: C tile with element (i, j) at `c + i*rsc + j*csc`.
/// If `beta == 0`, C is not read.
pub type KernelFn = unsafe fn(k: usize, alpha: f64, a: *const f64, b: *const f64, beta: f64, c: *mut f64, rsc: usize, csc: usize);

/// Only the descriptors in `KERNELS` exist: `f` is trusted to write exactly an
/// `mr x nr` tile, so a descriptor with other `mr`/`nr` must not be constructible
/// from safe code (the private `sealed` field prevents struct literals and
/// `..*kd` updates outside this crate).
pub struct KernelDesc {
    pub name: &'static str,
    pub mr: usize,
    pub nr: usize,
    pub f: KernelFn,
    pub available: fn() -> bool,
    /// Default blocking (mc, kc, nc) for this kernel, tuned on the dev machine.
    pub blocking: (usize, usize, usize),
    #[allow(dead_code)] // only its privacy matters
    sealed: Sealed,
}

struct Sealed;

pub const MAX_MR: usize = 32;

/// Packing-free small-GEMM kernel (see `x86::avx512_direct`): computes a
/// `rows x NR` tile, `rows <= 8*MV`.
pub type DirectFn = unsafe fn(k: usize, alpha: f64, a: *const f64, lda: usize, b: *const f64, rsb: usize, csb: usize, beta: f64, c: *mut f64, ldc: usize, rows: usize);

/// Direct kernels indexed by [MV-1][NR-1], MV in 1..=3 (8..24 rows), NR in 1..=8.
#[cfg(target_arch = "x86_64")]
pub fn direct_table() -> Option<&'static [[DirectFn; 8]; 3]> {
    macro_rules! row {
        ($mv:literal) => {
            [
                x86::avx512_direct::<$mv, 1>,
                x86::avx512_direct::<$mv, 2>,
                x86::avx512_direct::<$mv, 3>,
                x86::avx512_direct::<$mv, 4>,
                x86::avx512_direct::<$mv, 5>,
                x86::avx512_direct::<$mv, 6>,
                x86::avx512_direct::<$mv, 7>,
                x86::avx512_direct::<$mv, 8>,
            ]
        };
    }
    static TABLE: [[DirectFn; 8]; 3] = [row!(1), row!(2), row!(3)];
    has_avx512().then_some(&TABLE)
}

#[cfg(not(target_arch = "x86_64"))]
pub fn direct_table() -> Option<&'static [[DirectFn; 8]; 3]> {
    None
}
pub const MAX_NR: usize = 16;

fn always() -> bool {
    true
}

#[cfg(target_arch = "x86_64")]
fn has_avx2() -> bool {
    is_x86_feature_detected!("avx2") && is_x86_feature_detected!("fma")
}

#[cfg(target_arch = "x86_64")]
fn has_avx512() -> bool {
    is_x86_feature_detected!("avx512f")
}

/// All kernels, best first. `best()` returns the first available one.
pub static KERNELS: &[KernelDesc] = &[
    #[cfg(target_arch = "x86_64")]
    KernelDesc { name: "avx512_24x8", mr: 24, nr: 8, f: x86::avx512::<3, 8>, available: has_avx512, blocking: (192, 256, 4096), sealed: Sealed },
    #[cfg(target_arch = "x86_64")]
    KernelDesc { name: "avx512_16x14", mr: 16, nr: 14, f: x86::avx512::<2, 14>, available: has_avx512, blocking: (192, 256, 4032), sealed: Sealed },
    #[cfg(target_arch = "x86_64")]
    KernelDesc { name: "avx512_32x6", mr: 32, nr: 6, f: x86::avx512::<4, 6>, available: has_avx512, blocking: (192, 256, 4092), sealed: Sealed },
    #[cfg(target_arch = "x86_64")]
    KernelDesc { name: "avx512_8x8", mr: 8, nr: 8, f: x86::avx512::<1, 8>, available: has_avx512, blocking: (192, 256, 4096), sealed: Sealed },
    #[cfg(target_arch = "x86_64")]
    KernelDesc { name: "avx2_8x6", mr: 8, nr: 6, f: x86::avx2::<2, 6>, available: has_avx2, blocking: (96, 256, 4092), sealed: Sealed },
    KernelDesc { name: "generic_8x4", mr: 8, nr: 4, f: generic::<8, 4>, available: always, blocking: (96, 256, 4096), sealed: Sealed },
];

pub fn best() -> &'static KernelDesc {
    KERNELS.iter().find(|k| (k.available)()).unwrap()
}

pub fn by_name(name: &str) -> Option<&'static KernelDesc> {
    KERNELS.iter().find(|k| k.name == name && (k.available)())
}

/// Portable scalar kernel (relies on auto-vectorization for the baseline target).
unsafe fn generic<const MR: usize, const NR: usize>(k: usize, alpha: f64, a: *const f64, b: *const f64, beta: f64, c: *mut f64, rsc: usize, csc: usize) {
    unsafe {
        let mut acc = [[0.0f64; MR]; NR];
        for p in 0..k {
            let ap = a.add(p * MR);
            let bp = b.add(p * NR);
            for j in 0..NR {
                let bj = *bp.add(j);
                for i in 0..MR {
                    acc[j][i] += *ap.add(i) * bj;
                }
            }
        }
        for j in 0..NR {
            for i in 0..MR {
                let cij = c.add(i * rsc + j * csc);
                *cij = if beta == 0.0 { alpha * acc[j][i] } else { alpha * acc[j][i] + beta * *cij };
            }
        }
    }
}

#[cfg(target_arch = "x86_64")]
mod x86 {
    use std::arch::x86_64::*;

    const PREFETCH_C: bool = option_env!("DGEMM_NO_PREFETCH_C").is_none();

    /// Software prefetch distance for the packed A micro-panel, in k-steps (0 = off).
    const PF_A: usize = match option_env!("DGEMM_PF_A") {
        Some(s) => parse(s),
        None => 0,
    };
    const fn parse(s: &str) -> usize {
        let b = s.as_bytes();
        let mut i = 0;
        let mut v = 0;
        while i < b.len() {
            v = v * 10 + (b[i] - b'0') as usize;
            i += 1;
        }
        v
    }

    /// AVX-512 kernel: MR = 8*MV rows, NR columns, MV*NR zmm accumulators.
    #[target_feature(enable = "avx512f")]
    pub unsafe fn avx512<const MV: usize, const NR: usize>(k: usize, alpha: f64, a: *const f64, b: *const f64, beta: f64, c: *mut f64, rsc: usize, csc: usize) {
        unsafe {
            // C columns are ld*8 bytes apart (often a different page each): start
            // pulling the tile in now so the stores after the k-loop do not stall.
            if rsc == 1 && PREFETCH_C {
                for j in 0..NR {
                    for i in 0..MV {
                        _mm_prefetch::<_MM_HINT_T0>(c.add(j * csc + 8 * i) as *const i8);
                    }
                }
            }
            let mut acc = [[_mm512_setzero_pd(); MV]; NR];
            let mut a = a;
            let mut b = b;
            for _ in 0..k {
                if PF_A > 0 {
                    for i in 0..MV {
                        // wrapping_add: a prefetch hint may point past the packed buffer.
                        _mm_prefetch::<_MM_HINT_T0>(a.wrapping_add(PF_A * 8 * MV + 8 * i) as *const i8);
                    }
                }
                let mut av = [_mm512_setzero_pd(); MV];
                for i in 0..MV {
                    av[i] = _mm512_loadu_pd(a.add(8 * i));
                }
                for j in 0..NR {
                    let bj = _mm512_set1_pd(*b.add(j));
                    for i in 0..MV {
                        acc[j][i] = _mm512_fmadd_pd(av[i], bj, acc[j][i]);
                    }
                }
                a = a.add(8 * MV);
                b = b.add(NR);
            }
            let va = _mm512_set1_pd(alpha);
            let vb = _mm512_set1_pd(beta);
            if rsc == 1 {
                for j in 0..NR {
                    let cj = c.add(j * csc);
                    for i in 0..MV {
                        let p = cj.add(8 * i);
                        let r = if beta == 0.0 {
                            _mm512_mul_pd(acc[j][i], va)
                        } else {
                            _mm512_fmadd_pd(_mm512_loadu_pd(p), vb, _mm512_mul_pd(acc[j][i], va))
                        };
                        _mm512_storeu_pd(p, r);
                    }
                }
            } else {
                let mut t = [0.0f64; 8];
                for j in 0..NR {
                    for i in 0..MV {
                        _mm512_storeu_pd(t.as_mut_ptr(), _mm512_mul_pd(acc[j][i], va));
                        for l in 0..8 {
                            let p = c.add((8 * i + l) * rsc + j * csc);
                            *p = if beta == 0.0 { t[l] } else { t[l] + beta * *p };
                        }
                    }
                }
            }
        }
    }

    /// AVX2 + FMA kernel: MR = 4*MV rows.
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn avx2<const MV: usize, const NR: usize>(k: usize, alpha: f64, a: *const f64, b: *const f64, beta: f64, c: *mut f64, rsc: usize, csc: usize) {
        unsafe {
            let mut acc = [[_mm256_setzero_pd(); MV]; NR];
            let mut a = a;
            let mut b = b;
            for _ in 0..k {
                let mut av = [_mm256_setzero_pd(); MV];
                for i in 0..MV {
                    av[i] = _mm256_loadu_pd(a.add(4 * i));
                }
                for j in 0..NR {
                    let bj = _mm256_broadcast_sd(&*b.add(j));
                    for i in 0..MV {
                        acc[j][i] = _mm256_fmadd_pd(av[i], bj, acc[j][i]);
                    }
                }
                a = a.add(4 * MV);
                b = b.add(NR);
            }
            let va = _mm256_set1_pd(alpha);
            let vb = _mm256_set1_pd(beta);
            if rsc == 1 {
                for j in 0..NR {
                    let cj = c.add(j * csc);
                    for i in 0..MV {
                        let p = cj.add(4 * i);
                        let r = if beta == 0.0 {
                            _mm256_mul_pd(acc[j][i], va)
                        } else {
                            _mm256_fmadd_pd(_mm256_loadu_pd(p), vb, _mm256_mul_pd(acc[j][i], va))
                        };
                        _mm256_storeu_pd(p, r);
                    }
                }
            } else {
                let mut t = [0.0f64; 4];
                for j in 0..NR {
                    for i in 0..MV {
                        _mm256_storeu_pd(t.as_mut_ptr(), _mm256_mul_pd(acc[j][i], va));
                        for l in 0..4 {
                            let p = c.add((4 * i + l) * rsc + j * csc);
                            *p = if beta == 0.0 { t[l] } else { t[l] + beta * *p };
                        }
                    }
                }
            }
        }
    }

    /// Packing-free kernel for small problems: A and C column-major (unit row
    /// stride), B arbitrary strides. Rows are 8*MV with the tail masked, so no
    /// scratch tile is needed for edges.
    #[target_feature(enable = "avx512f")]
    pub unsafe fn avx512_direct<const MV: usize, const NR: usize>(
        k: usize,
        alpha: f64,
        a: *const f64,
        lda: usize,
        b: *const f64,
        rsb: usize,
        csb: usize,
        beta: f64,
        c: *mut f64,
        ldc: usize,
        rows: usize,
    ) {
        unsafe {
            let mut mask = [0u8; MV];
            for i in 0..MV {
                let r = rows.saturating_sub(8 * i).min(8);
                mask[i] = ((1u16 << r) - 1) as u8;
            }
            let mut acc = [[_mm512_setzero_pd(); MV]; NR];
            let mut bp = [b; NR];
            for j in 0..NR {
                bp[j] = b.add(j * csb);
            }
            let mut a = a;
            for p in 0..k {
                let mut av = [_mm512_setzero_pd(); MV];
                for i in 0..MV {
                    av[i] = _mm512_maskz_loadu_pd(mask[i], a.add(8 * i));
                }
                for j in 0..NR {
                    let bj = _mm512_set1_pd(*bp[j].add(p * rsb));
                    for i in 0..MV {
                        acc[j][i] = _mm512_fmadd_pd(av[i], bj, acc[j][i]);
                    }
                }
                // wrapping_add: after the last p this points past A and is not read.
                a = a.wrapping_add(lda);
            }
            let va = _mm512_set1_pd(alpha);
            let vb = _mm512_set1_pd(beta);
            for j in 0..NR {
                let cj = c.add(j * ldc);
                for i in 0..MV {
                    let p = cj.add(8 * i);
                    let r = if beta == 0.0 {
                        _mm512_mul_pd(acc[j][i], va)
                    } else {
                        _mm512_fmadd_pd(_mm512_maskz_loadu_pd(mask[i], p), vb, _mm512_mul_pd(acc[j][i], va))
                    };
                    _mm512_mask_storeu_pd(p, mask[i], r);
                }
            }
        }
    }
}

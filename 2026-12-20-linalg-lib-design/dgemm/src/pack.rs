//! Packing routines (BLIS layout).
//!
//! A block (mb x kb) -> ceil(mb/mr) micro-panels; each panel stores, for p in 0..kb,
//! `mr` consecutive values A[ir+0..mr, p] (zero padded).
//! B block (kb x nb) -> ceil(nb/nr) micro-panels; each panel stores, for p in 0..kb,
//! `nr` consecutive values B[p, jr+0..nr] (zero padded).

/// Element (i, j) of A lives at `a + i*rs + j*cs`.
pub(crate) unsafe fn pack_a(mr: usize, mb: usize, kb: usize, a: *const f64, rs: usize, cs: usize, dst: *mut f64) {
    unsafe {
        let mut d = dst;
        for ir in (0..mb).step_by(mr) {
            let rows = mr.min(mb - ir);
            let base = a.add(ir * rs);
            if rs == 1 {
                for p in 0..kb {
                    let src = base.add(p * cs);
                    std::ptr::copy_nonoverlapping(src, d, rows);
                    for i in rows..mr {
                        *d.add(i) = 0.0;
                    }
                    d = d.add(mr);
                }
            } else {
                for p in 0..kb {
                    let src = base.add(p * cs);
                    for i in 0..rows {
                        *d.add(i) = *src.add(i * rs);
                    }
                    for i in rows..mr {
                        *d.add(i) = 0.0;
                    }
                    d = d.add(mr);
                }
            }
        }
    }
}

/// Packs the single micro-panel `jr..jr+nr` of B (kb x nb). Element (p, j) at `b + p*rs + j*cs`.
pub(crate) unsafe fn pack_b_panel(nr: usize, nb: usize, kb: usize, jr: usize, b: *const f64, rs: usize, cs: usize, dst: *mut f64) {
    unsafe {
        let cols = nr.min(nb - jr);
        let base = b.add(jr * cs);
        let mut d = dst;
        if cs == 1 {
            for p in 0..kb {
                std::ptr::copy_nonoverlapping(base.add(p * rs), d, cols);
                for j in cols..nr {
                    *d.add(j) = 0.0;
                }
                d = d.add(nr);
            }
        } else if cols == nr {
            // Column-major B: walk each column contiguously, scatter into the panel.
            for j in 0..nr {
                let src = base.add(j * cs);
                for p in 0..kb {
                    *d.add(p * nr + j) = *src.add(p * rs);
                }
            }
        } else {
            for p in 0..kb {
                for j in 0..cols {
                    *d.add(j) = *base.add(p * rs + j * cs);
                }
                for j in cols..nr {
                    *d.add(j) = 0.0;
                }
                d = d.add(nr);
            }
        }
    }
}

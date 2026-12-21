//! LU with partial pivoting and solve on a pluggable GEMM (experiment).
//!
//! The LAPACK layer of the survey's design: every O(n^3) part is a GEMM
//! C -= A * B through the `Update` trait (the dgemm crate, a CBLAS library, or
//! the Ozaki automatic selection), and the rest (panel leaves, row swaps,
//! triangular-solve leaves) is plain Rust.

pub mod check;
pub mod lapack;
pub mod lu;
pub mod update;

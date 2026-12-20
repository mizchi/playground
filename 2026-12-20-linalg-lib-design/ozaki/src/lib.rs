//! FP64 GEMM emulation on Intel AMX INT8 (Ozaki scheme II) — experiment.

pub mod amx;
pub mod auto;
pub mod cblas;
pub mod ozaki;
pub mod reference;

OpenBLAS: OpenBLAS 0.3.26 NO_LAPACKE DYNAMIC_ARCH NO_AFFINITY Cooperlake MAX_THREADS=64 (Cooperlake)
MKL: Intel(R) oneAPI Math Kernel Library Version 2026.3-Product Build 20261215 for Intel(R) 64 architecture applications, threading GNU

### n = 1024, lda = 1032, 1 thread(s), helper threads 1, best of 2

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK OpenBLAS | 32.8 | 0.022 | 0.65 | 0.49 | 0.003 |  |
| LAPACK MKL | 50.4 | 0.014 | 1.00 | 0.45 | 0.006 |  |
| faer | 27.1 | 0.026 | 0.54 | 0.49 | 0.007 |  |
| ours recursive + dgemm crate | 38.1 | 0.019 | 0.76 | 0.90 | 0.006 | 0.001 / 0.002 / 0.002 / 0.014 |
| ours recursive + OpenBLAS | 33.9 | 0.021 | 0.67 | 0.50 | 0.008 | 0.002 / 0.003 / 0.002 / 0.014 |
| ours recursive + MKL | 43.0 | 0.017 | 0.85 | 0.54 | 0.003 | 0.002 / 0.002 / 0.002 / 0.011 |
| ours recursive + Ozaki auto (MKL) | 40.0 | 0.018 | 0.79 | 0.51 | 0.003 | 0.002 / 0.002 / 0.002 / 0.012 |
| ours blocked 256 + dgemm crate | 32.8 | 0.022 | 0.65 | 0.86 | 0.006 | 0.002 / 0.003 / 0.002 / 0.016 |
| ours blocked 256 + OpenBLAS | 38.5 | 0.019 | 0.76 | 0.44 | 0.008 | 0.002 / 0.002 / 0.002 / 0.013 |
| ours blocked 256 + MKL | 42.3 | 0.017 | 0.84 | 0.46 | 0.003 | 0.002 / 0.002 / 0.002 / 0.011 |
| ours blocked 256 + Ozaki auto (MKL) | 41.5 | 0.017 | 0.82 | 0.68 | 0.003 | 0.002 / 0.003 / 0.002 / 0.011 |

- ours recursive + Ozaki auto (MKL): 0 of 256 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL): 0 of 240 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

### n = 2048, lda = 2056, 1 thread(s), helper threads 1, best of 2

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK OpenBLAS | 44.3 | 0.129 | 0.74 | 2.19 | 0.003 |  |
| LAPACK MKL | 59.8 | 0.096 | 1.00 | 2.03 | 0.005 |  |
| faer | 37.4 | 0.153 | 0.63 | 3.82 | 0.006 |  |
| ours recursive + dgemm crate | 45.1 | 0.127 | 0.75 | 4.65 | 0.004 | 0.006 / 0.012 / 0.007 / 0.102 |
| ours recursive + OpenBLAS | 49.3 | 0.116 | 0.82 | 3.10 | 0.004 | 0.006 / 0.011 / 0.007 / 0.092 |
| ours recursive + MKL | 51.6 | 0.111 | 0.86 | 2.31 | 0.003 | 0.006 / 0.012 / 0.009 / 0.084 |
| ours recursive + Ozaki auto (MKL) | 51.8 | 0.111 | 0.87 | 2.39 | 0.003 | 0.006 / 0.011 / 0.007 / 0.086 |
| ours blocked 256 + dgemm crate | 49.6 | 0.115 | 0.83 | 4.13 | 0.004 | 0.006 / 0.012 / 0.006 / 0.091 |
| ours blocked 256 + OpenBLAS | 49.9 | 0.115 | 0.83 | 3.10 | 0.004 | 0.007 / 0.015 / 0.007 / 0.086 |
| ours blocked 256 + MKL | 51.6 | 0.111 | 0.86 | 2.27 | 0.003 | 0.006 / 0.016 / 0.007 / 0.082 |
| ours blocked 256 + Ozaki auto (MKL) | 51.3 | 0.112 | 0.86 | 2.36 | 0.003 | 0.006 / 0.016 / 0.007 / 0.083 |

- ours recursive + Ozaki auto (MKL): 0 of 576 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL): 0 of 496 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

### n = 4096, lda = 4104, 1 thread(s), helper threads 1, best of 2

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK OpenBLAS | 52.5 | 0.872 | 0.86 | 10.19 | 0.003 |  |
| LAPACK MKL | 61.2 | 0.749 | 1.00 | 8.95 | 0.005 |  |
| faer | 47.2 | 0.970 | 0.77 | 13.18 | 0.005 |  |
| ours recursive + dgemm crate | 54.9 | 0.834 | 0.90 | 20.33 | 0.003 | 0.023 / 0.051 / 0.027 / 0.732 |
| ours recursive + OpenBLAS | 58.1 | 0.788 | 0.95 | 14.86 | 0.003 | 0.025 / 0.060 / 0.027 / 0.676 |
| ours recursive + MKL | 59.8 | 0.766 | 0.98 | 10.92 | 0.002 | 0.024 / 0.057 / 0.028 / 0.657 |
| ours recursive + Ozaki auto (MKL) | 55.7 | 0.822 | 0.91 | 10.61 | 0.089 | 0.026 / 0.064 / 0.028 / 0.704 |
| ours blocked 256 + dgemm crate | 48.6 | 0.943 | 0.79 | 19.95 | 0.003 | 0.025 / 0.108 / 0.030 / 0.779 |
| ours blocked 256 + OpenBLAS | 56.0 | 0.817 | 0.92 | 15.89 | 0.004 | 0.023 / 0.093 / 0.029 / 0.673 |
| ours blocked 256 + MKL | 57.9 | 0.792 | 0.95 | 10.05 | 0.002 | 0.023 / 0.102 / 0.033 / 0.633 |
| ours blocked 256 + Ozaki auto (MKL) | 58.7 | 0.780 | 0.96 | 10.31 | 0.002 | 0.023 / 0.097 / 0.028 / 0.631 |

- ours recursive + Ozaki auto (MKL): 3 of 1280 calls via Auto, 1 Ozaki (N=13); Ozaki 38% of flops; Auto 0.398 s, C -= T 0.014 s

- ours blocked 256 + Ozaki auto (MKL): 0 of 1008 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

### n = 8192, lda = 8200, 1 thread(s), helper threads 1, best of 2

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK OpenBLAS | 63.8 | 5.748 | 0.93 | 45.97 | 0.002 |  |
| LAPACK MKL | 68.5 | 5.351 | 1.00 | 36.95 | 0.004 |  |
| faer | 50.0 | 7.326 | 0.73 | 60.81 | 0.006 |  |
| ours recursive + dgemm crate | 58.0 | 6.321 | 0.85 | 96.82 | 0.002 | 0.097 / 0.265 / 0.119 / 5.839 |
| ours recursive + OpenBLAS | 61.5 | 5.959 | 0.90 | 70.66 | 0.002 | 0.101 / 0.256 / 0.129 / 5.472 |
| ours recursive + MKL | 65.8 | 5.574 | 0.96 | 41.18 | 0.002 | 0.098 / 0.246 / 0.124 / 5.105 |
| ours recursive + Ozaki auto (MKL) | 69.1 | 5.305 | 1.01 | 40.50 | 0.121 | 0.099 / 0.231 / 0.119 / 4.855 |
| ours blocked 256 + dgemm crate | 54.9 | 6.673 | 0.80 | 91.51 | 0.002 | 0.100 / 0.503 / 0.135 / 5.935 |
| ours blocked 256 + OpenBLAS | 64.2 | 5.712 | 0.94 | 67.96 | 0.002 | 0.099 / 0.470 / 0.128 / 5.015 |
| ours blocked 256 + MKL | 62.9 | 5.829 | 0.92 | 40.22 | 0.002 | 0.101 / 0.495 / 0.141 / 5.091 |
| ours blocked 256 + Ozaki auto (MKL) | 64.5 | 5.679 | 0.94 | 37.92 | 0.002 | 0.098 / 0.472 / 0.130 / 4.978 |

- ours recursive + Ozaki auto (MKL): 9 of 2816 calls via Auto, 5 Ozaki (N=13..14); Ozaki 66% of flops; Auto 3.475 s, C -= T 0.090 s

- ours blocked 256 + Ozaki auto (MKL): 0 of 2032 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

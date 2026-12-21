OpenBLAS: OpenBLAS 0.3.26 NO_LAPACKE DYNAMIC_ARCH NO_AFFINITY Cooperlake MAX_THREADS=64 (Cooperlake)
MKL: Intel(R) oneAPI Math Kernel Library Version 2026.3-Product Build 20261215 for Intel(R) 64 architecture applications, threading GNU

### n = 1024, lda = 1032, 4 thread(s), helper threads 1, best of 3

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK OpenBLAS | 73.6 | 0.010 | 0.86 | 0.49 | 0.004 |  |
| LAPACK MKL | 85.4 | 0.008 | 1.00 | 0.25 | 0.004 |  |
| faer | 26.0 | 0.028 | 0.30 | 1.05 | 0.005 |  |
| ours recursive + dgemm crate | 35.6 | 0.020 | 0.42 | 0.61 | 0.006 | 0.002 / 0.007 / 0.002 / 0.009 |
| ours recursive + OpenBLAS | 48.8 | 0.015 | 0.57 | 0.51 | 0.008 | 0.002 / 0.005 / 0.002 / 0.007 |
| ours recursive + MKL | 32.1 | 0.022 | 0.38 | 0.38 | 0.004 | 0.002 / 0.008 / 0.003 / 0.009 |
| ours recursive + Ozaki auto (MKL) | 36.8 | 0.019 | 0.43 | 0.45 | 0.004 | 0.002 / 0.007 / 0.003 / 0.008 |
| ours blocked 256 + dgemm crate | 37.2 | 0.019 | 0.44 | 0.60 | 0.006 | 0.002 / 0.007 / 0.002 / 0.009 |
| ours blocked 256 + OpenBLAS | 46.7 | 0.015 | 0.55 | 0.61 | 0.008 | 0.002 / 0.005 / 0.002 / 0.007 |
| ours blocked 256 + MKL | 36.0 | 0.020 | 0.42 | 0.39 | 0.004 | 0.002 / 0.009 / 0.003 / 0.006 |
| ours blocked 256 + Ozaki auto (MKL) | 40.8 | 0.018 | 0.48 | 0.37 | 0.004 | 0.002 / 0.006 / 0.002 / 0.007 |

- ours recursive + Ozaki auto (MKL): 0 of 256 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL): 0 of 240 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

### n = 2048, lda = 2056, 4 thread(s), helper threads 1, best of 3

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK OpenBLAS | 124.4 | 0.046 | 0.65 | 2.23 | 0.003 |  |
| LAPACK MKL | 191.5 | 0.030 | 1.00 | 0.68 | 0.002 |  |
| faer | 51.7 | 0.111 | 0.27 | 3.85 | 0.004 |  |
| ours recursive + dgemm crate | 68.0 | 0.084 | 0.36 | 2.78 | 0.004 | 0.007 / 0.026 / 0.008 / 0.043 |
| ours recursive + OpenBLAS | 79.1 | 0.072 | 0.41 | 1.85 | 0.004 | 0.006 / 0.019 / 0.008 / 0.039 |
| ours recursive + MKL | 77.6 | 0.074 | 0.41 | 1.20 | 0.002 | 0.007 / 0.021 / 0.011 / 0.034 |
| ours recursive + Ozaki auto (MKL) | 80.2 | 0.071 | 0.42 | 1.17 | 0.002 | 0.007 / 0.021 / 0.008 / 0.035 |
| ours blocked 256 + dgemm crate | 62.7 | 0.091 | 0.33 | 2.26 | 0.004 | 0.007 / 0.029 / 0.009 / 0.046 |
| ours blocked 256 + OpenBLAS | 71.1 | 0.081 | 0.37 | 2.13 | 0.004 | 0.007 / 0.023 / 0.008 / 0.042 |
| ours blocked 256 + MKL | 76.1 | 0.075 | 0.40 | 1.28 | 0.002 | 0.006 / 0.024 / 0.008 / 0.037 |
| ours blocked 256 + Ozaki auto (MKL) | 76.7 | 0.075 | 0.40 | 1.27 | 0.002 | 0.007 / 0.025 / 0.008 / 0.035 |

- ours recursive + Ozaki auto (MKL): 0 of 576 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL): 0 of 496 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

### n = 4096, lda = 4104, 4 thread(s), helper threads 1, best of 3

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK OpenBLAS | 161.8 | 0.283 | 0.75 | 12.41 | 0.002 |  |
| LAPACK MKL | 215.8 | 0.212 | 1.00 | 3.08 | 0.002 |  |
| faer | 84.9 | 0.539 | 0.39 | 10.73 | 0.003 |  |
| ours recursive + dgemm crate | 108.7 | 0.421 | 0.50 | 10.75 | 0.003 | 0.027 / 0.084 / 0.036 / 0.273 |
| ours recursive + OpenBLAS | 130.2 | 0.352 | 0.60 | 7.90 | 0.003 | 0.024 / 0.064 / 0.032 / 0.231 |
| ours recursive + MKL | 112.9 | 0.406 | 0.52 | 5.58 | 0.002 | 0.031 / 0.070 / 0.045 / 0.260 |
| ours recursive + Ozaki auto (MKL) | 107.4 | 0.426 | 0.50 | 5.46 | 0.089 | 0.028 / 0.070 / 0.037 / 0.290 |
| ours blocked 256 + dgemm crate | 88.0 | 0.521 | 0.41 | 11.69 | 0.003 | 0.028 / 0.132 / 0.040 / 0.320 |
| ours blocked 256 + OpenBLAS | 102.7 | 0.446 | 0.48 | 7.33 | 0.004 | 0.027 / 0.126 / 0.036 / 0.256 |
| ours blocked 256 + MKL | 122.3 | 0.374 | 0.57 | 4.63 | 0.002 | 0.026 / 0.108 / 0.039 / 0.202 |
| ours blocked 256 + Ozaki auto (MKL) | 112.9 | 0.406 | 0.52 | 4.36 | 0.002 | 0.026 / 0.104 / 0.037 / 0.238 |

- ours recursive + Ozaki auto (MKL): 4 of 1280 calls via Auto, 2 Ozaki (N=13..14); Ozaki 42% of flops; Auto 0.183 s, C -= T 0.010 s

- ours blocked 256 + Ozaki auto (MKL): 0 of 1008 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

### n = 8192, lda = 8200, 4 thread(s), helper threads 1, best of 3

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK OpenBLAS | 227.1 | 1.614 | 0.99 | 39.90 | 0.003 |  |
| LAPACK MKL | 229.2 | 1.599 | 1.00 | 12.65 | 0.002 |  |
| faer | 122.9 | 2.981 | 0.54 | 31.06 | 0.003 |  |
| ours recursive + dgemm crate | 158.6 | 2.311 | 0.69 | 34.86 | 0.002 | 0.106 / 0.288 / 0.150 / 1.764 |
| ours recursive + OpenBLAS | 162.6 | 2.254 | 0.71 | 25.83 | 0.002 | 0.109 / 0.243 / 0.136 / 1.765 |
| ours recursive + MKL | 184.3 | 1.988 | 0.80 | 16.92 | 0.002 | 0.102 / 0.238 / 0.165 / 1.482 |
| ours recursive + Ozaki auto (MKL) | 177.9 | 2.060 | 0.78 | 17.55 | 0.120 | 0.108 / 0.257 / 0.157 / 1.536 |
| ours blocked 256 + dgemm crate | 153.1 | 2.393 | 0.67 | 36.57 | 0.002 | 0.105 / 0.501 / 0.147 / 1.639 |
| ours blocked 256 + OpenBLAS | 159.3 | 2.300 | 0.70 | 24.20 | 0.002 | 0.104 / 0.503 / 0.155 / 1.538 |
| ours blocked 256 + MKL | 162.6 | 2.255 | 0.71 | 16.76 | 0.001 | 0.105 / 0.493 / 0.157 / 1.499 |
| ours blocked 256 + Ozaki auto (MKL) | 169.8 | 2.158 | 0.74 | 15.34 | 0.001 | 0.103 / 0.473 / 0.150 / 1.430 |

- ours recursive + Ozaki auto (MKL): 8 of 2816 calls via Auto, 6 Ozaki (N=13..14); Ozaki 67% of flops; Auto 0.922 s, C -= T 0.038 s

- ours blocked 256 + Ozaki auto (MKL): 0 of 2032 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

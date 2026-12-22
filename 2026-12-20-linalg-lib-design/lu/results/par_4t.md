OpenBLAS: OpenBLAS 0.3.26 NO_LAPACKE DYNAMIC_ARCH NO_AFFINITY SkylakeX MAX_THREADS=64 (SkylakeX)
MKL: Intel(R) oneAPI Math Kernel Library Version 2026.3-Product Build 20261215 for Intel(R) 64 architecture applications, threading GNU

### n = 2048, lda = 2056, 4 thread(s), helpers serial,pool:4, panel Tuning { panel_width: 64, panel_rows: 1024 }, best of 4

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK OpenBLAS | 115.6 | 0.050 | 0.69 | 2.42 | 0.003 |  |
| LAPACK MKL | 168.0 | 0.034 | 1.00 | 1.12 | 0.002 |  |
| faer | 39.7 | 0.144 | 0.24 | 4.74 | 0.004 |  |
| ours recursive + dgemm crate [serial] | 43.3 | 0.132 | 0.26 | 4.44 | 0.004 | 0.009 / 0.025 / 0.017 / 0.081 |
| ours recursive + OpenBLAS [serial] | 76.8 | 0.075 | 0.46 | 3.07 | 0.004 | 0.008 / 0.018 / 0.008 / 0.040 |
| ours recursive + MKL [serial] | 79.7 | 0.072 | 0.47 | 2.14 | 0.002 | 0.008 / 0.019 / 0.010 / 0.035 |
| ours recursive + Ozaki auto (MKL) [serial] | 66.8 | 0.086 | 0.40 | 1.73 | 0.002 | 0.009 / 0.022 / 0.013 / 0.042 |
| ours recursive + dgemm crate [pool:4] | 83.7 | 0.068 | 0.50 | 3.90 | 0.004 | 0.009 / 0.010 / 0.005 / 0.045 |
| ours recursive + OpenBLAS [pool:4] | 29.3 | 0.195 | 0.17 | 4.15 | 0.005 | 0.009 / 0.008 / 0.007 / 0.171 |
| ours recursive + MKL [pool:4] | 7.6 | 0.749 | 0.05 | 3.79 | 0.002 | 0.059 / 0.025 / 0.332 / 0.332 |
| ours recursive + Ozaki auto (MKL) [pool:4] | 7.6 | 0.758 | 0.04 | 2.95 | 0.002 | 0.065 / 0.025 / 0.336 / 0.333 |
| ours blocked 256 + dgemm crate [serial] | 51.0 | 0.112 | 0.30 | 4.38 | 0.004 | 0.008 / 0.035 / 0.013 / 0.056 |
| ours blocked 256 + OpenBLAS [serial] | 68.7 | 0.083 | 0.41 | 3.19 | 0.004 | 0.007 / 0.026 / 0.010 / 0.040 |
| ours blocked 256 + MKL [serial] | 68.2 | 0.084 | 0.41 | 2.07 | 0.002 | 0.008 / 0.030 / 0.012 / 0.035 |
| ours blocked 256 + Ozaki auto (MKL) [serial] | 78.2 | 0.073 | 0.47 | 1.91 | 0.002 | 0.008 / 0.026 / 0.011 / 0.028 |
| ours blocked 256 + dgemm crate [pool:4] | 57.4 | 0.100 | 0.34 | 3.89 | 0.004 | 0.013 / 0.017 / 0.007 / 0.062 |
| ours blocked 256 + OpenBLAS [pool:4] | 33.7 | 0.170 | 0.20 | 4.41 | 0.004 | 0.010 / 0.011 / 0.007 / 0.143 |
| ours blocked 256 + MKL [pool:4] | 9.4 | 0.607 | 0.06 | 1.84 | 0.002 | 0.086 / 0.026 / 0.236 / 0.259 |
| ours blocked 256 + Ozaki auto (MKL) [pool:4] | 9.7 | 0.590 | 0.06 | 3.76 | 0.002 | 0.081 / 0.019 / 0.247 / 0.243 |

- ours recursive + Ozaki auto (MKL) [serial]: 0 of 576 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours recursive + Ozaki auto (MKL) [pool:4]: 0 of 440 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [serial]: 0 of 496 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [pool:4]: 0 of 360 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

### n = 4096, lda = 4104, 4 thread(s), helpers serial,pool:4, panel Tuning { panel_width: 64, panel_rows: 1024 }, best of 4

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK OpenBLAS | 141.5 | 0.324 | 0.78 | 12.31 | 0.002 |  |
| LAPACK MKL | 182.5 | 0.251 | 1.00 | 4.92 | 0.002 |  |
| faer | 79.4 | 0.577 | 0.44 | 12.95 | 0.003 |  |
| ours recursive + dgemm crate [serial] | 88.5 | 0.517 | 0.49 | 16.84 | 0.003 | 0.040 / 0.082 / 0.056 / 0.339 |
| ours recursive + OpenBLAS [serial] | 97.3 | 0.471 | 0.53 | 9.43 | 0.003 | 0.032 / 0.085 / 0.043 / 0.311 |
| ours recursive + MKL [serial] | 81.7 | 0.561 | 0.45 | 6.58 | 0.002 | 0.039 / 0.107 / 0.082 / 0.332 |
| ours recursive + Ozaki auto (MKL) [serial] | 92.4 | 0.496 | 0.51 | 6.98 | 0.002 | 0.034 / 0.109 / 0.061 / 0.291 |
| ours recursive + dgemm crate [pool:4] | 129.9 | 0.353 | 0.71 | 13.60 | 0.003 | 0.026 / 0.028 / 0.016 / 0.282 |
| ours recursive + OpenBLAS [pool:4] | 44.8 | 1.022 | 0.25 | 11.23 | 0.003 | 0.095 / 0.051 / 0.135 / 0.741 |
| ours recursive + MKL [pool:4] | 17.9 | 2.561 | 0.10 | 6.32 | 0.002 | 0.249 / 0.068 / 0.994 / 1.249 |
| ours recursive + Ozaki auto (MKL) [pool:4] | 17.9 | 2.556 | 0.10 | 7.40 | 0.002 | 0.232 / 0.060 / 1.114 / 1.150 |
| ours blocked 256 + dgemm crate [serial] | 70.0 | 0.654 | 0.38 | 14.38 | 0.003 | 0.034 / 0.174 / 0.053 / 0.391 |
| ours blocked 256 + OpenBLAS [serial] | 79.0 | 0.580 | 0.43 | 9.27 | 0.004 | 0.035 / 0.152 / 0.064 / 0.330 |
| ours blocked 256 + MKL [serial] | 93.7 | 0.489 | 0.51 | 6.29 | 0.002 | 0.034 / 0.140 / 0.052 / 0.262 |
| ours blocked 256 + Ozaki auto (MKL) [serial] | 98.5 | 0.465 | 0.54 | 7.06 | 0.002 | 0.032 / 0.142 / 0.051 / 0.240 |
| ours blocked 256 + dgemm crate [pool:4] | 96.3 | 0.476 | 0.53 | 13.67 | 0.003 | 0.044 / 0.070 / 0.026 / 0.335 |
| ours blocked 256 + OpenBLAS [pool:4] | 62.0 | 0.739 | 0.34 | 9.78 | 0.003 | 0.050 / 0.066 / 0.031 / 0.591 |
| ours blocked 256 + MKL [pool:4] | 26.4 | 1.738 | 0.14 | 6.87 | 0.002 | 0.263 / 0.083 / 0.612 / 0.780 |
| ours blocked 256 + Ozaki auto (MKL) [pool:4] | 25.6 | 1.791 | 0.14 | 5.07 | 0.002 | 0.215 / 0.102 / 0.671 / 0.802 |

- ours recursive + Ozaki auto (MKL) [serial]: 0 of 1280 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours recursive + Ozaki auto (MKL) [pool:4]: 0 of 888 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [serial]: 0 of 1008 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [pool:4]: 0 of 616 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

### n = 8192, lda = 8200, 4 thread(s), helpers serial,pool:4, panel Tuning { panel_width: 64, panel_rows: 1024 }, best of 4

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK OpenBLAS | 153.0 | 2.396 | 0.78 | 50.06 | 0.003 |  |
| LAPACK MKL | 197.1 | 1.860 | 1.00 | 15.17 | 0.002 |  |
| faer | 96.5 | 3.796 | 0.49 | 34.18 | 0.003 |  |
| ours recursive + dgemm crate [serial] | 107.2 | 3.419 | 0.54 | 51.61 | 0.002 | 0.157 / 0.328 / 0.339 / 2.593 |
| ours recursive + OpenBLAS [serial] | 118.1 | 3.104 | 0.60 | 29.68 | 0.002 | 0.147 / 0.355 / 0.293 / 2.308 |
| ours recursive + MKL [serial] | 135.0 | 2.714 | 0.69 | 16.88 | 0.002 | 0.152 / 0.302 / 0.292 / 1.967 |
| ours recursive + Ozaki auto (MKL) [serial] | 155.1 | 2.363 | 0.79 | 18.60 | 0.002 | 0.128 / 0.262 / 0.194 / 1.778 |
| ours recursive + dgemm crate [pool:4] | 130.9 | 2.801 | 0.66 | 51.51 | 0.002 | 0.113 / 0.136 / 0.084 / 2.468 |
| ours recursive + OpenBLAS [pool:4] | 84.9 | 4.316 | 0.43 | 33.93 | 0.002 | 0.261 / 0.130 / 0.317 / 3.607 |
| ours recursive + MKL [pool:4] | 47.7 | 7.689 | 0.24 | 19.92 | 0.002 | 0.631 / 0.133 / 2.952 / 3.972 |
| ours recursive + Ozaki auto (MKL) [pool:4] | 47.2 | 7.759 | 0.24 | 19.16 | 0.002 | 0.569 / 0.132 / 3.070 / 3.986 |
| ours blocked 256 + dgemm crate [serial] | 101.1 | 3.624 | 0.51 | 54.36 | 0.002 | 0.155 / 0.654 / 0.273 / 2.540 |
| ours blocked 256 + OpenBLAS [serial] | 119.4 | 3.070 | 0.61 | 31.32 | 0.002 | 0.133 / 0.639 / 0.250 / 2.046 |
| ours blocked 256 + MKL [serial] | 116.0 | 3.159 | 0.59 | 22.61 | 0.001 | 0.150 / 0.692 / 0.239 / 2.076 |
| ours blocked 256 + Ozaki auto (MKL) [serial] | 126.2 | 2.905 | 0.64 | 23.72 | 0.001 | 0.133 / 0.689 / 0.214 / 1.867 |
| ours blocked 256 + dgemm crate [pool:4] | 115.7 | 3.167 | 0.59 | 53.09 | 0.002 | 0.136 / 0.294 / 0.104 / 2.632 |
| ours blocked 256 + OpenBLAS [pool:4] | 103.4 | 3.544 | 0.52 | 30.88 | 0.003 | 0.259 / 0.270 / 0.254 / 2.760 |
| ours blocked 256 + MKL [pool:4] | 67.0 | 5.466 | 0.34 | 17.73 | 0.002 | 0.620 / 0.314 / 1.395 / 3.137 |
| ours blocked 256 + Ozaki auto (MKL) [pool:4] | 69.0 | 5.312 | 0.35 | 23.22 | 0.002 | 0.549 / 0.298 / 1.451 / 3.014 |

- ours recursive + Ozaki auto (MKL) [serial]: 0 of 2816 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours recursive + Ozaki auto (MKL) [pool:4]: 0 of 1912 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [serial]: 0 of 2032 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [pool:4]: 0 of 1128 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

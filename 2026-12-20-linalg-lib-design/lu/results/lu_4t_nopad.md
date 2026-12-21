OpenBLAS: OpenBLAS 0.3.26 NO_LAPACKE DYNAMIC_ARCH NO_AFFINITY Cooperlake MAX_THREADS=64 (Cooperlake)
MKL: Intel(R) oneAPI Math Kernel Library Version 2026.3-Product Build 20261215 for Intel(R) 64 architecture applications, threading GNU

### n = 4096, lda = 4096, 4 thread(s), helper threads 1, best of 3

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK MKL | 202.9 | 0.226 | 1.00 | 2.80 | 0.002 |  |
| ours recursive + MKL | 126.1 | 0.363 | 0.62 | 5.51 | 0.002 | 0.029 / 0.067 / 0.036 / 0.231 |
| ours recursive + Ozaki auto (MKL) | 100.3 | 0.457 | 0.49 | 5.74 | 0.111 | 0.035 / 0.075 / 0.048 / 0.298 |
| ours blocked 256 + MKL | 109.9 | 0.417 | 0.54 | 4.48 | 0.002 | 0.027 / 0.105 / 0.045 / 0.240 |
| ours blocked 256 + Ozaki auto (MKL) | 113.4 | 0.404 | 0.56 | 5.28 | 0.002 | 0.027 / 0.103 / 0.039 / 0.234 |

- ours recursive + Ozaki auto (MKL): 2 of 1280 calls via Auto, 1 Ozaki (N=14); Ozaki 9% of flops; Auto 0.056 s, C -= T 0.004 s

- ours blocked 256 + Ozaki auto (MKL): 0 of 1008 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

### n = 8192, lda = 8192, 4 thread(s), helper threads 1, best of 3

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK MKL | 233.8 | 1.567 | 1.00 | 12.13 | 0.002 |  |
| ours recursive + MKL | 176.3 | 2.079 | 0.75 | 17.52 | 0.002 | 0.106 / 0.251 / 0.145 / 1.575 |
| ours recursive + Ozaki auto (MKL) | 155.7 | 2.353 | 0.67 | 17.10 | 0.126 | 0.105 / 0.236 / 0.158 / 1.853 |
| ours blocked 256 + MKL | 158.0 | 2.319 | 0.68 | 16.55 | 0.002 | 0.103 / 0.477 / 0.187 / 1.550 |
| ours blocked 256 + Ozaki auto (MKL) | 151.7 | 2.417 | 0.65 | 16.35 | 0.002 | 0.105 / 0.491 / 0.190 / 1.628 |

- ours recursive + Ozaki auto (MKL): 12 of 2816 calls via Auto, 10 Ozaki (N=13..14); Ozaki 75% of flops; Auto 1.261 s, C -= T 0.042 s

- ours blocked 256 + Ozaki auto (MKL): 0 of 2032 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

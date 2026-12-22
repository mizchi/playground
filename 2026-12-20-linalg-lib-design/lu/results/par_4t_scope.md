MKL: Intel(R) oneAPI Math Kernel Library Version 2026.3-Product Build 20261215 for Intel(R) 64 architecture applications, threading GNU

### n = 2048, lda = 2056, 4 thread(s), helpers serial,scope:4,pool:4, panel Tuning { panel_width: 64, panel_rows: 1024 }, best of 3

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK MKL | 160.4 | 0.036 | 1.00 | 1.07 | 0.002 |  |
| faer | 37.8 | 0.152 | 0.24 | 4.78 | 0.004 |  |
| ours recursive + dgemm crate [serial] | 51.8 | 0.110 | 0.32 | 4.32 | 0.004 | 0.008 / 0.020 / 0.015 / 0.067 |
| ours recursive + MKL [serial] | 53.4 | 0.107 | 0.33 | 1.97 | 0.002 | 0.014 / 0.024 / 0.016 / 0.053 |
| ours recursive + Ozaki auto (MKL) [serial] | 67.7 | 0.085 | 0.42 | 1.74 | 0.002 | 0.009 / 0.024 / 0.013 / 0.038 |
| ours recursive + dgemm crate [scope:4] | 24.9 | 0.230 | 0.16 | 4.02 | 0.004 | 0.009 / 0.026 / 0.116 / 0.079 |
| ours recursive + MKL [scope:4] | 23.7 | 0.241 | 0.15 | 1.77 | 0.002 | 0.009 / 0.037 / 0.126 / 0.068 |
| ours recursive + Ozaki auto (MKL) [scope:4] | 24.2 | 0.236 | 0.15 | 2.03 | 0.002 | 0.010 / 0.035 / 0.130 / 0.061 |
| ours recursive + dgemm crate [pool:4] | 71.2 | 0.080 | 0.44 | 3.67 | 0.004 | 0.009 / 0.010 / 0.006 / 0.055 |
| ours recursive + MKL [pool:4] | 7.4 | 0.771 | 0.05 | 4.20 | 0.002 | 0.072 / 0.022 / 0.330 / 0.347 |
| ours recursive + Ozaki auto (MKL) [pool:4] | 7.4 | 0.772 | 0.05 | 3.79 | 0.002 | 0.077 / 0.025 / 0.336 / 0.333 |
| ours blocked 256 + dgemm crate [serial] | 55.9 | 0.102 | 0.35 | 4.49 | 0.004 | 0.008 / 0.033 / 0.010 / 0.050 |
| ours blocked 256 + MKL [serial] | 66.2 | 0.086 | 0.41 | 1.84 | 0.002 | 0.008 / 0.032 / 0.011 / 0.034 |
| ours blocked 256 + Ozaki auto (MKL) [serial] | 78.1 | 0.073 | 0.49 | 1.69 | 0.002 | 0.008 / 0.023 / 0.011 / 0.032 |
| ours blocked 256 + dgemm crate [scope:4] | 25.3 | 0.227 | 0.16 | 4.58 | 0.004 | 0.009 / 0.040 / 0.103 / 0.074 |
| ours blocked 256 + MKL [scope:4] | 28.0 | 0.204 | 0.17 | 2.00 | 0.002 | 0.009 / 0.046 / 0.094 / 0.054 |
| ours blocked 256 + Ozaki auto (MKL) [scope:4] | 34.2 | 0.167 | 0.21 | 2.17 | 0.002 | 0.008 / 0.036 / 0.072 / 0.052 |
| ours blocked 256 + dgemm crate [pool:4] | 77.5 | 0.074 | 0.48 | 3.88 | 0.004 | 0.009 / 0.014 / 0.005 / 0.046 |
| ours blocked 256 + MKL [pool:4] | 9.4 | 0.607 | 0.06 | 3.15 | 0.002 | 0.071 / 0.026 / 0.235 / 0.275 |
| ours blocked 256 + Ozaki auto (MKL) [pool:4] | 8.6 | 0.669 | 0.05 | 2.23 | 0.002 | 0.088 / 0.041 / 0.311 / 0.228 |

- ours recursive + Ozaki auto (MKL) [serial]: 0 of 576 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours recursive + Ozaki auto (MKL) [scope:4]: 0 of 576 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours recursive + Ozaki auto (MKL) [pool:4]: 0 of 440 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [serial]: 0 of 496 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [scope:4]: 0 of 496 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [pool:4]: 0 of 360 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

### n = 4096, lda = 4104, 4 thread(s), helpers serial,scope:4,pool:4, panel Tuning { panel_width: 64, panel_rows: 1024 }, best of 3

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK MKL | 191.7 | 0.239 | 1.00 | 5.07 | 0.002 |  |
| faer | 64.5 | 0.710 | 0.34 | 13.78 | 0.003 |  |
| ours recursive + dgemm crate [serial] | 77.8 | 0.589 | 0.41 | 12.09 | 0.003 | 0.033 / 0.104 / 0.052 / 0.397 |
| ours recursive + MKL [serial] | 128.4 | 0.357 | 0.67 | 4.31 | 0.002 | 0.031 / 0.057 / 0.044 / 0.224 |
| ours recursive + Ozaki auto (MKL) [serial] | 105.8 | 0.433 | 0.55 | 5.36 | 0.002 | 0.034 / 0.066 / 0.049 / 0.283 |
| ours recursive + dgemm crate [scope:4] | 44.4 | 1.033 | 0.23 | 12.81 | 0.003 | 0.036 / 0.080 / 0.461 / 0.454 |
| ours recursive + MKL [scope:4] | 49.7 | 0.922 | 0.26 | 5.79 | 0.002 | 0.035 / 0.099 / 0.468 / 0.318 |
| ours recursive + Ozaki auto (MKL) [scope:4] | 58.7 | 0.781 | 0.31 | 6.16 | 0.002 | 0.034 / 0.084 / 0.391 / 0.271 |
| ours recursive + dgemm crate [pool:4] | 124.4 | 0.368 | 0.65 | 11.94 | 0.003 | 0.027 / 0.025 / 0.020 / 0.296 |
| ours recursive + MKL [pool:4] | 19.3 | 2.376 | 0.10 | 7.18 | 0.002 | 0.205 / 0.047 / 0.986 / 1.138 |
| ours recursive + Ozaki auto (MKL) [pool:4] | 18.5 | 2.473 | 0.10 | 7.86 | 0.002 | 0.240 / 0.051 / 1.030 / 1.152 |
| ours blocked 256 + dgemm crate [serial] | 82.2 | 0.557 | 0.43 | 13.07 | 0.003 | 0.034 / 0.125 / 0.048 / 0.350 |
| ours blocked 256 + MKL [serial] | 111.2 | 0.412 | 0.58 | 6.16 | 0.002 | 0.031 / 0.132 / 0.044 / 0.204 |
| ours blocked 256 + Ozaki auto (MKL) [serial] | 111.0 | 0.413 | 0.58 | 6.31 | 0.002 | 0.030 / 0.134 / 0.044 / 0.204 |
| ours blocked 256 + dgemm crate [scope:4] | 58.9 | 0.778 | 0.31 | 13.99 | 0.003 | 0.032 / 0.093 / 0.283 / 0.370 |
| ours blocked 256 + MKL [scope:4] | 59.6 | 0.768 | 0.31 | 6.14 | 0.002 | 0.034 / 0.111 / 0.356 / 0.266 |
| ours blocked 256 + Ozaki auto (MKL) [scope:4] | 53.1 | 0.862 | 0.28 | 5.84 | 0.002 | 0.035 / 0.130 / 0.338 / 0.359 |
| ours blocked 256 + dgemm crate [pool:4] | 97.1 | 0.472 | 0.51 | 11.55 | 0.003 | 0.042 / 0.064 / 0.025 / 0.340 |
| ours blocked 256 + MKL [pool:4] | 28.5 | 1.609 | 0.15 | 8.26 | 0.002 | 0.214 / 0.066 / 0.613 / 0.715 |
| ours blocked 256 + Ozaki auto (MKL) [pool:4] | 28.6 | 1.601 | 0.15 | 6.79 | 0.002 | 0.215 / 0.077 / 0.552 / 0.757 |

- ours recursive + Ozaki auto (MKL) [serial]: 0 of 1280 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours recursive + Ozaki auto (MKL) [scope:4]: 0 of 1280 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours recursive + Ozaki auto (MKL) [pool:4]: 0 of 888 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [serial]: 0 of 1008 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [scope:4]: 0 of 1008 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [pool:4]: 0 of 616 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

### n = 8192, lda = 8200, 4 thread(s), helpers serial,scope:4,pool:4, panel Tuning { panel_width: 64, panel_rows: 1024 }, best of 3

| configuration | GFLOPS | factor (s) | fastest LAPACK / this | solve (ms) | HPL residual | leaves / swaps / trsm leaves / GEMM (s) |
|---|---|---|---|---|---|---|
| LAPACK MKL | 206.7 | 1.773 | 1.00 | 17.47 | 0.002 |  |
| faer | 109.5 | 3.348 | 0.53 | 29.51 | 0.003 |  |
| ours recursive + dgemm crate [serial] | 108.9 | 3.365 | 0.53 | 49.22 | 0.002 | 0.147 / 0.401 / 0.217 / 2.597 |
| ours recursive + MKL [serial] | 146.2 | 2.507 | 0.71 | 20.71 | 0.002 | 0.136 / 0.358 / 0.230 / 1.781 |
| ours recursive + Ozaki auto (MKL) [serial] | 160.3 | 2.286 | 0.78 | 21.60 | 0.002 | 0.129 / 0.341 / 0.200 / 1.613 |
| ours recursive + dgemm crate [scope:4] | 87.0 | 4.213 | 0.42 | 50.65 | 0.002 | 0.143 / 0.217 / 1.188 / 2.663 |
| ours recursive + MKL [scope:4] | 95.3 | 3.845 | 0.46 | 19.86 | 0.002 | 0.140 / 0.245 / 1.349 / 2.108 |
| ours recursive + Ozaki auto (MKL) [scope:4] | 106.0 | 3.457 | 0.51 | 18.31 | 0.002 | 0.129 / 0.237 / 1.134 / 1.955 |
| ours recursive + dgemm crate [pool:4] | 129.2 | 2.838 | 0.62 | 47.93 | 0.002 | 0.124 / 0.135 / 0.094 / 2.484 |
| ours recursive + MKL [pool:4] | 48.5 | 7.561 | 0.23 | 22.94 | 0.002 | 0.584 / 0.144 / 2.762 / 4.070 |
| ours recursive + Ozaki auto (MKL) [pool:4] | 49.5 | 7.398 | 0.24 | 22.08 | 0.002 | 0.530 / 0.158 / 2.692 / 4.017 |
| ours blocked 256 + dgemm crate [serial] | 107.0 | 3.424 | 0.52 | 46.30 | 0.002 | 0.137 / 0.641 / 0.225 / 2.418 |
| ours blocked 256 + MKL [serial] | 132.5 | 2.766 | 0.64 | 20.85 | 0.001 | 0.133 / 0.611 / 0.216 / 1.804 |
| ours blocked 256 + Ozaki auto (MKL) [serial] | 141.9 | 2.582 | 0.69 | 21.33 | 0.001 | 0.134 / 0.542 / 0.213 / 1.692 |
| ours blocked 256 + dgemm crate [scope:4] | 101.7 | 3.604 | 0.49 | 52.10 | 0.002 | 0.139 / 0.324 / 0.744 / 2.395 |
| ours blocked 256 + MKL [scope:4] | 114.7 | 3.196 | 0.55 | 21.11 | 0.001 | 0.143 / 0.386 / 0.855 / 1.810 |
| ours blocked 256 + Ozaki auto (MKL) [scope:4] | 114.6 | 3.197 | 0.55 | 21.89 | 0.001 | 0.134 / 0.410 / 0.759 / 1.892 |
| ours blocked 256 + dgemm crate [pool:4] | 129.5 | 2.830 | 0.63 | 45.49 | 0.002 | 0.119 / 0.251 / 0.081 / 2.378 |
| ours blocked 256 + MKL [pool:4] | 76.5 | 4.792 | 0.37 | 23.35 | 0.002 | 0.510 / 0.284 / 1.304 / 2.693 |
| ours blocked 256 + Ozaki auto (MKL) [pool:4] | 72.3 | 5.072 | 0.35 | 25.73 | 0.002 | 0.628 / 0.279 / 1.352 / 2.812 |

- ours recursive + Ozaki auto (MKL) [serial]: 0 of 2816 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours recursive + Ozaki auto (MKL) [scope:4]: 0 of 2816 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours recursive + Ozaki auto (MKL) [pool:4]: 0 of 1912 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [serial]: 0 of 2032 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [scope:4]: 0 of 2032 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

- ours blocked 256 + Ozaki auto (MKL) [pool:4]: 0 of 1128 calls via Auto, 0 Ozaki (-); Ozaki 0% of flops; Auto 0.000 s, C -= T 0.000 s

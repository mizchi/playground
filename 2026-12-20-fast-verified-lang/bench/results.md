scale = 1、10 回のうち最速 (ミリ秒)。括弧内は rust-hand (変種は元の題材の rust-hand) との比。CPU: Intel(R) Xeon(R) Processor @ 2.30GHz

| 題材 | lean-native | inlean | verus | rust-hand | 結果が一致 |
|---|---:|---:|---:|---:|---|
| collatz | 141 (1.0x) | 142 (1.0x) | 145 (1.0x) | 144 (1.0x) | yes |
| sieve | 304 (5.4x) | 294 (5.2x) | 48 (0.9x) | 56 (1.0x) | yes |
| sieve-bytes | 71 (1.3x) | 108 (1.9x) | — | — | yes |
| tree | 267 (0.5x) | 300 (0.5x) | 495 (0.9x) | 555 (1.0x) | yes |
| search | 1541 (2.7x) | 1822 (3.2x) | 496 (0.9x) | 578 (1.0x) | yes |
| sort | 208 (2.6x) | 254 (3.2x) | 78 (1.0x) | 79 (1.0x) | yes |
| sieve-vec | — | 345 (6.2x) | — | — | yes |
| search-vec | — | 744 (1.3x) | — | — | yes |
| sort-std | — | — | — | 19 (0.2x) | yes |

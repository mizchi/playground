scale = 1、10 回のうち最速 (ミリ秒)。括弧内は rust-hand (変種は元の題材の rust-hand) との比。CPU: Intel(R) Xeon(R) Processor @ 2.30GHz

| 題材 | lean-native | inlean | rust-hand | 結果が一致 |
|---|---:|---:|---:|---|
| collatz | 142 (1.0x) | 145 (1.0x) | 145 (1.0x) | yes |
| sieve | 206 (6.6x) | 184 (5.9x) | 31 (1.0x) | yes |
| sieve-bytes | 82 (2.6x) | 113 (3.6x) | — | yes |
| tree | 215 (0.4x) | 242 (0.5x) | 503 (1.0x) | yes |
| search | 1068 (2.1x) | 2054 (4.0x) | 509 (1.0x) | yes |
| sort | 195 (2.5x) | 283 (3.7x) | 77 (1.0x) | yes |
| sieve-vec | — | 352 (11.4x) | — | yes |
| search-vec | — | 634 (1.2x) | — | yes |
| sort-std | — | — | 17 (0.2x) | yes |

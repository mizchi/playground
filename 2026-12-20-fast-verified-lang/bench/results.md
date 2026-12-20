scale = 1、10 回のうち最速 (ミリ秒)。括弧内は rust-hand (変種は元の題材の rust-hand) との比。CPU: Intel(R) Xeon(R) Processor @ 2.30GHz

| 題材 | lean-native | inlean | verus | moonbit | rust-hand | 結果が一致 |
|---|---:|---:|---:|---:|---:|---|
| collatz | 145 (1.0x) | 142 (1.0x) | 145 (1.0x) | 205 (1.4x) | 145 (1.0x) | yes |
| sieve | 163 (5.3x) | 153 (4.9x) | 40 (1.3x) | 59 (1.9x) | 31 (1.0x) | yes |
| sieve-bytes | 83 (2.7x) | 105 (3.4x) | — | — | — | yes |
| tree | 198 (0.4x) | 168 (0.4x) | 512 (1.2x) | 326 (0.7x) | 445 (1.0x) | yes |
| search | 1060 (2.1x) | 1375 (2.7x) | 510 (1.0x) | 451 (0.9x) | 517 (1.0x) | yes |
| sort | 196 (2.6x) | 228 (3.0x) | 76 (1.0x) | 88 (1.2x) | 76 (1.0x) | yes |
| sieve-vec | — | 341 (11.0x) | — | — | — | yes |
| search-vec | — | 587 (1.1x) | — | — | — | yes |
| sort-std | — | — | — | — | 16 (0.2x) | yes |
| collatz-u64 | — | — | — | 194 (1.3x) | — | yes |

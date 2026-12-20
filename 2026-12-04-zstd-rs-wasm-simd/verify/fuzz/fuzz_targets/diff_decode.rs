//! 任意入力の復号結果 (出力・エラーの種類) が base と simd で一致することを調べる。
//! パニックは libFuzzer がそのまま検出する。
//! 先頭 1 バイトで、上限付き・既存内容ありの decompress も混ぜる。

#![no_main]

use libfuzzer_sys::fuzz_target;
use verify::{decode_both, decompress_bounded_both};

fuzz_target!(|data: &[u8]| {
    let (base, simd) = decode_both(data);
    assert_eq!(base, simd, "decode の結果が base と異なる");
    if let Some((&selector, rest)) = data.split_first() {
        let prefix = &[0xAAu8; 7][..usize::from(selector & 7).min(7)];
        let max = usize::from(selector >> 3) * 1024 + usize::from(selector);
        let (base, simd) = decompress_bounded_both(rest, prefix, max);
        assert_eq!(base, simd, "decompress(上限付き) の結果が base と異なる");
    }
});

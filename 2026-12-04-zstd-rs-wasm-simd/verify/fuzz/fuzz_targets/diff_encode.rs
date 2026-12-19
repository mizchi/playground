//! 圧縮出力が base とバイト単位で同一で、simd の復号器で元に戻ることを調べる。

#![no_main]

use libfuzzer_sys::fuzz_target;
use verify::{Outcome, decode_both, encode_both};

fuzz_target!(|data: &[u8]| {
    let flags = data.first().copied().unwrap_or(0);
    let (base, simd) = encode_both(data, flags & 1 != 0, flags & 2 != 0);
    assert_eq!(base, simd, "圧縮出力が base と異なる");
    let Outcome::Ok(frame) = simd else { panic!("encode がエラー: {simd:?}") };
    let (_, decoded) = decode_both(&frame);
    assert_eq!(decoded, Outcome::Ok(data.to_vec()), "ラウンドトリップで元に戻らない");
});

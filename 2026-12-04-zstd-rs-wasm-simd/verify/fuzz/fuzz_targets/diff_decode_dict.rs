//! 辞書付き復号の結果が base と simd で一致することを調べる。
//! 入力の先頭 2 バイトで辞書の長さを決め、残りを辞書と本体に分ける。

#![no_main]

use libfuzzer_sys::fuzz_target;
use verify::decode_dict_both;

fuzz_target!(|data: &[u8]| {
    if data.len() < 2 {
        return;
    }
    let dict_len = usize::from(u16::from_le_bytes([data[0], data[1]])).min(data.len() - 2);
    let (dict, input) = data[2..].split_at(dict_len);
    let (base, simd) = decode_dict_both(input, dict);
    assert_eq!(base, simd, "decode_using_dictionary の結果が base と異なる");
});

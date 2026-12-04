//! base (upstream) と simd (パッチ適用後) の差分テスト。
//!
//! 公式 C 実装で作った正常なフレームと、それを壊したフレームを両方に復号させ、
//! 結果 (成功時の出力、エラーの種類、パニックの有無) が完全に一致することを確かめる。
//! 圧縮側は、出力のバイト列が base と同一であることを確かめる。
//!
//! ケース数は `PROPTEST_CASES` で変えられる (既定 256)。
//! 公式 C 実装を使うため、ネイティブでのみ実行する。

#![cfg(not(target_family = "wasm"))]

mod common;

use std::sync::OnceLock;

use common::{agree, data, expect_ok, mutations};
use proptest::prelude::*;
use proptest::test_runner::TestCaseError;
use verify::{
    Outcome, decode_both, decode_dict_both, decompress_bounded_both, encode_both,
    encode_dict_both, mutate, synth,
};
use zstd::stream::raw::CParameter;

/// 公式 C 実装の圧縮パラメータ
#[derive(Debug, Clone)]
struct CParams {
    level: i32,
    checksum: bool,
    content_size: bool,
    window_log: Option<u32>,
    long_distance: bool,
}

fn cparams() -> impl Strategy<Value = CParams> {
    (
        prop_oneof![Just(-7), Just(-1), 1..=9, Just(12), Just(19)],
        any::<bool>(),
        any::<bool>(),
        prop::option::of(10u32..=20),
        prop::bool::weighted(0.2),
    )
        .prop_map(|(level, checksum, content_size, window_log, long_distance)| CParams {
            level,
            checksum,
            content_size,
            window_log,
            long_distance,
        })
}

fn c_compress(data: &[u8], p: &CParams, dictionary: Option<&[u8]>) -> Vec<u8> {
    let mut c = match dictionary {
        Some(d) => zstd::bulk::Compressor::with_dictionary(p.level, d),
        None => zstd::bulk::Compressor::new(p.level),
    }
    .expect("compressor");
    c.set_parameter(CParameter::ChecksumFlag(p.checksum)).unwrap();
    c.set_parameter(CParameter::ContentSizeFlag(p.content_size)).unwrap();
    if let Some(w) = p.window_log {
        c.set_parameter(CParameter::WindowLog(w)).unwrap();
    }
    c.set_parameter(CParameter::EnableLongDistanceMatching(p.long_distance)).unwrap();
    c.compress(data).expect("compress")
}

/// 公式 C 実装で学習した整形済み辞書 (全ケースで共有する)
fn dictionary() -> &'static [u8] {
    static DICT: OnceLock<Vec<u8>> = OnceLock::new();
    DICT.get_or_init(|| {
        let samples: Vec<Vec<u8>> = (0..300).map(|i| synth(0xD1C7 + i, 300 + (i as usize * 37) % 3000)).collect();
        zstd::dict::from_samples(&samples, 16 * 1024).expect("train dictionary")
    })
}

// ---- 性質 ----

proptest! {
    #![proptest_config(common::config())]

    /// 圧縮出力が base とバイト単位で同一で、公式 C 実装と simd の復号器で元に戻る
    #[test]
    fn encoder_output_identical_and_round_trips(input in data(), wcs: bool, wck: bool) {
        let (b, s) = encode_both(&input, wcs, wck);
        agree("encode", &b, &s)?;
        let Outcome::Ok(frame) = s else { return Err(TestCaseError::fail("encode がエラー")) };
        let by_c = zstd::bulk::decompress(&frame, input.len()).map_err(|e| TestCaseError::fail(format!("C: {e}")))?;
        prop_assert!(by_c == input, "C 実装で元に戻らない");
        let (b, s) = decode_both(&frame);
        expect_ok("simd decode", &s, &input)?;
        agree("decode", &b, &s)?;
    }

    /// 辞書付き圧縮も base と同一で、元に戻る
    #[test]
    fn dictionary_encoder_output_identical(input in data()) {
        let dict = dictionary();
        let (b, s) = encode_dict_both(&input, dict);
        agree("encode_using_dictionary", &b, &s)?;
        let Outcome::Ok(frame) = s else { return Err(TestCaseError::fail("encode がエラー")) };
        let (b, s) = decode_dict_both(&frame, dict);
        expect_ok("simd decode_using_dictionary", &s, &input)?;
        agree("decode_using_dictionary", &b, &s)?;
    }

    /// 公式 C 実装の正常なフレームを元に戻せる
    #[test]
    fn reference_frames_decode(input in data(), p in cparams()) {
        let frame = c_compress(&input, &p, None);
        let (b, s) = decode_both(&frame);
        expect_ok("simd", &s, &input)?;
        agree("decode", &b, &s)?;
    }

    /// 公式 C 実装のフレームを壊しても、base と同じ結果 (同じエラー) になり、パニックしない
    #[test]
    fn mutated_reference_frames_agree(input in data(), p in cparams(), m in mutations()) {
        let mut frame = c_compress(&input, &p, None);
        mutate(&mut frame, &m);
        let (b, s) = decode_both(&frame);
        agree("decode(mutated)", &b, &s)?;
    }

    /// 自前の圧縮器のフレームを壊した場合も同様
    #[test]
    fn mutated_own_frames_agree(input in data(), m in mutations()) {
        let mut frame = zstd_base::encoder::encode(&input).expect("encode");
        mutate(&mut frame, &m);
        let (b, s) = decode_both(&frame);
        agree("decode(mutated own)", &b, &s)?;
    }

    /// 辞書付きフレーム (正常・破損) を base と同じに復号する。
    /// 辞書の末尾をまたぐマッチの経路を通る
    #[test]
    fn dictionary_frames_agree(input in data(), p in cparams(), m in prop::collection::vec(any::<(usize, u8)>(), 0..4)) {
        let dict = dictionary();
        let mut frame = c_compress(&input, &p, Some(dict));
        let intact = m.is_empty();
        for (pos, v) in m {
            let n = frame.len();
            frame[pos % n] = v;
        }
        let (b, s) = decode_dict_both(&frame, dict);
        if intact {
            expect_ok("simd (intact)", &s, &input)?;
        }
        agree("decode_using_dictionary", &b, &s)?;
    }

    /// 辞書付きフレームを連結しても、2 つ目以降のフレームが辞書を正しく参照する
    /// (フレームの先頭位置 `frame_start` を使う距離計算の検証)
    #[test]
    fn dictionary_multi_frame_agree(a in data(), b in data(), p in cparams()) {
        let dict = dictionary();
        let mut input = c_compress(&a, &p, Some(dict));
        input.extend(c_compress(&b, &p, Some(dict)));
        let (base, simd) = decode_dict_both(&input, dict);
        let mut expected = a.clone();
        expected.extend_from_slice(&b);
        expect_ok("simd (2 frames)", &simd, &expected)?;
        agree("decode_using_dictionary(2 frames)", &base, &simd)?;
    }

    /// 辞書 ID を省いた辞書参照フレームを、辞書なしで別のフレームの後ろに置く。
    /// 辞書を指すオフセットは前のフレームの出力を読んではならない (BadOffset になる)
    #[test]
    fn offsets_do_not_reach_previous_frame(a in data(), b in data(), level in 1i32..=9) {
        let dict = dictionary();
        let mut c = zstd::bulk::Compressor::with_dictionary(level, dict).unwrap();
        c.set_parameter(CParameter::DictIdFlag(false)).unwrap();
        let mut input = zstd_base::encoder::encode(&a).unwrap();
        input.extend(c.compress(&b).unwrap());
        let (base, simd) = decode_both(&input);
        agree("decode(dict-less 2 frames)", &base, &simd)?;
    }

    /// 上限付き・既存内容ありの decompress が、出力の上限判定とエラー時の復元まで含めて base と一致する
    #[test]
    fn bounded_decompress_agrees(
        input in data(),
        p in cparams(),
        prefix in prop::collection::vec(any::<u8>(), 0..64),
        slack in 0usize..96,
        unlimited in prop::bool::weighted(0.1),
    ) {
        let frame = c_compress(&input, &p, None);
        // 正解サイズの前後を重点的に調べる
        let max = if unlimited { usize::MAX } else { (input.len() + 48).saturating_sub(slack) };
        let (b, s) = decompress_bounded_both(&frame, &prefix, max);
        agree("decompress(bounded)", &b, &s)?;
    }

    /// マジックナンバーの後ろが任意のバイト列でも一致する
    #[test]
    fn arbitrary_after_magic_agree(tail in prop::collection::vec(any::<u8>(), 0..2048)) {
        let mut input = vec![0x28, 0xB5, 0x2F, 0xFD];
        input.extend_from_slice(&tail);
        let (b, s) = decode_both(&input);
        agree("decode(arbitrary)", &b, &s)?;
    }
}

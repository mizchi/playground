//! 公式 C 実装を使わない差分テスト。wasm32-wasip1 (+simd128) でも実行できる。
//!
//! `i8x16.swizzle` や `i8x16.bitmask` を使う分岐は wasm32 + simd128 でしか
//! コンパイルされないため、ネイティブのテストだけでは通らない。
//! ここではフレームを base の圧縮器で作り、壊したものも含めて base と比べる。
//!
//! 再生テストは、fuzz の種コーパスと見つかった入力 (`work/fuzz-corpus/`,
//! `fuzz/artifacts/`)、Silesia の断片を固定入力として使う (存在するものだけ)。

mod common;

use std::fs;
use std::path::{Path, PathBuf};

use common::{agree, data, expect_ok, mutations};
use proptest::prelude::*;
use proptest::test_runner::TestCaseError;
use verify::{Outcome, decode_both, decompress_bounded_both, encode_both, mutate};

proptest! {
    #![proptest_config(common::config())]

    /// 圧縮出力が base と同一で、両方の復号器で元に戻る
    #[test]
    fn encoder_output_identical(input in data(), wcs: bool, wck: bool) {
        let (b, s) = encode_both(&input, wcs, wck);
        agree("encode", &b, &s)?;
        let Outcome::Ok(frame) = s else { return Err(TestCaseError::fail("encode がエラー")) };
        let (b, s) = decode_both(&frame);
        expect_ok("simd decode", &s, &input)?;
        agree("decode", &b, &s)?;
    }

    /// 壊したフレームでも base と同じ結果になり、パニックしない
    #[test]
    fn mutated_frames_agree(input in data(), m in mutations()) {
        let mut frame = zstd_base::encoder::encode(&input).expect("encode");
        mutate(&mut frame, &m);
        let (b, s) = decode_both(&frame);
        agree("decode(mutated)", &b, &s)?;
    }

    /// 上限付き・既存内容ありの decompress が base と一致する
    #[test]
    fn bounded_decompress_agrees(
        input in data(),
        prefix in prop::collection::vec(any::<u8>(), 0..64),
        slack in 0usize..96,
    ) {
        let frame = zstd_base::encoder::encode(&input).expect("encode");
        let max = (input.len() + 48).saturating_sub(slack);
        let (b, s) = decompress_bounded_both(&frame, &prefix, max);
        agree("decompress(bounded)", &b, &s)?;
    }
}

/// 設定したケース数が実際に回っていることを表示する (wasm で環境変数が効くかの確認用)
#[test]
fn proptest_runs_configured_cases() {
    use std::sync::atomic::{AtomicU32, Ordering};
    static CASES: AtomicU32 = AtomicU32::new(0);
    let mut runner = proptest::test_runner::TestRunner::new(common::config());
    runner
        .run(&any::<u8>(), |_| {
            CASES.fetch_add(1, Ordering::Relaxed);
            Ok(())
        })
        .unwrap();
    let cases = CASES.load(Ordering::Relaxed);
    eprintln!("proptest cases: {cases}");
    assert_eq!(cases, common::config().cases);
}

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn files_in(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut files: Vec<PathBuf> = entries.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.is_file()).collect();
    files.sort();
    files
}

/// fuzz の種コーパスと発見済み入力を、base と同じに復号する
#[test]
fn replay_fuzz_inputs() {
    let mut count = 0;
    for dir in ["work/fuzz-corpus/diff_decode", "verify/fuzz/artifacts/diff_decode", "verify/fuzz/corpus/diff_decode"] {
        for path in files_in(&root().join(dir)) {
            let input = fs::read(&path).unwrap();
            let (b, s) = decode_both(&input);
            if let Err(e) = agree("replay", &b, &s) {
                panic!("{}: {e}", path.display());
            }
            if let Some((&selector, rest)) = input.split_first() {
                let prefix = &[0xAAu8; 7][..usize::from(selector & 7)];
                let max = usize::from(selector >> 3) * 1024 + usize::from(selector);
                let (b, s) = decompress_bounded_both(rest, prefix, max);
                if let Err(e) = agree("replay(bounded)", &b, &s) {
                    panic!("{}: {e}", path.display());
                }
            }
            count += 1;
        }
    }
    eprintln!("replayed {count} inputs");
}

/// Silesia の各ファイル (先頭 2 MiB) で、圧縮出力が base と同一で元に戻る
#[test]
fn silesia_encode_identical() {
    let mut count = 0;
    for name in ["dickens", "mozilla", "nci", "ooffice", "samba", "xml"] {
        let Ok(mut input) = fs::read(root().join("corpus").join(name)) else { continue };
        input.truncate(2 << 20);
        let (b, s) = encode_both(&input, true, true);
        if let Err(e) = agree(name, &b, &s) {
            panic!("{e}");
        }
        let Outcome::Ok(frame) = s else { unreachable!() };
        let (_, decoded) = decode_both(&frame);
        if let Err(e) = expect_ok(name, &decoded, &input) {
            panic!("{e}");
        }
        count += 1;
    }
    eprintln!("checked {count} files");
}

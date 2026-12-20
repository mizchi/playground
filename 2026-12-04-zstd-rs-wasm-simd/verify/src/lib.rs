//! base と simd の実行結果を、パニックも含めて比較するための補助。
//!
//! テスト (`tests/`) と fuzz ターゲット (`fuzz/`) の両方から使う。

use std::fmt::Debug;
use std::panic::{self, AssertUnwindSafe};

pub use zstd_base as base;
pub use zstd_simd as simd;

/// 1 回の呼び出しの結果。エラーとパニックのメッセージは Debug 表現で比べる。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Ok(Vec<u8>),
    Err(String),
    Panic(String),
}

impl Outcome {
    pub fn is_panic(&self) -> bool {
        matches!(self, Outcome::Panic(_))
    }
}

/// `f` を実行し、パニックを捕まえて [`Outcome`] にする。
pub fn run<E: Debug>(f: impl FnOnce() -> Result<Vec<u8>, E>) -> Outcome {
    match panic::catch_unwind(AssertUnwindSafe(f)) {
        Ok(Ok(bytes)) => Outcome::Ok(bytes),
        Ok(Err(e)) => Outcome::Err(format!("{e:?}")),
        Err(payload) => Outcome::Panic(
            payload
                .downcast_ref::<&str>()
                .map(|s| s.to_string())
                .or_else(|| payload.downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "<non-string panic>".to_string()),
        ),
    }
}

/// `decoder::decode` を両方で実行する。
pub fn decode_both(input: &[u8]) -> (Outcome, Outcome) {
    (
        run(|| base::decoder::decode(input)),
        run(|| simd::decoder::decode(input)),
    )
}

/// `decoder::decode_using_dictionary` を両方で実行する。
pub fn decode_dict_both(input: &[u8], dictionary: &[u8]) -> (Outcome, Outcome) {
    (
        run(|| base::decoder::decode_using_dictionary(input, dictionary)),
        run(|| simd::decoder::decode_using_dictionary(input, dictionary)),
    )
}

/// `Decoder::decompress` を、既存の内容 `prefix` を持つ出力へ上限付きで追記して比べる。
///
/// エラー時も含め、呼び出し後の出力バッファ全体を結果とする
/// (「エラー時は呼び出し前の内容に戻る」という契約も同時に比べるため)。
pub fn decompress_bounded_both(input: &[u8], prefix: &[u8], max_output_size: usize) -> (Outcome, Outcome) {
    fn tag<E: Debug>(r: Result<(), E>, out: Vec<u8>) -> Result<Vec<u8>, String> {
        match r {
            Ok(()) => Ok(out),
            Err(e) => Err(format!("{e:?} / output={:?}", out)),
        }
    }
    (
        run(|| {
            let mut out = prefix.to_vec();
            let r = base::decoder::Decoder::new().decompress(input, &mut out, max_output_size);
            tag(r, out)
        }),
        run(|| {
            let mut out = prefix.to_vec();
            let r = simd::decoder::Decoder::new().decompress(input, &mut out, max_output_size);
            tag(r, out)
        }),
    )
}

/// `encoder::encode_with_options` を両方で実行する。
pub fn encode_both(input: &[u8], write_content_size: bool, write_checksum: bool) -> (Outcome, Outcome) {
    (
        run(|| {
            base::encoder::encode_with_options(
                input,
                base::encoder::EncoderOptions { write_content_size, write_checksum },
            )
        }),
        run(|| {
            simd::encoder::encode_with_options(
                input,
                simd::encoder::EncoderOptions { write_content_size, write_checksum },
            )
        }),
    )
}

/// `encoder::encode_using_dictionary` を両方で実行する。
pub fn encode_dict_both(input: &[u8], dictionary: &[u8]) -> (Outcome, Outcome) {
    (
        run(|| base::encoder::encode_using_dictionary(input, dictionary)),
        run(|| simd::encoder::encode_using_dictionary(input, dictionary)),
    )
}

/// 決定的な擬似乱数 (xorshift64*)。大きな入力を種から安く作るために使う。
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng(seed | 1)
    }
    pub fn next_u64(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    pub fn below(&mut self, n: usize) -> usize {
        (self.next_u64() % n as u64) as usize
    }
}

/// 圧縮で短いオフセット・長いマッチ・リテラルが混ざるような入力を種から作る。
///
/// 周期 1〜40 の繰り返し、過去の部分のコピー、乱数バイト、少ない文字種のテキストを
/// 区間ごとに切り替える。wildcopy のオフセット 16 前後の境界を通りやすくする。
pub fn synth(seed: u64, len: usize) -> Vec<u8> {
    let mut rng = Rng::new(seed);
    let mut out = Vec::with_capacity(len);
    while out.len() < len {
        let segment = 1 + rng.below(600);
        match rng.below(4) {
            0 => {
                let period = 1 + rng.below(40);
                let pattern: Vec<u8> = (0..period).map(|_| rng.next_u64() as u8).collect();
                for i in 0..segment {
                    out.push(pattern[i % period]);
                }
            }
            1 if !out.is_empty() => {
                let back = 1 + rng.below(out.len().min(70_000));
                let from = out.len() - back;
                for i in 0..segment {
                    let b = out[from + i];
                    out.push(b);
                }
            }
            2 => out.extend((0..segment).map(|_| rng.next_u64() as u8)),
            _ => out.extend((0..segment).map(|_| b"abcde \n"[rng.below(7)])),
        }
    }
    out.truncate(len);
    out
}

/// 壊し方。位置は入力長で割った余りを使う。
#[derive(Debug, Clone)]
pub enum Mutation {
    /// 1 バイトの 1 ビットを反転する
    Flip(usize, u8),
    /// 1 バイトを書き換える
    Set(usize, u8),
    /// 末尾を切り詰める
    Truncate(usize),
    /// 区間を消す
    Delete(usize, usize),
    /// 区間を複製して直後に挿入する
    Duplicate(usize, usize),
}

pub fn mutate(input: &mut Vec<u8>, mutations: &[Mutation]) {
    for m in mutations {
        if input.is_empty() {
            return;
        }
        let n = input.len();
        match *m {
            Mutation::Flip(p, bit) => input[p % n] ^= 1 << (bit % 8),
            Mutation::Set(p, v) => input[p % n] = v,
            Mutation::Truncate(p) => input.truncate(p % n),
            Mutation::Delete(p, l) => {
                let s = p % n;
                let e = (s + l % 64).min(n);
                input.drain(s..e);
            }
            Mutation::Duplicate(p, l) => {
                let s = p % n;
                let e = (s + l % 64).min(n);
                let copy = input[s..e].to_vec();
                input.splice(e..e, copy);
            }
        }
    }
}

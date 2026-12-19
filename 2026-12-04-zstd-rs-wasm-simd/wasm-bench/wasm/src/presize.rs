//! 復号前に展開後のサイズを見積もり、出力の事前確保量を決める。
//!
//! フレームヘッダーの Frame_Content_Size (FCS) は入力が自由に宣言できる値なので、
//! それだけを信じると「FCS = 1 GiB と書いただけの 16 バイトの入力」で 1 GiB を
//! 確保してしまう (wasm の線形メモリは縮まないので、確保した分はそのまま残る)。
//!
//! そこでブロックヘッダー (3 バイト) を中身を復号せずにたどり、
//! そのフレームが展開しうる上限を求める (RFC 8878 Section 3.1.1.2)。
//!
//! - Raw / RLE ブロック: 展開後のサイズはヘッダーの値そのもの
//! - Compressed ブロック: 展開後は Block_Maximum_Size (128 KiB) 以下
//!
//! 事前確保量は min(FCS, ブロックからの上限) とする。FCS が無いフレームでは
//! ブロックからの上限を使う。ブロックからの上限は「そのバイト数の入力が正当に
//! 展開しうる最大量」なので、嘘の FCS だけでは確保量を増やせない。
//! 見積もりは確保量にしか使わず、復号の正しさには影響しない。

/// 事前確保量の上限
const MAX_PRESIZE: u64 = 1 << 30;
/// 最終ブロックの手前でデコーダーが追加予約しないよう、ブロック上限 + 余白を足す
const PRESIZE_SLACK: u64 = 128 * 1024 + 64;
/// Block_Maximum_Size の上限 (RFC 8878 Section 3.1.1.2.3)
const BLOCK_MAX: u64 = 128 * 1024;

const ZSTD_MAGIC: u32 = 0xFD2F_B528;

/// 入力全体 (複数フレーム可) の事前確保量を返す。見積もれなければ 0。
pub(crate) fn capacity_for(input: &[u8]) -> usize {
    let estimate = estimate_output_size(input);
    if estimate == 0 {
        return 0;
    }
    (estimate.min(MAX_PRESIZE) + PRESIZE_SLACK) as usize
}

/// 各フレームの min(FCS, ブロックからの上限) の合計を返す。
///
/// 途中で壊れた・未知のフレームに当たったら、そこまでの合計を返す
/// (復号自体はデコーダーがエラーにする)。
pub(crate) fn estimate_output_size(mut input: &[u8]) -> u64 {
    let mut total = 0u64;
    while input.len() >= 4 {
        let magic = u32::from_le_bytes([input[0], input[1], input[2], input[3]]);
        if magic & 0xFFFF_FFF0 == 0x184D_2A50 {
            // skippable フレーム: マジック + 4 バイトのサイズ + 本体
            let Some(size) = input.get(4..8) else { break };
            let size = u32::from_le_bytes([size[0], size[1], size[2], size[3]]) as usize;
            let Some(rest) = input.get(8usize.saturating_add(size)..) else { break };
            input = rest;
            continue;
        }
        if magic != ZSTD_MAGIC {
            break;
        }
        let Some((frame, rest)) = scan_frame(input) else { break };
        total = total.saturating_add(frame);
        input = rest;
    }
    total
}

/// 1 フレームのヘッダーとブロックヘッダーを読み、(見積もり, 残りの入力) を返す。
fn scan_frame(input: &[u8]) -> Option<(u64, &[u8])> {
    let fhd = *input.get(4)?;
    let single_segment = fhd & 0x20 != 0;
    let has_checksum = fhd & 0x04 != 0;
    let did_size = [0usize, 1, 2, 4][usize::from(fhd & 3)];
    let fcs_size = match fhd >> 6 {
        0 if single_segment => 1,
        0 => 0,
        1 => 2,
        2 => 4,
        _ => 8,
    };
    let fcs_at = 5 + usize::from(!single_segment) + did_size;
    let fcs = if fcs_size == 0 {
        None
    } else {
        let bytes = input.get(fcs_at..fcs_at + fcs_size)?;
        let value = bytes.iter().rev().fold(0u64, |v, &b| (v << 8) | u64::from(b));
        Some(if fcs_size == 2 { value + 256 } else { value })
    };

    let mut at = fcs_at + fcs_size;
    let mut bound = 0u64;
    loop {
        let header = input.get(at..at + 3)?;
        let header = u32::from(header[0]) | u32::from(header[1]) << 8 | u32::from(header[2]) << 16;
        let last = header & 1 != 0;
        let size = u64::from(header >> 3);
        let (content, produced) = match (header >> 1) & 3 {
            0 => (size, size),      // Raw
            1 => (1, size),         // RLE
            2 => (size, BLOCK_MAX), // Compressed
            _ => return None,       // Reserved
        };
        bound = bound.saturating_add(produced);
        at = at.checked_add(3 + content as usize)?;
        if last {
            break;
        }
    }
    if has_checksum {
        at += 4;
    }
    let estimate = fcs.map_or(bound, |fcs| fcs.min(bound));
    Some((estimate, input.get(at..).unwrap_or(&[])))
}

#[cfg(test)]
mod tests {
    use super::*;
    use shiguredo_zstd::{decoder, encoder};

    /// FCS = 1 GiB を宣言し、中身は空の Raw ブロック 1 つだけのフレーム (16 バイト)
    fn fcs_bomb(fcs: u64) -> Vec<u8> {
        let mut f = vec![0x28, 0xB5, 0x2F, 0xFD, 0xE0];
        f.extend_from_slice(&fcs.to_le_bytes());
        f.extend_from_slice(&[0x01, 0x00, 0x00]);
        f
    }

    #[test]
    fn declared_size_alone_does_not_inflate_capacity() {
        let bomb = fcs_bomb(1 << 30);
        assert_eq!(bomb.len(), 16);
        assert_eq!(estimate_output_size(&bomb), 0);
        assert_eq!(capacity_for(&bomb), 0);
        assert!(decoder::decode(&bomb).is_err());
    }

    fn sample(seed: u64, len: usize) -> Vec<u8> {
        let mut x = seed | 1;
        let mut out = Vec::with_capacity(len);
        while out.len() < len {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            // 繰り返しと乱数を混ぜ、Raw / RLE / Compressed ブロックがすべて出るようにする
            match x % 4 {
                0 => out.extend(std::iter::repeat_n((x >> 8) as u8, (x >> 16) as usize % 3000)),
                1 => out.extend((0..(x >> 16) as usize % 2000).map(|i| (x >> (i % 56)) as u8)),
                _ => out.extend(b"lorem ipsum dolor sit amet ".iter().cycle().take((x >> 16) as usize % 5000)),
            }
        }
        out.truncate(len);
        out
    }

    /// 見積もりは実際のサイズ以上で、FCS があれば正確。事前確保した容量で再確保が起きない
    #[test]
    fn estimate_covers_actual_size_without_reallocation() {
        let sizes = [0usize, 1, 100, 4096, 131_071, 131_072, 131_073, 300_000, 1_000_000];
        for (i, &len) in sizes.iter().enumerate() {
            let data = sample(i as u64 + 7, len);
            for write_content_size in [true, false] {
                let options = encoder::EncoderOptions { write_content_size, write_checksum: i % 2 == 0 };
                let frame = encoder::encode_with_options(&data, options).unwrap();
                let estimate = estimate_output_size(&frame);
                assert!(estimate >= len as u64, "len={len} estimate={estimate}");
                if write_content_size {
                    assert_eq!(estimate, len as u64, "FCS ありなら正確");
                } else {
                    let blocks = (len as u64).div_ceil(BLOCK_MAX).max(1);
                    assert!(estimate <= len as u64 + blocks * BLOCK_MAX);
                }
                let capacity = capacity_for(&frame);
                let mut out = Vec::with_capacity(capacity);
                decoder::Decoder::new().decompress(&frame, &mut out, usize::MAX).unwrap();
                assert_eq!(out, data);
                if len > 0 {
                    assert_eq!(out.capacity(), capacity, "len={len}: 再確保が起きた");
                }
            }
        }
    }

    /// 複数フレームと skippable フレームを合計する
    #[test]
    fn sums_multiple_frames_and_skips_skippable() {
        let a = sample(1, 50_000);
        let b = sample(2, 200_000);
        let mut input = vec![0x50, 0x2A, 0x4D, 0x18, 3, 0, 0, 0, 9, 9, 9];
        input.extend(encoder::encode(&a).unwrap());
        encoder::append_frame(&b, &mut input).unwrap();
        let estimate = estimate_output_size(&input);
        assert!(estimate >= (a.len() + b.len()) as u64);
        assert!(estimate <= (a.len() + b.len()) as u64 + 2 * BLOCK_MAX);
    }

    /// 壊れた入力でもパニックしない (見積もりは何でもよい)
    #[test]
    fn never_panics_on_truncated_or_corrupted_input() {
        let frame = encoder::encode(&sample(3, 300_000)).unwrap();
        for cut in 0..frame.len().min(64) {
            estimate_output_size(&frame[..cut]);
        }
        let mut x = 0x9E37_79B9_7F4A_7C15u64;
        for _ in 0..20_000 {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            let mut f = frame[..64].to_vec();
            f[4 + (x as usize % 60)] = (x >> 32) as u8;
            capacity_for(&f);
        }
        capacity_for(&[0xFF; 3]);
        capacity_for(&[0x5F, 0x2A, 0x4D, 0x18, 0xFF, 0xFF, 0xFF, 0xFF]);
    }
}

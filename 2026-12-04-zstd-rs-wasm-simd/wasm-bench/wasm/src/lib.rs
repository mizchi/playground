//! upstream の wasm-bench/wasm と同じ薄いラッパー (ruzstd 比較は省く)。
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn compress(input: &[u8]) -> Result<Vec<u8>, JsValue> {
    shiguredo_zstd::encoder::encode(input)
        .map_err(|error| JsValue::from_str(&format!("compression failed: {error}")))
}

/// Zstandard フレームを復号する。
#[cfg(not(feature = "presize"))]
#[wasm_bindgen]
pub fn decompress(input: &[u8]) -> Result<Vec<u8>, JsValue> {
    shiguredo_zstd::decoder::decode(input)
        .map_err(|error| JsValue::from_str(&format!("decompression failed: {error}")))
}

/// Zstandard フレームを復号する。Frame_Content_Size があれば出力を一度に確保する。
#[cfg(feature = "presize")]
#[wasm_bindgen]
pub fn decompress(input: &[u8]) -> Result<Vec<u8>, JsValue> {
    glue::decode_presized(input)
}

// ---------------------------------------------------------------------------
// wasm-bindgen 境界の実験 (feature "glue")
// ---------------------------------------------------------------------------

#[cfg(feature = "glue")]
mod glue {
    use std::cell::RefCell;
    use wasm_bindgen::prelude::*;

    /// 事前確保に使う Frame_Content_Size の上限。宣言値は入力由来なので、
    /// 巨大な値を宣言しただけの小さな入力で大きく確保しないよう上限を設ける
    const MAX_PRESIZE: u64 = 1 << 30;
    /// 最終ブロックの手前でデコーダーが追加予約しないよう、ブロック上限 + 余白を足す
    const PRESIZE_SLACK: usize = 128 * 1024 + 64;

    /// 先頭フレームの Frame_Content_Size を読む (RFC 8878 Section 3.1.1.1)。
    /// 宣言がない・壊れている場合は None。
    fn frame_content_size(input: &[u8]) -> Option<u64> {
        if input.len() < 5 || u32::from_le_bytes(input[..4].try_into().ok()?) != 0xFD2F_B528 {
            return None;
        }
        let fhd = input[4];
        let single_segment = fhd & 0x20 != 0;
        let fcs_flag = fhd >> 6;
        let did_size = [0usize, 1, 2, 4][usize::from(fhd & 3)];
        let fcs_size = match fcs_flag {
            0 if single_segment => 1,
            0 => return None,
            1 => 2,
            2 => 4,
            _ => 8,
        };
        let at = 5 + usize::from(!single_segment) + did_size;
        let bytes = input.get(at..at + fcs_size)?;
        let mut value = 0u64;
        for (i, &b) in bytes.iter().enumerate() {
            value |= u64::from(b) << (8 * i);
        }
        Some(if fcs_size == 2 { value + 256 } else { value })
    }

    pub(crate) fn decode_presized(input: &[u8]) -> Result<Vec<u8>, JsValue> {
        if input.is_empty() {
            return Err(JsValue::from_str("decompression failed: empty input"));
        }
        let capacity = frame_content_size(input)
            .filter(|&n| n <= MAX_PRESIZE)
            .map_or(0, |n| n as usize + PRESIZE_SLACK);
        let mut output = Vec::with_capacity(capacity);
        shiguredo_zstd::decoder::Decoder::new()
            .decompress(input, &mut output, usize::MAX)
            .map_err(|error| JsValue::from_str(&format!("decompression failed: {error}")))?;
        Ok(output)
    }

    /// Frame_Content_Size で出力を一度に確保してから復号する (戻り値の形は decompress と同じ)。
    #[wasm_bindgen]
    pub fn decompress_presized(input: &[u8]) -> Result<Vec<u8>, JsValue> {
        decode_presized(input)
    }

    /// 診断用: 復号して長さだけを返す (JS へのコピーを除いた時間を測る)。
    #[wasm_bindgen]
    pub fn decompress_len(input: &[u8]) -> Result<usize, JsValue> {
        decode_presized(input).map(|v| v.len())
    }

    thread_local! {
        /// JS 側の view が生きている間、出力を保持する
        static OUTPUTS: RefCell<Vec<Option<Vec<u8>>>> = const { RefCell::new(Vec::new()) };
    }

    /// 復号結果を wasm 側に保持し、ハンドルを返す (zero-copy view 用)。
    #[wasm_bindgen]
    pub fn decompress_keep(input: &[u8]) -> Result<u32, JsValue> {
        let output = decode_presized(input)?;
        OUTPUTS.with_borrow_mut(|slots| {
            let slot = slots.iter().position(Option::is_none).unwrap_or_else(|| {
                slots.push(None);
                slots.len() - 1
            });
            slots[slot] = Some(output);
            Ok(slot as u32)
        })
    }

    #[wasm_bindgen]
    pub fn output_ptr(handle: u32) -> u32 {
        OUTPUTS.with_borrow(|s| s[handle as usize].as_ref().map_or(0, |v| v.as_ptr() as u32))
    }

    #[wasm_bindgen]
    pub fn output_len(handle: u32) -> u32 {
        OUTPUTS.with_borrow(|s| s[handle as usize].as_ref().map_or(0, |v| v.len() as u32))
    }

    #[wasm_bindgen]
    pub fn output_free(handle: u32) {
        OUTPUTS.with_borrow_mut(|s| s[handle as usize] = None);
    }
}

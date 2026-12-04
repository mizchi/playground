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

/// Zstandard フレームを復号する。展開後のサイズを見積もれれば出力を一度に確保する。
#[cfg(feature = "presize")]
#[wasm_bindgen]
pub fn decompress(input: &[u8]) -> Result<Vec<u8>, JsValue> {
    glue::decode_presized(input)
}

#[cfg(any(feature = "glue", test))]
mod presize;

// ---------------------------------------------------------------------------
// wasm-bindgen 境界の実験 (feature "glue")
// ---------------------------------------------------------------------------

#[cfg(feature = "glue")]
mod glue {
    use std::cell::RefCell;
    use wasm_bindgen::prelude::*;

    use crate::presize::capacity_for;

    pub(crate) fn decode_presized(input: &[u8]) -> Result<Vec<u8>, JsValue> {
        if input.is_empty() {
            return Err(JsValue::from_str("decompression failed: empty input"));
        }
        let mut output = Vec::with_capacity(capacity_for(input));
        shiguredo_zstd::decoder::Decoder::new()
            .decompress(input, &mut output, usize::MAX)
            .map_err(|error| JsValue::from_str(&format!("decompression failed: {error}")))?;
        Ok(output)
    }

    /// 展開後のサイズを見積もって出力を一度に確保してから復号する (戻り値の形は decompress と同じ)。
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

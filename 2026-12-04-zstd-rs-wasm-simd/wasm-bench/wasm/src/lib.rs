//! upstream の wasm-bench/wasm と同じ薄いラッパー (ruzstd 比較は省く)。
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn compress(input: &[u8]) -> Result<Vec<u8>, JsValue> {
    shiguredo_zstd::encoder::encode(input)
        .map_err(|error| JsValue::from_str(&format!("compression failed: {error}")))
}

#[wasm_bindgen]
pub fn decompress(input: &[u8]) -> Result<Vec<u8>, JsValue> {
    shiguredo_zstd::decoder::decode(input)
        .map_err(|error| JsValue::from_str(&format!("decompression failed: {error}")))
}

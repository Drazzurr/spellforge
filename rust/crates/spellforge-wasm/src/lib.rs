//! WebAssembly bindings for spellforge-core. Everything goes through `invoke(name, argsJson)`
//! (see spellforge_core::api), plus a `ZipWriter` class for byte output.
//! The JS loader is engine/core-wasm.js.

use spellforge_core::api;
use spellforge_core::zip::{DosTime, Method};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = Date, js_name = now)]
    fn date_now() -> f64;
    #[wasm_bindgen(js_namespace = Math, js_name = random)]
    fn math_random() -> f64;
}

fn random_u64() -> u64 {
    let hi = (math_random() * 4_294_967_296.0) as u64;
    let lo = (math_random() * 4_294_967_296.0) as u64;
    hi << 32 | lo
}

fn host() {
    api::set_host(api::Host { now_ms: date_now, random_u64 });
}

/// Calls a core function by its JS name. `args` is a JSON array; returns JSON text, or the
/// text "undefined". Throws the function's error message.
#[wasm_bindgen]
pub fn invoke(name: &str, args: &str) -> Result<String, JsError> {
    host();
    api::invoke(name, args).map_err(|e| JsError::new(&e))
}

/// The core's version.
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Every function name `invoke` answers to, as a JSON array.
#[wasm_bindgen]
pub fn names() -> String {
    serde_json::to_string(api::NAMES).unwrap_or_default()
}

/// Builds a ZIP archive from byte arrays.
#[wasm_bindgen]
pub struct ZipWriter {
    inner: Option<spellforge_core::zip::ZipWriter>,
}

#[wasm_bindgen]
impl ZipWriter {
    #[wasm_bindgen(constructor)]
    pub fn new() -> ZipWriter {
        ZipWriter { inner: Some(spellforge_core::zip::ZipWriter::new()) }
    }

    /// Adds a file. `level` 0 stores it, 1..10 deflates it (6 is usual; PNG and JPEG files are
    /// already compressed, so store them). `mtime_ms` is the file time (ms since 1970).
    pub fn add(&mut self, name: &str, data: &[u8], level: u8, mtime_ms: f64) -> Result<(), JsError> {
        let z = self.inner.as_mut().ok_or_else(|| JsError::new("zip is already finished"))?;
        let method = if level == 0 { Method::Store } else { Method::Deflate(level) };
        z.add(name, data, method, DosTime::from_unix_ms(mtime_ms)).map_err(|e| JsError::new(&e))
    }

    /// Number of files added.
    pub fn count(&self) -> usize {
        self.inner.as_ref().map(|z| z.len()).unwrap_or(0)
    }

    /// The finished archive (the writer cannot be used after this).
    pub fn finish(&mut self) -> Result<Vec<u8>, JsError> {
        let z = self.inner.take().ok_or_else(|| JsError::new("zip is already finished"))?;
        Ok(z.finish())
    }
}

impl Default for ZipWriter {
    fn default() -> Self {
        Self::new()
    }
}

/// CRC-32 of bytes (as an unsigned number).
#[wasm_bindgen]
pub fn crc32(data: &[u8]) -> u32 {
    spellforge_core::zip::crc32(data)
}

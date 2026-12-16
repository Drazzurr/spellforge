//! Spellforge card engine core.
//!
//! The logic of the card engine that does not draw: the saved card object and its file envelopes,
//! validation, auto-frame, Scryfall import, the text-code tokenizer, and export packaging (Tabletop
//! Simulator saved objects, zip files, PNG encoding). The browser build is WebAssembly
//! (crate `spellforge-wasm`); the desktop app uses it natively (crate `spellforge-cli`).
//!
//! Behaviour follows the JS engine in engine/ exactly; see rust/tools/diff-autoframe.mjs for the
//! differential test that holds the two to the same outputs. `js` and `jsre` hold the JavaScript
//! semantics the ports rely on (number text, coercions, property order, a JS-compatible regex
//! engine). `api::invoke` is the single entry point the bindings use.

pub mod js;
pub mod jsre;
pub mod card;
pub mod envelope;
pub mod validate;
pub mod autoframe;
pub mod layout_data;
pub mod scryfall;
pub mod textcodes;
pub mod tts;
pub mod zip;
#[cfg(feature = "png")]
pub mod png;
pub mod api;

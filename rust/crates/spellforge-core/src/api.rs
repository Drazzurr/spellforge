//! One entry point for the bindings (WASM, CLI, Tauri): `invoke(name, args_json)`.
//!
//! `args_json` is a JSON array of the JS function's arguments in order (trailing `undefined`
//! arguments left off; JSON has no `undefined`). The result is the JSON text of the return
//! value, or the text `undefined` when the JS function returns undefined. Errors are the
//! messages the JS functions throw.
//!
//! Names are the JS names, e.g. `normalizeCard`, `readEnvelope`, `autoFrameCard`,
//! `applyScryfallText`; see [`NAMES`].

use crate::autoframe::{self, AutoFrameOptions, BuildInput};
use crate::envelope::{self, WriteOptions};
use crate::js;
use crate::layout_data;
use crate::scryfall::{self, ImportOptions};
use crate::textcodes::{self, PrepareOptions, TokenBox};
use crate::tts;
use crate::validate::{self, ValidateOptions};
use crate::{card, jsre};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::sync::OnceLock;

/// The host's clock (milliseconds since 1970) and random source; the WASM build sets these from
/// JS (`Date.now`, `crypto.getRandomValues`), native builds use the system.
pub struct Host {
    pub now_ms: fn() -> f64,
    pub random_u64: fn() -> u64,
}

static HOST: OnceLock<Host> = OnceLock::new();

/// Sets the host hooks once (later calls are ignored).
pub fn set_host(h: Host) {
    let _ = HOST.set(h);
}

#[cfg(not(target_arch = "wasm32"))]
fn system_now() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}
#[cfg(target_arch = "wasm32")]
fn system_now() -> f64 {
    0.0
}

fn system_random() -> u64 {
    // Address and time mixed; only used for TTS GUIDs, which just need to differ.
    let x = &HOST as *const _ as u64;
    (now_ms() as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ x.rotate_left(17)
}

/// Milliseconds since 1970 from the host.
pub fn now_ms() -> f64 {
    HOST.get().map(|h| (h.now_ms)()).unwrap_or_else(system_now)
}

fn random_u64() -> u64 {
    HOST.get().map(|h| (h.random_u64)()).unwrap_or_else(system_random)
}

/// `new Date(ms).toISOString()`.
pub fn iso_from_ms(ms: f64) -> String {
    let ms_i = ms.floor() as i64;
    let secs = ms_i.div_euclid(1000);
    let milli = ms_i.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    let year = if (0..=9999).contains(&y) { format!("{y:04}") } else if y < 0 { format!("-{:06}", -y) } else { format!("+{y:06}") };
    format!("{year}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{milli:03}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// Every name [`invoke`] answers to.
pub const NAMES: &[&str] = &[
    // card model and files
    "normalizeCard", "isCardLike", "toNumber", "readEnvelope", "writeEnvelope", "envelopeToJSON", "cardDefaults",
    // validation
    "validateCard", "imageRefs", "normalizePath",
    // auto-frame
    "autoFrameStyles", "frameStyleConfig", "keptByStyle", "frameProperties", "buildAutoFrame", "detectColors", "autoFrameInputs", "isHandLayer", "autoFrameCard", "autoFrameCardOrNull", "familyLayer",
    // layout data
    "hPx", "settleLayoutData", "sizeSagaChapters", "classHeader",
    // Scryfall import
    "curlyQuotes", "colorsOf", "romanNumeral", "specToScryfall", "scryfallCardFromText", "scryfallFaces", "firstImportIndex", "setSymbolPath", "multiFacedParts",
    "parseLeveler", "parsePrototype", "parseMutate", "parseVanguard", "rollText", "parseStation", "parseSagaChapters", "sagaReminder", "parseClassLevels",
    "importRulesText", "importFlavorText", "applyScryfallText", "newCard", "cardFromScryfallDetailed", "cardFromScryfall", "cardFromSpecDetailed", "cardFromSpec",
    // text codes
    "inlineCardName", "prepareRawText", "splitWords", "tokenize", "classifyCode", "codeOf", "isCodeToken", "checkText", "manaCostTokens", "isSymbolCode",
    // export
    "buildSavedObject", "safeName", "fileUrl",
    // misc
    "version", "batch",
];

/// The object that stands for an `undefined` argument in the middle of an argument list
/// (`{"\u0000undefined":1}`; JSON itself has no undefined).
pub const UNDEFINED_KEY: &str = "\u{0}undefined";

struct Args(Vec<Option<Value>>);

impl Args {
    fn new(list: Vec<Value>) -> Args {
        Args(list.into_iter().map(|v| if matches!(&v, Value::Object(m) if m.len() == 1 && m.contains_key(UNDEFINED_KEY)) { None } else { Some(v) }).collect())
    }
    fn get(&self, i: usize) -> Option<&Value> {
        self.0.get(i).and_then(Option::as_ref)
    }
    /// The argument as a value, `undefined` read as null.
    fn val(&self, i: usize) -> Value {
        self.get(i).cloned().unwrap_or(Value::Null)
    }
    /// An options argument (`o = {}`): missing gives an empty object.
    fn opts(&self, i: usize) -> Map<String, Value> {
        match self.get(i) {
            Some(Value::Object(m)) => m.clone(),
            _ => Map::new(),
        }
    }
    fn str(&self, i: usize) -> String {
        js::to_string(self.get(i))
    }
    fn list(&self, i: usize) -> Vec<Value> {
        match self.get(i) {
            Some(Value::Array(a)) => a.clone(),
            _ => vec![],
        }
    }
}

fn opt_str(v: Option<&Value>) -> Option<String> {
    match v {
        None => None,
        v => Some(js::to_string(v)),
    }
}

fn str_or_null(s: Option<String>) -> Value {
    s.map(Value::String).unwrap_or(Value::Null)
}

fn symbol_names(v: Option<&Value>) -> HashSet<String> {
    match v {
        Some(Value::Array(a)) => a.iter().filter_map(|x| x.as_str()).map(|s| s.to_lowercase()).collect(),
        _ => HashSet::new(),
    }
}

fn write_options(o: &Map<String, Value>) -> WriteOptions {
    let saved_at = match o.get("savedAt") {
        v if js::truthy(v) => js::to_string(v),
        _ => iso_from_ms(now_ms()),
    };
    WriteOptions {
        saved_at,
        engine_version: o.get("engineVersion").cloned(),
        engine: match o.get("engine") {
            Some(Value::Object(m)) => Some(m.clone()),
            _ => None,
        },
    }
}

fn read_any(v: &Value) -> Result<Vec<envelope::Entry>, String> {
    match v {
        Value::String(s) => envelope::read_envelope_str(s),
        other => envelope::read_envelope(other),
    }
}

/// Calls a function by its JS name with JSON arguments; returns the JSON text of the result.
pub fn invoke(name: &str, args_json: &str) -> Result<String, String> {
    let args: Vec<Value> = if args_json.trim().is_empty() {
        vec![]
    } else {
        match serde_json::from_str::<Value>(args_json) {
            Ok(Value::Array(a)) => a,
            Ok(other) => vec![other],
            Err(e) => return Err(format!("bad arguments for {name}: {e}")),
        }
    };
    let out = call(name, &Args::new(args))?;
    Ok(match out {
        None => "undefined".into(),
        Some(v) => serde_json::to_string(&v).map_err(|e| e.to_string())?,
    })
}

/// Same as [`invoke`] with parsed arguments, returning the value (None for `undefined`).
pub fn invoke_value(name: &str, args: Vec<Value>) -> Result<Option<Value>, String> {
    call(name, &Args::new(args))
}

fn call(name: &str, a: &Args) -> Result<Option<Value>, String> {
    let v: Value = match name {
        "version" => json!(env!("CARGO_PKG_VERSION")),
        // Many calls at once: [[name, args], ...] -> [{ok: value} | {undefined: true} | {error: message}, ...]
        "batch" => Value::Array(
            a.list(0)
                .into_iter()
                .map(|item| {
                    let name = item.get(0).and_then(Value::as_str).unwrap_or("").to_string();
                    let args = match item.get(1) {
                        Some(Value::Array(x)) => x.clone(),
                        _ => vec![],
                    };
                    if name == "batch" {
                        return json!({ "error": "batch cannot hold batch" });
                    }
                    match call(&name, &Args::new(args)) {
                        Ok(Some(v)) => json!({ "ok": v }),
                        Ok(None) => json!({ "undefined": true }),
                        Err(e) => json!({ "error": e }),
                    }
                })
                .collect(),
        ),
        // ------------------------------------------------ card model
        "normalizeCard" => card::normalize(&a.val(0)),
        "isCardLike" => json!(card::is_card_like(&a.val(0))),
        "toNumber" => match a.get(0).and_then(card::to_number) {
            Some(n) => js::num(n),
            None => return Ok(None),
        },
        "cardDefaults" => Value::Object(card::card_defaults().into_iter().map(|(k, v)| (k.to_string(), v)).collect()),
        "readEnvelope" => {
            let entries = read_any(&a.val(0))?;
            Value::Array(entries.iter().map(|e| e.to_value()).collect())
        }
        "writeEnvelope" => envelope::write_envelope(a.val(0), &write_options(&a.opts(1))),
        "envelopeToJSON" => Value::String(envelope::envelope_to_json(&a.val(0), &write_options(&a.opts(1)), &envelope::indent_of(a.get(2)))),
        // ------------------------------------------------ validation
        "validateCard" => {
            let o = a.opts(1);
            let vo = ValidateOptions {
                own_hosts: o.get("ownHosts").and_then(Value::as_array).map(|h| h.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
                available: o.get("available").and_then(Value::as_array).map(|h| h.iter().filter_map(|x| x.as_str().map(String::from)).collect()),
            };
            Value::Array(validate::validate(&a.val(0), &vo).iter().map(|p| p.to_value()).collect())
        }
        "imageRefs" => {
            let hosts: Vec<String> = a.list(1).iter().filter_map(|x| x.as_str().map(String::from)).collect();
            Value::Array(validate::image_refs(&a.val(0), &hosts).iter().map(|r| r.to_value()).collect())
        }
        "normalizePath" => {
            let hosts: Vec<String> = a.list(1).iter().filter_map(|x| x.as_str().map(String::from)).collect();
            Value::String(validate::normalize_path(&a.str(0), &hosts))
        }
        // ------------------------------------------------ auto-frame
        "autoFrameStyles" => autoframe::auto_frame_styles(),
        "frameStyleConfig" => autoframe::frame_style_config(&a.str(0)),
        "keptByStyle" => json!(autoframe::kept_by_style(&a.str(0), &a.val(1))),
        "frameProperties" => {
            let colors: Vec<String> = match a.get(0) {
                Some(Value::Array(c)) => c.iter().map(|x| js::to_string(Some(x))).collect(),
                _ => vec![],
            };
            let variant = opt_str(a.get(4).filter(|v| !v.is_null()));
            autoframe::frame_properties(&colors, &js::str_or(a.get(1), ""), &js::str_or(a.get(2), ""), js::truthy(a.get(3)), variant.as_deref()).to_value()
        }
        "buildAutoFrame" => Value::Array(autoframe::build_auto_frame(&a.str(0), &BuildInput::from_value(&a.val(1)))),
        "detectColors" => json!(autoframe::detect_colors(&a.val(0))),
        "autoFrameInputs" => autoframe::auto_frame_inputs(&a.val(0)),
        "isHandLayer" => json!(autoframe::is_hand_layer(&a.val(0))),
        "autoFrameCard" => {
            let card = a.val(0);
            let style = match a.get(1) {
                None => None,
                v => Some(js::to_string(v)),
            };
            let o = a.opts(2);
            let opts = AutoFrameOptions { always_nyx: o.get("alwaysNyx") != Some(&Value::Bool(false)), spellforge: o.get("spellforge") != Some(&Value::Bool(false)) };
            match a.get(0) {
                None => return Ok(None),
                _ => autoframe::auto_frame_card(&card, style.as_deref(), opts).unwrap_or(card),
            }
        }
        // Same, but null when nothing changes (the loader then hands back the caller's own object).
        "autoFrameCardOrNull" => {
            let style = a.get(1).map(|v| js::to_string(Some(v)));
            let o = a.opts(2);
            let opts = AutoFrameOptions { always_nyx: o.get("alwaysNyx") != Some(&Value::Bool(false)), spellforge: o.get("spellforge") != Some(&Value::Bool(false)) };
            autoframe::auto_frame_card(&a.val(0), style.as_deref(), opts).unwrap_or(Value::Null)
        }
        "familyLayer" => {
            let Some(fam) = autoframe::Family::from_id(&a.str(0)) else { return Ok(Some(json!({}))) };
            let part = a.get(2).and_then(Value::as_str);
            let style = match a.get(4) {
                None => "regular".to_string(),
                Some(Value::Bool(false)) => "false".to_string(),
                v => js::to_string(v),
            };
            match autoframe::family_layer(fam, &a.str(1), part, js::truthy(a.get(3)), &style, js::truthy(a.get(5))) {
                Some(v) => v,
                None => return Ok(None),
            }
        }
        // ------------------------------------------------ layout data
        "hPx" => {
            let c = a.opts(0);
            js::num(layout_data::h_px(&c, js::to_number(a.get(1))))
        }
        "settleLayoutData" => {
            let mut c = match a.val(0) {
                Value::Object(m) => m,
                other => return Ok(Some(other)),
            };
            let scripts: Vec<String> = a.list(1).iter().map(|s| js::to_string(Some(s))).collect();
            layout_data::settle_layout_data(&mut c, &scripts);
            Value::Object(c)
        }
        "sizeSagaChapters" => {
            let mut c = a.opts(0);
            layout_data::size_saga_chapters(&mut c);
            Value::Object(c)
        }
        "classHeader" => layout_data::class_header(a.get(0)),
        // ------------------------------------------------ Scryfall import
        "curlyQuotes" => Value::String(scryfall::curly_quotes(&a.str(0))),
        "colorsOf" => json!(scryfall::colors_of(&js::str_or(a.get(0), ""))),
        "romanNumeral" => {
            let n = js::to_number(a.get(0));
            // (NaN is not > 0 either: the value comes back as it was.)
            #[allow(clippy::neg_cmp_op_on_partial_ord)]
            if !(n > 0.0) {
                return Ok(a.get(0).cloned());
            }
            Value::String(scryfall::roman_numeral_f(n))
        }
        "specToScryfall" => scryfall::spec_to_scryfall(&a.val(0)),
        "scryfallCardFromText" => scryfall::scryfall_card_from_text(&a.str(0)),
        "scryfallFaces" => Value::Array(scryfall::scryfall_faces(&a.val(0))),
        "firstImportIndex" => json!(scryfall::first_import_index(&a.list(0))),
        "setSymbolPath" => Value::String(scryfall::set_symbol_path(a.get(0), a.get(1))),
        "multiFacedParts" => scryfall::multi_faced_parts_value(&a.val(0), &a.list(1)),
        "parseLeveler" => scryfall::parse_leveler(&a.val(0)).unwrap_or(Value::Null),
        "parsePrototype" => scryfall::parse_prototype(&a.val(0)).unwrap_or(Value::Null),
        "parseMutate" => scryfall::parse_mutate(&a.val(0)).unwrap_or(Value::Null),
        "parseVanguard" => scryfall::parse_vanguard(&a.val(0)).unwrap_or(Value::Null),
        "rollText" => str_or_null(scryfall::roll_text(&a.str(0))),
        "parseStation" => match scryfall::parse_station(&js::str_or(a.get(0), "")) {
            Some((pre, ab)) => json!({ "preStationText": pre, "stationAbilities": ab.iter().map(|(n, t)| json!({ "number": n, "text": t })).collect::<Vec<_>>() }),
            None => Value::Null,
        },
        "parseSagaChapters" => Value::Array(scryfall::parse_saga_chapters(&a.str(0)).iter().map(|(ab, s)| json!({ "ability": ab, "steps": s })).collect()),
        "sagaReminder" => str_or_null(scryfall::saga_reminder(&a.str(0))),
        "parseClassLevels" => Value::Array(scryfall::parse_class_levels(&a.str(0)).iter().map(|(c, ab)| json!({ "cost": c, "ability": ab })).collect()),
        "importRulesText" => Value::String(scryfall::import_rules_text(&a.val(0))),
        "importFlavorText" => Value::String(scryfall::import_flavor_text(&a.str(0))),
        "applyScryfallText" => {
            let list = a.list(1);
            let index = a.get(2).map(|v| scryfall::index_value(Some(v)).unwrap_or(usize::MAX));
            scryfall::apply_scryfall_text(&a.val(0), &list, index, &ImportOptions(a.opts(3))).to_value()
        }
        "newCard" => scryfall::new_card(),
        "cardFromScryfallDetailed" => scryfall::card_from_scryfall(&a.val(0), &ImportOptions(a.opts(1)))?,
        "cardFromScryfall" => scryfall::card_from_scryfall(&a.val(0), &ImportOptions(a.opts(1)))?["card"].clone(),
        "cardFromSpecDetailed" => scryfall::card_from_spec(&a.val(0), &ImportOptions(a.opts(1)))?,
        "cardFromSpec" => scryfall::card_from_spec(&a.val(0), &ImportOptions(a.opts(1)))?["card"].clone(),
        // ------------------------------------------------ text codes
        "inlineCardName" => Value::String(textcodes::inline_card_name(&a.val(0))),
        "prepareRawText" => Value::String(textcodes::prepare_raw_text(&a.val(0), &a.val(1), &PrepareOptions::from_value(&a.val(2)))),
        "splitWords" => json!(textcodes::split_words(&a.str(0))),
        "tokenize" => json!(textcodes::tokenize(&a.str(0), TokenBox::from_value(&a.val(1)), js::to_number(a.get(2)), js::to_number(a.get(3)))),
        "classifyCode" => json!(textcodes::classify_code(&a.str(0), js::truthy(a.get(1)))),
        "codeOf" => Value::String(textcodes::code_of(&a.str(0))),
        "isCodeToken" => json!(textcodes::is_code_token(&a.str(0), js::truthy(a.get(1)), js::truthy(a.get(2)))),
        "checkText" => {
            let o = a.opts(1);
            textcodes::check_text(&a.str(0), js::truthy(o.get("manaCost")), &symbol_names(o.get("symbols")))
        }
        "manaCostTokens" => Value::Array(textcodes::mana_cost_tokens(&a.str(0), &symbol_names(a.get(1)))),
        "isSymbolCode" => json!(textcodes::is_symbol_code(&a.str(0).to_lowercase(), &symbol_names(a.get(1)))),
        // ------------------------------------------------ export
        "buildSavedObject" => {
            let seed = match a.get(1).and_then(Value::as_f64) {
                Some(s) => s as u64,
                None => random_u64(),
            };
            tts::build_saved_object(&a.val(0), &mut tts::Guids::new(seed))
        }
        "safeName" => Value::String(tts::safe_name(a.get(0))),
        "fileUrl" => Value::String(tts::file_url(&a.str(0))),
        _ => return Err(format!("unknown function: {name}")),
    };
    Ok(Some(v))
}

/// Lets tests and tools reach the JS-semantics regex engine (used by the differential test).
pub fn regex_replace(pattern: &str, flags: &str, text: &str, replacement: &str) -> String {
    jsre::Regex::new(pattern, flags).replace(text, replacement)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dispatch() {
        assert_eq!(invoke("curlyQuotes", r#"["it's"]"#).unwrap(), r#""it’s""#);
        assert_eq!(invoke("toNumber", r#"["x"]"#).unwrap(), "undefined");
        assert_eq!(invoke("toNumber", r#"[" 12 "]"#).unwrap(), "12");
        assert_eq!(invoke("romanNumeral", "[0]").unwrap(), "0");
        assert_eq!(invoke("romanNumeral", "[2.5]").unwrap(), r#""II""#);
        assert!(invoke("readEnvelope", r#"["{}"]"#).unwrap_err().contains("No card found"));
        assert!(invoke("nope", "[]").is_err());
        let c: Value = serde_json::from_str(&invoke("autoFrameCardOrNull", r#"[{"frames":[],"text":{},"sfAutoFrame":"M15Regular-1"}, {"\u0000undefined":1}]"#).unwrap()).unwrap();
        assert!(c["frames"].as_array().unwrap().len() > 1);
        let env: Value = serde_json::from_str(&invoke("writeEnvelope", r#"[{"frames":[]}, {"savedAt":"2026-01-02T00:00:00.000Z"}]"#).unwrap()).unwrap();
        assert_eq!(env["savedAt"], json!("2026-01-02T00:00:00.000Z"));
        assert_eq!(iso_from_ms(1_700_000_000_123.0), "2023-11-14T22:13:20.123Z");
        let c: Value = serde_json::from_str(&invoke("autoFrameCard", r#"[{"frames":[],"text":{}}, "nope"]"#).unwrap()).unwrap();
        assert_eq!(c, json!({"frames": [], "text": {}}));
        for n in NAMES {
            if let Err(e) = invoke(n, "[]") {
                assert!(!e.starts_with("unknown function"), "{n}: {e}");
            }
        }
    }
}

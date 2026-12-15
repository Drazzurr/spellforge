//! Card files: reading every shape Spellforge and Card Conjurer have written, writing `.sfcard` v2.
//!
//! Read: `.sfcard` v1/v2 envelopes, Card Conjurer `.cardconjurer` arrays (`[{key, data}]`, every
//! entry), bare card objects, and Spellforge library records (`{key, json}` rows of the phone
//! library, `[key, json]` snapshot pairs). Write: `{format, version: 2, savedAt, engine, card}`.
//! The card object is never changed by reading or writing.

use crate::card::{is_card_like, CARD_FORMAT, DEFAULT_ENGINE_VERSION, ENVELOPE_VERSION};
use crate::js;
use serde::Serialize;
use serde_json::{Map, Value};

/// One card read from a file.
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub key: Option<String>,
    pub card: Value,
    /// "sfcard-v1" | "sfcard-v2" | "sfcard" | "cardconjurer" | "card" | "library"
    pub source: &'static str,
    pub saved_at: Option<Value>,
    pub engine: Option<Value>,
    pub version: Option<Value>,
}

impl Entry {
    /// The entry as the JS reader returns it (`{ key, card, source, savedAt?, engine?, version? }`).
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("key".into(), self.key.clone().map(Value::String).unwrap_or(Value::Null));
        m.insert("card".into(), self.card.clone());
        m.insert("source".into(), Value::from(self.source));
        if let Some(v) = &self.saved_at {
            m.insert("savedAt".into(), v.clone());
        }
        if let Some(v) = &self.engine {
            m.insert("engine".into(), v.clone());
        }
        if let Some(v) = &self.version {
            m.insert("version".into(), v.clone());
        }
        Value::Object(m)
    }
}

fn is_envelope(v: &Value) -> bool {
    matches!(v, Value::Object(m) if m.get("format").and_then(Value::as_str) == Some(CARD_FORMAT) && matches!(m.get("card"), Some(Value::Object(_))))
}

fn envelope_entry(env: &Map<String, Value>, key: Option<String>) -> Entry {
    let version = match env.get("version") {
        Some(v @ Value::Number(_)) => Some(v.clone()),
        Some(v) => crate::card::to_number(v).map(js::num),
        None => None,
    };
    let vnum = version.as_ref().map(|v| js::to_number(Some(v)));
    let source = match vnum {
        Some(1.0) => "sfcard-v1",
        Some(2.0) => "sfcard-v2",
        _ => "sfcard",
    };
    Entry { key, card: env["card"].clone(), source, saved_at: env.get("savedAt").cloned(), engine: env.get("engine").cloned(), version }
}

fn key_string(v: Option<&Value>) -> Option<String> {
    match v {
        None | Some(Value::Null) => None,
        other => Some(js::to_string(other)),
    }
}

/// A card (or envelope) stored as JSON text inside a library record. A bare card keeps the
/// record's `savedAt` (milliseconds on the phone, ISO text on the desktop).
fn library_entry(key: Option<String>, json: &str, saved_at: Option<&Value>, out: &mut Vec<Entry>) {
    let Ok(v) = serde_json::from_str::<Value>(json.trim_start_matches('\u{FEFF}')) else { return };
    if is_envelope(&v) {
        out.push(envelope_entry(v.as_object().unwrap(), key));
    } else if matches!(v, Value::Object(_)) {
        out.push(Entry { key, card: v, source: "library", saved_at: saved_at.cloned(), engine: None, version: None });
    }
}

/// Library records: `{key, json, savedAt, createdAt}` (phone cards), `{key, json, savedAt}`
/// (history), `{key, json, deletedAt}` (trash), `{key:'autosave', json, name, savedAt}` and the
/// desktop autosave `{savedAt, name, json}`, sync files `{key, json, thumb}`.
fn is_library_record(m: &Map<String, Value>) -> bool {
    matches!(m.get("json"), Some(Value::String(_))) && !m.contains_key("data") && (m.contains_key("key") || m.contains_key("name") || m.contains_key("savedAt"))
}

fn record_entry(m: &Map<String, Value>, out: &mut Vec<Entry>) {
    library_entry(key_string(m.get("key")), m["json"].as_str().unwrap(), m.get("savedAt"), out)
}

/// Reads any saved card file (text). Returns every card in it, or an error when there is none.
pub fn read_envelope_str(text: &str) -> Result<Vec<Entry>, String> {
    let t = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let data: Value = serde_json::from_str(t).map_err(|e| format!("Not a card file (invalid JSON): {e}"))?;
    read_envelope(&data)
}

/// Reads parsed JSON of a card file.
pub fn read_envelope(data: &Value) -> Result<Vec<Entry>, String> {
    let mut out = Vec::new();
    match data {
        Value::Array(items) => {
            for item in items {
                match item {
                    Value::Object(m) if m.contains_key("data") && (m.contains_key("key") || is_card_like(&m["data"])) => {
                        let key = key_string(m.get("key"));
                        let d = match &m["data"] {
                            Value::String(s) => serde_json::from_str::<Value>(s).unwrap_or(Value::Null),
                            other => other.clone(),
                        };
                        if is_envelope(&d) {
                            out.push(envelope_entry(d.as_object().unwrap(), key));
                        } else if d.is_object() {
                            out.push(Entry { key, card: d, source: "cardconjurer", saved_at: None, engine: None, version: None });
                        }
                    }
                    Value::Object(m) if is_envelope(item) => out.push(envelope_entry(m, None)),
                    Value::Object(m) if is_library_record(m) => record_entry(m, &mut out),
                    Value::Array(pair) if pair.len() == 2 && matches!(pair[1], Value::String(_)) && matches!(pair[0], Value::String(_)) => {
                        library_entry(key_string(Some(&pair[0])), pair[1].as_str().unwrap(), None, &mut out)
                    }
                    _ if is_card_like(item) => out.push(Entry { key: None, card: item.clone(), source: "card", saved_at: None, engine: None, version: None }),
                    _ => {}
                }
            }
        }
        Value::Object(m) if is_envelope(data) => out.push(envelope_entry(m, None)),
        Value::Object(m) if is_library_record(m) => record_entry(m, &mut out),
        _ if is_card_like(data) => out.push(Entry { key: None, card: data.clone(), source: "card", saved_at: None, engine: None, version: None }),
        _ => {}
    }
    if out.is_empty() {
        return Err("No card found in this file".into());
    }
    Ok(out)
}

/// Options of [`write_envelope`].
#[derive(Debug, Clone, Default)]
pub struct WriteOptions {
    /// ISO date written as `savedAt` (the caller supplies "now").
    pub saved_at: String,
    /// `engine.version` (default "1.0.0"); any JSON value, as the JS writer allows.
    pub engine_version: Option<Value>,
    /// More `engine` fields, spread over `{name, version}`.
    pub engine: Option<Map<String, Value>>,
}

/// Wraps a card as `.sfcard` v2. The card is not changed.
pub fn write_envelope(card: Value, o: &WriteOptions) -> Value {
    let mut engine = Map::new();
    engine.insert("name".into(), Value::from("spellforge"));
    let ver = match &o.engine_version {
        Some(v) if js::truthy(Some(v)) => v.clone(),
        _ => Value::from(DEFAULT_ENGINE_VERSION),
    };
    engine.insert("version".into(), ver);
    if let Some(extra) = &o.engine {
        for k in js::keys(extra) {
            engine.insert(k.clone(), extra[&k].clone());
        }
    }
    let mut env = Map::new();
    env.insert("format".into(), Value::from(CARD_FORMAT));
    env.insert("version".into(), js::int(ENVELOPE_VERSION));
    env.insert("savedAt".into(), Value::from(o.saved_at.clone()));
    env.insert("engine".into(), Value::Object(engine));
    env.insert("card".into(), card);
    Value::Object(env)
}

/// Removes decoded image objects (`image` keys holding objects) left on layers at run time.
pub fn drop_runtime_images(v: &mut Value) {
    match v {
        Value::Object(m) => {
            if matches!(m.get("image"), Some(Value::Object(_)) | Some(Value::Array(_))) {
                m.shift_remove("image");
            }
            for (_, x) in m.iter_mut() {
                drop_runtime_images(x);
            }
        }
        Value::Array(a) => a.iter_mut().for_each(drop_runtime_images),
        _ => {}
    }
}

/// JSON text written with `JSON.stringify(value, null, indent)` layout: `indent` is the indent
/// string ("" for compact output).
pub fn to_json_text(v: &Value, indent: &str) -> String {
    if indent.is_empty() {
        return serde_json::to_string(v).unwrap_or_default();
    }
    let mut buf = Vec::new();
    let fmt = serde_json::ser::PrettyFormatter::with_indent(indent.as_bytes());
    let mut ser = serde_json::Serializer::with_formatter(&mut buf, fmt);
    if v.serialize(&mut ser).is_err() {
        return String::new();
    }
    String::from_utf8(buf).unwrap_or_default()
}

/// The indent `JSON.stringify` uses for a `space` argument (number: that many spaces up to 10;
/// string: its first 10 characters).
pub fn indent_of(space: Option<&Value>) -> String {
    match space {
        Some(Value::Number(n)) => {
            let k = js::number_value(n).clamp(0.0, 10.0).floor() as usize;
            " ".repeat(k)
        }
        Some(Value::String(s)) => s.chars().take(10).collect(),
        _ => String::new(),
    }
}

/// `.sfcard` text of a card: the envelope with run-time image objects dropped.
pub fn envelope_to_json(card: &Value, o: &WriteOptions, indent: &str) -> String {
    let mut env = write_envelope(card.clone(), o);
    drop_runtime_images(&mut env);
    to_json_text(&env, indent)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_every_shape() {
        let v1 = r#"{"format":"spellforge-card","version":1,"savedAt":"2026-01-01","engine":{"name":"cardconjurer","ref":null},"card":{"frames":[],"text":{}}}"#;
        let e = read_envelope_str(v1).unwrap();
        assert_eq!(e[0].source, "sfcard-v1");
        assert_eq!(e[0].engine.as_ref().unwrap()["name"], json!("cardconjurer"));
        let cc = r#"[{"key":"A","data":{"frames":[]}},{"key":"B","data":"{\"text\":{}}"},{"key":"C","data":"oops"},{"key":7,"data":{"format":"spellforge-card","version":"2","card":{"text":{}}}}]"#;
        let e = read_envelope_str(cc).unwrap();
        assert_eq!(e.len(), 3);
        assert_eq!(e[0].source, "cardconjurer");
        assert_eq!(e[1].key.as_deref(), Some("B"));
        assert_eq!(e[2].source, "sfcard-v2");
        assert_eq!(e[2].key.as_deref(), Some("7"));
        let bare = "\u{FEFF}{\"version\":\"m15\",\"width\":2010}";
        assert_eq!(read_envelope_str(bare).unwrap()[0].source, "card");
        assert!(read_envelope_str("{}").is_err());
        assert!(read_envelope_str("nope").unwrap_err().starts_with("Not a card file"));
    }

    #[test]
    fn reads_library_records() {
        let rows = r#"[{"key":"Bolt","json":"{\"frames\":[],\"text\":{}}","savedAt":1},["Shock","{\"frames\":[]}"]]"#;
        let e = read_envelope_str(rows).unwrap();
        assert_eq!(e.len(), 2);
        assert_eq!(e[0].key.as_deref(), Some("Bolt"));
        assert_eq!(e[1].source, "library");
        let auto = r#"{"key":"autosave","json":"{\"frames\":[]}","name":"X","savedAt":5}"#;
        assert_eq!(read_envelope_str(auto).unwrap()[0].key.as_deref(), Some("autosave"));
        assert_eq!(read_envelope_str(auto).unwrap()[0].saved_at, Some(json!(5)));
        // The desktop autosave has no key.
        let desk = r#"{"savedAt":"2026-01-01T00:00:00.000Z","name":"X","json":"{\"text\":{}}"}"#;
        let e = read_envelope_str(desk).unwrap();
        assert_eq!((e[0].key.clone(), e[0].source), (None, "library"));
        // Trash rows and sync files.
        assert_eq!(read_envelope_str(r#"[{"key":"T","json":"{}","deletedAt":3},{"key":"S","json":"{}","thumb":null}]"#).unwrap().len(), 2);
        // A record with nothing that says so is not one.
        assert!(read_envelope_str(r#"{"json":"{}"}"#).is_err());
    }

    #[test]
    fn writes_v2_and_round_trips() {
        let card: Value = serde_json::from_str(r#"{"zeta":1,"frames":[{"name":"L","image":{"w":1},"src":"/img/a.png"}],"artZoom":0.07661691542288557,"n":"12","i":2010}"#).unwrap();
        let o = WriteOptions { saved_at: "2026-12-15T00:00:00.000Z".into(), ..Default::default() };
        let text = envelope_to_json(&card, &o, "");
        assert_eq!(
            text,
            r#"{"format":"spellforge-card","version":2,"savedAt":"2026-12-15T00:00:00.000Z","engine":{"name":"spellforge","version":"1.0.0"},"card":{"zeta":1,"frames":[{"name":"L","src":"/img/a.png"}],"artZoom":0.07661691542288557,"n":"12","i":2010}}"#
        );
        let back = read_envelope_str(&text).unwrap();
        assert_eq!(back[0].source, "sfcard-v2");
        let pretty = envelope_to_json(&json!({"a": [], "b": {}}), &o, "  ");
        assert!(pretty.contains("\"a\": [],\n"));
        let mut extra = Map::new();
        extra.insert("name".into(), json!("x"));
        extra.insert("ref".into(), json!("abc"));
        let env = write_envelope(json!({}), &WriteOptions { saved_at: "t".into(), engine: Some(extra), engine_version: Some(json!("2.0")) });
        assert_eq!(serde_json::to_string(&env["engine"]).unwrap(), r#"{"name":"x","version":"2.0","ref":"abc"}"#);
        assert_eq!(indent_of(Some(&json!(20))), " ".repeat(10));
    }
}

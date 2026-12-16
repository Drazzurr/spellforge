//! Tabletop Simulator "Saved Object" for a deck: the same JSON as src/main/tts-object.js.
//!
//! The JSON points at deck sheets (a grid of card faces) and a card back. Every card is named
//! (Nickname), two-sided cards are one card with two states, and card ids are
//! deck key * 100 + cell index, as TTS expects (deck key = sheet index + 1).

use crate::js;
use serde_json::{json, Map, Value};

/// File names may not hold these; they are removed (as the desktop app does).
pub fn safe_name(s: Option<&Value>) -> String {
    let raw = js::str_or(s, "Deck");
    let kept: String = raw.chars().filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') && (*c as u32) > 0x1f).collect();
    // .trim() then .slice(0, 80) in UTF-16 units.
    let trimmed = js::trim(&kept);
    let mut out = String::new();
    let mut units = 0;
    for c in trimmed.chars() {
        let n = c.len_utf16();
        if units + n > 80 {
            // A cut surrogate pair keeps its first half in JS; that half is not valid text, so it is dropped here.
            break;
        }
        units += n;
        out.push(c);
    }
    if out.is_empty() {
        "Deck".into()
    } else {
        out
    }
}

/// TTS reads plain file paths written as file:/// URLs (spaces left as they are).
pub fn file_url(p: &str) -> String {
    let s = p.replace('\\', "/");
    if s.starts_with('/') {
        format!("file://{s}")
    } else {
        format!("file:///{s}")
    }
}

/// Random 6-hex-digit GUIDs (TTS only needs them to differ). Seeded, so a caller can pass in
/// randomness (the WASM side has no random source of its own) and tests can repeat a result.
pub struct Guids(u64);

impl Guids {
    pub fn new(seed: u64) -> Guids {
        Guids(seed ^ 0x9E37_79B9_7F4A_7C15 | 1)
    }
    pub fn next_guid(&mut self) -> String {
        // xorshift64*
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        let v = x.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 40;
        format!("{:06x}", v & 0xFF_FFFF)
    }
}

/// JS object key text of a number key (`obj[n]`).
fn key_text(n: f64) -> String {
    js::num_to_string(n)
}

/// Puts entries in JS property order: integer-like keys ascending, then the rest as inserted.
fn js_ordered(entries: Vec<(String, Value)>) -> Map<String, Value> {
    let mut m = Map::new();
    for (k, v) in entries {
        m.insert(k, v);
    }
    let keys = js::keys(&m);
    let mut out = Map::new();
    for k in keys {
        let v = m.shift_remove(&k).unwrap();
        out.insert(k, v);
    }
    out
}

fn transform() -> Value {
    json!({ "posX": 0, "posY": 1, "posZ": 0, "rotX": 0, "rotY": 180, "rotZ": 180, "scaleX": 1, "scaleY": 1, "scaleZ": 1 })
}

fn color() -> Value {
    json!({ "r": 0.713, "g": 0.713, "b": 0.713 })
}

fn deck_key(id: Option<&Value>) -> f64 {
    (js::to_number(id) / 100.0).floor()
}

/// `buildSavedObject`. input: `{ name, sheets: [{ url, cols, rows }], backUrl, cards: [{ name, id, back?: { name, id } }] }`.
pub fn build_saved_object(input: &Value, guids: &mut Guids) -> Value {
    let empty = vec![];
    let sheets = input.get("sheets").and_then(Value::as_array).unwrap_or(&empty);
    let cards = input.get("cards").and_then(Value::as_array).unwrap_or(&empty);
    let back_url = input.get("backUrl");
    let mut custom: Map<String, Value> = Map::new();
    for (i, s) in sheets.iter().enumerate() {
        let mut d = Map::new();
        let mut put = |k: &str, v: Option<&Value>| {
            if let Some(v) = v {
                d.insert(k.into(), v.clone());
            }
        };
        put("FaceURL", s.get("url"));
        put("BackURL", back_url);
        put("NumWidth", s.get("cols"));
        put("NumHeight", s.get("rows"));
        d.insert("BackIsHidden".into(), Value::Bool(true));
        d.insert("UniqueBack".into(), Value::Bool(false));
        d.insert("Type".into(), js::int(0));
        custom.insert(key_text((i + 1) as f64), Value::Object(d));
    }
    let card = |c: &Value, guids: &mut Guids| -> Map<String, Value> {
        let key = key_text(deck_key(c.get("id")));
        let mut o = Map::new();
        o.insert("GUID".into(), Value::String(guids.next_guid()));
        o.insert("Name".into(), json!("Card"));
        o.insert("Transform".into(), transform());
        if let Some(n) = c.get("name") {
            o.insert("Nickname".into(), n.clone());
        }
        o.insert("Description".into(), json!(""));
        o.insert("ColorDiffuse".into(), color());
        if let Some(id) = c.get("id") {
            o.insert("CardID".into(), id.clone());
        }
        o.insert("SidewaysCard".into(), Value::Bool(false));
        o.insert("HideWhenFaceDown".into(), Value::Bool(true));
        let mut deck = Map::new();
        if let Some(d) = custom.get(&key) {
            deck.insert(key, d.clone());
        }
        o.insert("CustomDeck".into(), Value::Object(deck));
        o
    };
    let mut objects: Vec<Map<String, Value>> = vec![];
    for c in cards {
        let mut o = card(c, guids);
        if let Some(b) = c.get("back").filter(|b| js::truthy(Some(b))) {
            o.insert("States".into(), json!({ "2": Value::Object(card(b, guids)) }));
        }
        objects.push(o);
    }
    let state = if objects.len() == 1 {
        Value::Object(objects.remove(0))
    } else {
        let mut used: Vec<(String, Value)> = vec![];
        for c in cards {
            let back_id = c.get("back").filter(|b| js::truthy(Some(b))).and_then(|b| b.get("id"));
            for id in [c.get("id"), back_id].into_iter().flatten().filter(|v| !v.is_null()) {
                let key = key_text(deck_key(Some(id)));
                // (A sheet that is not there gives no entry: JSON leaves out undefined.)
                if let Some(v) = custom.get(&key) {
                    if !used.iter().any(|(k, _)| k == &key) {
                        used.push((key, v.clone()));
                    }
                }
            }
        }
        let mut s = Map::new();
        s.insert("GUID".into(), Value::String(guids.next_guid()));
        s.insert("Name".into(), json!("DeckCustom"));
        s.insert("Transform".into(), transform());
        if let Some(n) = input.get("name") {
            s.insert("Nickname".into(), n.clone());
        }
        s.insert("Description".into(), json!("Made with Spellforge"));
        s.insert("ColorDiffuse".into(), color());
        s.insert("HideWhenFaceDown".into(), Value::Bool(true));
        s.insert("DeckIDs".into(), Value::Array(cards.iter().map(|c| c.get("id").cloned().unwrap_or(Value::Null)).collect()));
        s.insert("CustomDeck".into(), Value::Object(js_ordered(used)));
        s.insert("ContainedObjects".into(), Value::Array(objects.into_iter().map(Value::Object).collect()));
        Value::Object(s)
    };
    json!({
        "SaveName": "", "Date": "", "VersionNumber": "", "GameMode": "", "GameType": "", "GameComplexity": "", "Tags": [],
        "Gravity": 0.5, "PlayArea": 0.5, "Table": "", "Sky": "", "Note": "", "TabStates": {}, "LuaScript": "", "LuaScriptState": "",
        "XmlUI": "", "ObjectStates": [state],
    })
}

/// Base-36 text of a whole number (`Date.now().toString(36)`).
pub fn base36(mut n: u64) -> String {
    if n == 0 {
        return "0".into();
    }
    let digits = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = vec![];
    while n > 0 {
        out.push(digits[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap()
}

/// Writing the saved object and its pictures (the desktop app's path), native builds only.
#[cfg(not(target_arch = "wasm32"))]
pub mod write {
    use super::*;
    use std::fs;
    use std::path::{Path, PathBuf};

    /// One deck sheet: the JPEG bytes and its grid.
    pub struct Sheet {
        pub bytes: Vec<u8>,
        pub cols: Value,
        pub rows: Value,
    }

    pub struct Payload {
        pub name: Option<Value>,
        pub sheets: Vec<Sheet>,
        pub back: Vec<u8>,
        pub thumb: Option<Vec<u8>>,
        pub cards: Value,
    }

    pub struct Written {
        pub json_path: PathBuf,
        pub img_dir: PathBuf,
        pub tts_found: bool,
    }

    /// `writeSavedObject`: pictures to Documents/Spellforge/Tabletop Simulator/<deck>/ (older
    /// pictures there removed), the saved object to TTS's Saves/Saved Objects/Spellforge/.
    pub fn write_saved_object(documents: &Path, p: &Payload, now_ms: u64, guids: &mut Guids) -> std::io::Result<Written> {
        let name = safe_name(p.name.as_ref());
        let stamp = base36(now_ms);
        let img_dir = documents.join("Spellforge").join("Tabletop Simulator").join(&name);
        fs::create_dir_all(&img_dir)?;
        for e in fs::read_dir(&img_dir)? {
            let e = e?;
            let f = e.file_name().to_string_lossy().to_lowercase();
            if f.ends_with(".jpg") || f.ends_with(".jpeg") || f.ends_with(".png") {
                let _ = fs::remove_file(e.path());
            }
        }
        let mut sheets = vec![];
        for (i, s) in p.sheets.iter().enumerate() {
            let file = img_dir.join(format!("sheet {} {stamp}.jpg", i + 1));
            fs::write(&file, &s.bytes)?;
            sheets.push(json!({ "url": file_url(&file.to_string_lossy()), "cols": s.cols, "rows": s.rows }));
        }
        let back_file = img_dir.join(format!("back {stamp}.jpg"));
        fs::write(&back_file, &p.back)?;
        let tts_root = documents.join("My Games").join("Tabletop Simulator");
        let tts_found = tts_root.exists();
        let obj_dir = tts_root.join("Saves").join("Saved Objects").join("Spellforge");
        fs::create_dir_all(&obj_dir)?;
        let deck_name = match &p.name {
            v @ Some(_) if js::truthy(v.as_ref()) => v.clone().unwrap(),
            _ => Value::String(name.clone()),
        };
        let input = json!({ "name": deck_name, "sheets": sheets, "backUrl": file_url(&back_file.to_string_lossy()), "cards": p.cards });
        let obj = build_saved_object(&input, guids);
        let json_path = obj_dir.join(format!("{name}.json"));
        fs::write(&json_path, crate::envelope::to_json_text(&obj, "  "))?;
        if let Some(t) = &p.thumb {
            fs::write(obj_dir.join(format!("{name}.png")), t)?;
        }
        Ok(Written { json_path, img_dir, tts_found })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_and_names() {
        assert_eq!(file_url("C:\\Users\\Jo\\My Games\\a.jpg"), "file:///C:/Users/Jo/My Games/a.jpg");
        assert_eq!(file_url("/home/jo/a.jpg"), "file:///home/jo/a.jpg");
        assert_eq!(safe_name(Some(&json!("My: Deck"))), "My Deck");
        assert_eq!(safe_name(Some(&json!(" ?? "))), "Deck");
        assert_eq!(safe_name(None), "Deck");
        assert_eq!(base36(1_700_000_000_000), "loyw3v28");
    }

    #[test]
    fn deck_with_names_and_two_sided_card() {
        let input = json!({ "name": "Izzet", "sheets": [{ "url": "file:///s1.jpg", "cols": 3, "rows": 2 }], "backUrl": "file:///b.jpg",
            "cards": [{ "name": "Bolt", "id": 100 }, { "name": "Bolt", "id": 100 }, { "name": "Delver of Secrets", "id": 101, "back": { "name": "Insectile Aberration", "id": 102 } }] });
        let o = build_saved_object(&input, &mut Guids::new(1));
        let d = &o["ObjectStates"][0];
        assert_eq!(d["Name"], json!("DeckCustom"));
        assert_eq!(d["DeckIDs"], json!([100, 100, 101]));
        assert_eq!(d["ContainedObjects"][2]["States"]["2"]["Nickname"], json!("Insectile Aberration"));
        assert_eq!(d["ContainedObjects"][2]["States"]["2"]["CardID"], json!(102));
        assert_eq!(d["CustomDeck"]["1"]["FaceURL"], json!("file:///s1.jpg"));
        assert_eq!(d["CustomDeck"]["1"]["NumWidth"], json!(3));
        let g = d["GUID"].as_str().unwrap();
        assert_eq!(g.len(), 6);
        assert!(g.chars().all(|c| c.is_ascii_hexdigit()));
        let single = build_saved_object(&json!({ "sheets": [{ "url": "u", "cols": 1, "rows": 1 }], "cards": [{ "name": "A", "id": 100 }] }), &mut Guids::new(2));
        assert_eq!(single["ObjectStates"][0]["Name"], json!("Card"));
        assert_eq!(single["ObjectStates"][0]["CustomDeck"]["1"]["Type"], json!(0));
    }

    #[test]
    fn writes_pictures_and_saved_object() {
        let dir = std::env::temp_dir().join(format!("sf-tts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let p = write::Payload { name: Some(json!("My: Deck")), sheets: vec![write::Sheet { bytes: vec![1, 2, 3], cols: json!(2), rows: json!(1) }], back: vec![4], thumb: Some(vec![5]), cards: json!([{ "name": "A", "id": 100 }]) };
        let r = write::write_saved_object(&dir, &p, 1_700_000_000_000, &mut Guids::new(3)).unwrap();
        assert!(r.json_path.ends_with("Saved Objects/Spellforge/My Deck.json"));
        let j: Value = serde_json::from_str(&std::fs::read_to_string(&r.json_path).unwrap()).unwrap();
        assert_eq!(j["ObjectStates"][0]["Name"], json!("Card"));
        let face = j["ObjectStates"][0]["CustomDeck"]["1"]["FaceURL"].as_str().unwrap().trim_start_matches("file://").to_string();
        assert!(std::path::Path::new(&face).exists());
        assert!(!r.tts_found);
        assert!(r.img_dir.join("back loyw3v28.jpg").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

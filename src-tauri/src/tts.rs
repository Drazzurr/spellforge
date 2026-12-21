//! Tabletop Simulator "Saved Object" for a deck (port of src/main/tts-object.js).

use serde_json::{json, Map, Value};
use std::fs;
use std::path::Path;

pub fn safe_name(s: &str, max: usize) -> String {
    let re = regex::Regex::new(r#"[<>:"/\\|?*\x00-\x1f]+"#).unwrap();
    let cleaned = re.replace_all(s, "").trim().to_string();
    let cut: String = cleaned.chars().take(max).collect();
    cut
}

/// TTS reads plain file paths written as file:/// URLs (spaces left as they are).
pub fn file_url(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    if s.starts_with('/') {
        format!("file://{s}")
    } else {
        format!("file:///{s}")
    }
}

fn guid() -> String {
    let n = chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default() as u64;
    let mix = n ^ (n >> 17) ^ (std::process::id() as u64).wrapping_mul(0x9E3779B97F4A7C15);
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let c = COUNTER.fetch_add(0x5851F42D, std::sync::atomic::Ordering::Relaxed);
    format!("{:06x}", (mix.wrapping_add(c)) & 0xFFFFFF)
}

pub struct Sheet {
    pub url: String,
    pub cols: u64,
    pub rows: u64,
}

pub fn build_saved_object(name: &str, sheets: &[Sheet], back_url: &str, cards: &[Value]) -> Value {
    let mut custom = Map::new();
    for (i, s) in sheets.iter().enumerate() {
        custom.insert(
            (i + 1).to_string(),
            json!({ "FaceURL": s.url, "BackURL": back_url, "NumWidth": s.cols, "NumHeight": s.rows, "BackIsHidden": true, "UniqueBack": false, "Type": 0 }),
        );
    }
    let transform = || json!({ "posX": 0, "posY": 1, "posZ": 0, "rotX": 0, "rotY": 180, "rotZ": 180, "scaleX": 1, "scaleY": 1, "scaleZ": 1 });
    let deck_key = |id: i64| (id / 100).to_string();
    let card = |c: &Value| {
        let id = c["id"].as_i64().unwrap_or(0);
        let key = deck_key(id);
        json!({
            "GUID": guid(), "Name": "Card", "Transform": transform(), "Nickname": c["name"], "Description": "",
            "ColorDiffuse": { "r": 0.713, "g": 0.713, "b": 0.713 }, "CardID": id, "SidewaysCard": false, "HideWhenFaceDown": true,
            "CustomDeck": { key.clone(): custom.get(&key).cloned().unwrap_or(Value::Null) },
        })
    };
    let objects: Vec<Value> = cards
        .iter()
        .map(|c| {
            let mut o = card(c);
            if c.get("back").map(|b| b.is_object()).unwrap_or(false) {
                o["States"] = json!({ "2": card(&c["back"]) });
            }
            o
        })
        .collect();
    let state = if objects.len() == 1 {
        objects[0].clone()
    } else {
        let mut used = Map::new();
        for c in cards {
            for id in [c["id"].as_i64(), c["back"]["id"].as_i64()].into_iter().flatten() {
                let k = deck_key(id);
                used.insert(k.clone(), custom.get(&k).cloned().unwrap_or(Value::Null));
            }
        }
        json!({
            "GUID": guid(), "Name": "DeckCustom", "Transform": transform(), "Nickname": name, "Description": "Made with Spellforge",
            "ColorDiffuse": { "r": 0.713, "g": 0.713, "b": 0.713 }, "HideWhenFaceDown": true,
            "DeckIDs": cards.iter().map(|c| c["id"].clone()).collect::<Vec<_>>(), "CustomDeck": used, "ContainedObjects": objects,
        })
    };
    json!({ "SaveName": "", "Date": "", "VersionNumber": "", "GameMode": "", "GameType": "", "GameComplexity": "", "Tags": [], "Gravity": 0.5, "PlayArea": 0.5, "Table": "", "Sky": "", "Note": "", "TabStates": {}, "LuaScript": "", "LuaScriptState": "", "XmlUI": "", "ObjectStates": [state] })
}

pub struct SheetBytes {
    pub bytes: Vec<u8>,
    pub cols: u64,
    pub rows: u64,
}

/// Writes the pictures and the saved object. Returns { jsonPath, imgDir, ttsFound }.
#[allow(clippy::too_many_arguments)]
pub fn write_saved_object(documents: &Path, name_in: &str, sheets: Vec<SheetBytes>, back: Vec<u8>, thumb: Option<Vec<u8>>, cards: &[Value], object: Option<&Value>) -> std::io::Result<Value> {
    let mut name = safe_name(name_in, 80);
    if name.is_empty() {
        name = "Deck".into();
    }
    let stamp = radix36(chrono::Utc::now().timestamp_millis() as u64);
    let img_dir = documents.join("Spellforge").join("Tabletop Simulator").join(&name);
    fs::create_dir_all(&img_dir)?;
    let pic = regex::Regex::new(r"(?i)\.(jpe?g|png)$").unwrap();
    for e in fs::read_dir(&img_dir)?.filter_map(|e| e.ok()) {
        if pic.is_match(&e.file_name().to_string_lossy()) {
            let _ = fs::remove_file(e.path());
        }
    }
    let mut urls = Vec::new();
    for (i, s) in sheets.into_iter().enumerate() {
        let file = img_dir.join(format!("sheet {} {stamp}.jpg", i + 1));
        fs::write(&file, &s.bytes)?;
        urls.push(Sheet { url: file_url(&file), cols: s.cols, rows: s.rows });
    }
    let back_file = img_dir.join(format!("back {stamp}.jpg"));
    fs::write(&back_file, &back)?;
    let tts_root = documents.join("My Games").join("Tabletop Simulator");
    let tts_found = tts_root.exists();
    let obj_dir = tts_root.join("Saves").join("Saved Objects").join("Spellforge");
    fs::create_dir_all(&obj_dir)?;
    let display = if name_in.is_empty() { name.as_str() } else { name_in };
    let back_url = file_url(&back_file);
    // A whole deck (piles for commander / deck / sideboard) comes ready-made from the page,
    // with sf-img://sheet/N and sf-img://back where the pictures go.
    let obj = match object {
        Some(o) if o.is_object() => fill_images(o, &urls, &back_url),
        _ => build_saved_object(display, &urls, &back_url, cards),
    };
    let json_path = obj_dir.join(format!("{name}.json"));
    fs::write(&json_path, serde_json::to_string_pretty(&obj).unwrap())?;
    if let Some(t) = thumb {
        fs::write(obj_dir.join(format!("{name}.png")), t)?;
    }
    Ok(json!({ "jsonPath": json_path, "imgDir": img_dir, "ttsFound": tts_found }))
}

/// Swaps the sf-img:// placeholders in a ready-made saved object for the written files.
pub fn fill_images(object: &Value, sheets: &[Sheet], back_url: &str) -> Value {
    match object {
        Value::String(s) if s == "sf-img://back" => Value::String(back_url.to_string()),
        Value::String(s) if s.starts_with("sf-img://sheet/") => {
            let n: usize = s["sf-img://sheet/".len()..].parse().unwrap_or(0);
            Value::String(n.checked_sub(1).and_then(|i| sheets.get(i)).map(|sh| sh.url.clone()).unwrap_or_default())
        }
        Value::Array(a) => Value::Array(a.iter().map(|v| fill_images(v, sheets, back_url)).collect()),
        Value::Object(m) => Value::Object(m.iter().map(|(k, v)| (k.clone(), fill_images(v, sheets, back_url))).collect()),
        v => v.clone(),
    }
}

fn radix36(mut n: u64) -> String {
    let digits = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    loop {
        out.push(digits[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    out.reverse();
    String::from_utf8(out).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deck_has_every_card_and_two_sided_states() {
        let sheets = vec![Sheet { url: "file:///a.jpg".into(), cols: 10, rows: 7 }];
        let cards = vec![json!({ "name": "A", "id": 100 }), json!({ "name": "B", "id": 101, "back": { "name": "B back", "id": 102 } })];
        let o = build_saved_object("Deck", &sheets, "file:///b.jpg", &cards);
        let s = &o["ObjectStates"][0];
        assert_eq!(s["Name"], "DeckCustom");
        assert_eq!(s["DeckIDs"], json!([100, 101]));
        assert_eq!(s["ContainedObjects"][1]["States"]["2"]["Nickname"], "B back");
        assert_eq!(s["CustomDeck"]["1"]["NumWidth"], 10);
    }

    #[test]
    fn whole_deck_object_gets_real_picture_addresses() {
        let sheets = vec![Sheet { url: "file:///C:/d/sheet 1.jpg".into(), cols: 3, rows: 2 }, Sheet { url: "file:///C:/d/sheet 2.jpg".into(), cols: 2, rows: 1 }];
        let o = json!({ "ObjectStates": [{ "CustomDeck": { "1": { "FaceURL": "sf-img://sheet/1", "BackURL": "sf-img://back" }, "2": { "FaceURL": "sf-img://sheet/2", "BackURL": "sf-img://back" } }, "Nickname": "sf-img://nothing" }] });
        let f = fill_images(&o, &sheets, "file:///C:/d/back.jpg");
        assert_eq!(f["ObjectStates"][0]["CustomDeck"]["1"]["FaceURL"], "file:///C:/d/sheet 1.jpg");
        assert_eq!(f["ObjectStates"][0]["CustomDeck"]["2"]["FaceURL"], "file:///C:/d/sheet 2.jpg");
        assert_eq!(f["ObjectStates"][0]["CustomDeck"]["2"]["BackURL"], "file:///C:/d/back.jpg");
        assert_eq!(f["ObjectStates"][0]["Nickname"], "sf-img://nothing");
    }
}

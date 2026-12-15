//! File-backed card library: one JSON file per card (port of src/main/library.js).
//!
//! The format on disk is exactly the Electron app's, so either app can read the other's
//! library: `library.json` (index), `cards/`, `history/` (previous versions), `trash/`
//! (deleted cards), `thumbs/` (preview pictures). Nothing here knows about Card Conjurer:
//! a card is just a key and a JSON string, so another card engine can use the same store.

use base64::Engine;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

const INDEX: &str = "library.json";

pub struct Library {
    pub dir: PathBuf,
    index: Value, // { version, cards: { key: { file, createdAt, updatedAt, set?, thumb? } } }
}

impl Library {
    pub fn open(dir: &Path) -> std::io::Result<Library> {
        fs::create_dir_all(dir.join("cards"))?;
        fs::create_dir_all(dir.join("history"))?;
        let index = read_index(dir);
        Ok(Library { dir: dir.to_path_buf(), index })
    }

    fn cards(&self) -> &Map<String, Value> {
        self.index["cards"].as_object().expect("cards is an object")
    }
    fn cards_mut(&mut self) -> &mut Map<String, Value> {
        self.index["cards"].as_object_mut().expect("cards is an object")
    }
    fn entry_file(&self, key: &str) -> Option<String> {
        self.cards().get(key)?.get("file")?.as_str().map(|s| s.to_string())
    }

    fn write_index(&self) -> std::io::Result<()> {
        write_atomic(&self.dir.join(INDEX), serde_json::to_string_pretty(&self.index)?.as_bytes())
    }

    pub fn keys(&self) -> Vec<String> {
        let mut keys: Vec<String> = self.cards().keys().cloned().collect();
        keys.sort_by(|a, b| locale_cmp(a, b));
        keys
    }

    pub fn has(&self, key: &str) -> bool {
        self.cards().contains_key(key)
    }

    pub fn get(&self, key: &str) -> Option<String> {
        let file = self.entry_file(key)?;
        fs::read_to_string(self.dir.join("cards").join(file)).ok()
    }

    /// Saves a card. The previous version is kept in history/.
    pub fn set(&mut self, key: &str, json_text: &str) -> std::io::Result<()> {
        let now = now_iso();
        let file = match self.entry_file(key) {
            Some(file) => {
                let current = self.dir.join("cards").join(&file);
                if current.exists() {
                    let stamp = now.replace([':', '.'], "-");
                    let hist = self.dir.join("history").join(file.trim_end_matches(".json"));
                    fs::create_dir_all(&hist)?;
                    fs::copy(&current, hist.join(format!("{stamp}.json")))?;
                    prune_history(&hist, 50);
                }
                file
            }
            None => {
                let file = unique_file_name(&self.dir.join("cards"), key);
                self.cards_mut().insert(key.to_string(), json!({ "file": file, "createdAt": now }));
                file
            }
        };
        write_atomic(&self.dir.join("cards").join(&file), json_text.as_bytes())?;
        let set = set_id_of(json_text);
        let entry = self.cards_mut().get_mut(key).and_then(|e| e.as_object_mut()).expect("entry exists");
        entry.insert("updatedAt".into(), Value::String(now));
        match set {
            Some(s) => {
                entry.insert("set".into(), Value::String(s));
            }
            None => {
                entry.remove("set");
            }
        }
        self.write_index()
    }

    /// Deleted cards go to trash/ rather than vanishing.
    pub fn remove(&mut self, key: &str) -> std::io::Result<()> {
        let Some(entry) = self.cards().get(key).cloned() else { return Ok(()) };
        let file = entry["file"].as_str().unwrap_or_default().to_string();
        let trash = self.dir.join("trash");
        fs::create_dir_all(&trash)?;
        let src = self.dir.join("cards").join(&file);
        if src.exists() {
            let ms = chrono::Utc::now().timestamp_millis();
            fs::rename(&src, trash.join(format!("{ms}-{file}")))?;
        }
        if let Some(thumb) = entry.get("thumb").and_then(|t| t.as_str()) {
            let _ = fs::remove_file(self.dir.join("thumbs").join(thumb));
        }
        self.cards_mut().remove(key);
        self.write_index()
    }

    /// Every card with its dates and preview picture (data URL or null).
    pub fn list(&self) -> Value {
        let rows: Vec<Value> = self
            .keys()
            .into_iter()
            .map(|key| {
                let e = &self.cards()[&key];
                let thumb = e
                    .get("thumb")
                    .and_then(|t| t.as_str())
                    .and_then(|t| fs::read(self.dir.join("thumbs").join(t)).ok())
                    .map(|b| format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(b)));
                let created = e.get("createdAt").cloned().unwrap_or(Value::Null);
                let updated = e.get("updatedAt").cloned().filter(|v| !v.is_null()).unwrap_or_else(|| created.clone());
                json!({ "key": key, "createdAt": created, "updatedAt": updated, "thumb": thumb, "set": e.get("set").cloned().unwrap_or(Value::Null) })
            })
            .collect();
        Value::Array(rows)
    }

    pub fn set_thumb(&mut self, key: &str, data_url: &str) -> std::io::Result<bool> {
        let Some(file) = self.entry_file(key) else { return Ok(false) };
        let Some(b64) = data_url.strip_prefix("data:image/jpeg;base64,") else { return Ok(false) };
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64) else { return Ok(false) };
        fs::create_dir_all(self.dir.join("thumbs"))?;
        let thumb = file.trim_end_matches(".json").to_string() + ".jpg";
        write_atomic(&self.dir.join("thumbs").join(&thumb), &bytes)?;
        let entry = self.cards_mut().get_mut(key).and_then(|e| e.as_object_mut()).expect("entry exists");
        if entry.get("thumb").and_then(|t| t.as_str()) != Some(thumb.as_str()) {
            entry.insert("thumb".into(), Value::String(thumb));
            self.write_index()?;
        }
        Ok(true)
    }

    /// Path of a card's preview picture, if it has one.
    pub fn thumb_path(&self, key: &str) -> Option<PathBuf> {
        let t = self.cards().get(key)?.get("thumb")?.as_str()?;
        Some(self.dir.join("thumbs").join(t))
    }
}

pub fn read_index(dir: &Path) -> Value {
    if let Ok(text) = fs::read_to_string(dir.join(INDEX)) {
        if let Ok(v) = serde_json::from_str::<Value>(&text) {
            if v.get("cards").map(|c| c.is_object()).unwrap_or(false) {
                return v;
            }
        }
    }
    json!({ "version": 1, "cards": {} })
}

pub fn now_iso() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// Close to JavaScript's localeCompare for card names: case-insensitive first.
fn locale_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.to_lowercase().cmp(&b.to_lowercase()).then_with(|| b.cmp(a))
}

/// The id of the Spellforge set a saved card belongs to (card.sfSet.id).
pub fn set_id_of(json_text: &str) -> Option<String> {
    let re = regex::Regex::new(r#""sfSet":\{"id":"([^"\\]{1,80})""#).unwrap();
    re.captures(json_text).map(|c| c[1].to_string())
}

/// Same rule as the Electron app: NFKD, keep [A-Za-z0-9_- ], spaces to dashes, max 80.
pub fn slug(key: &str) -> String {
    let normalized: String = key.nfkd().collect();
    let kept: String = normalized.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-' || *c == ' ').collect();
    let words: Vec<&str> = kept.trim().split_whitespace().collect();
    let mut base = words.join("-");
    base.truncate(80);
    if base.is_empty() {
        "card".into()
    } else {
        base
    }
}

fn unique_file_name(dir: &Path, key: &str) -> String {
    let base = slug(key);
    let mut name = format!("{base}.json");
    let mut i = 2;
    while dir.join(&name).exists() {
        name = format!("{base}-{i}.json");
        i += 1;
    }
    name
}

fn prune_history(dir: &Path, keep: usize) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut files: Vec<String> = rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    files.sort();
    let extra = files.len().saturating_sub(keep);
    for f in &files[..extra] {
        let _ = fs::remove_file(dir.join(f));
    }
}

/// Write to a temp file then rename, so a crash mid-write never corrupts a file.
pub fn write_atomic(file: &Path, data: &[u8]) -> std::io::Result<()> {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent)?;
    }
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = PathBuf::from(format!("{}.tmp-{}-{n}", file.display(), std::process::id()));
    fs::write(&tmp, data)?;
    // Windows: a virus scanner or the search indexer can hold the target for a moment.
    let mut tries = 0;
    loop {
        match fs::rename(&tmp, file) {
            Ok(()) => return Ok(()),
            Err(e) if tries < 8 && e.kind() == std::io::ErrorKind::PermissionDenied => {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(40 * tries));
            }
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                return Err(e);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sf-lib-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn save_load_history_trash() {
        let d = tmp("basic");
        let mut lib = Library::open(&d).unwrap();
        lib.set("Llanowar Elves", r#"{"frames":[],"text":{}}"#).unwrap();
        lib.set("Llanowar Elves", r#"{"frames":[1],"text":{},"sfSet":{"id":"abc"}}"#).unwrap();
        assert_eq!(lib.keys(), vec!["Llanowar Elves"]);
        assert!(lib.get("Llanowar Elves").unwrap().contains("[1]"));
        assert_eq!(fs::read_dir(d.join("history/Llanowar-Elves")).unwrap().count(), 1);
        let reopened = Library::open(&d).unwrap();
        assert_eq!(reopened.cards()["Llanowar Elves"]["set"], "abc");
        let mut lib = reopened;
        lib.remove("Llanowar Elves").unwrap();
        assert!(!lib.has("Llanowar Elves"));
        assert_eq!(fs::read_dir(d.join("trash")).unwrap().count(), 1);
    }

    #[test]
    fn slugs_match_the_electron_app() {
        assert_eq!(slug("Sung Jinwoo, Shadow Monarch"), "Sung-Jinwoo-Shadow-Monarch");
        assert_eq!(slug("Æther Vial"), "ther-Vial");
        assert_eq!(slug("Café"), "Cafe");
        assert_eq!(slug("!!!"), "card");
    }
}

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
        let file = dir.join(INDEX);
        if file.exists() && !index_readable(dir) {
            // A damaged index would orphan every card on the next save: keep a copy of it and
            // rebuild the index from the card files.
            let stamp = now_iso().replace([':', '.'], "-");
            fs::copy(&file, dir.join(format!("{INDEX}.damaged-{stamp}")))?;
            let index = rebuild_index(dir, &fs::read(&file).unwrap_or_default());
            let lib = Library { dir: dir.to_path_buf(), index };
            lib.write_index()?;
            return Ok(lib);
        }
        let index = read_index(dir);
        Ok(Library { dir: dir.to_path_buf(), index })
    }

    /// A library that is not on disk yet (its folder is still being copied in).
    pub fn empty(dir: &Path) -> Library {
        Library { dir: dir.to_path_buf(), index: json!({ "version": 1, "cards": {} }) }
    }

    fn cards(&self) -> &Map<String, Value> {
        self.index["cards"].as_object().expect("cards is an object")
    }
    fn cards_mut(&mut self) -> &mut Map<String, Value> {
        self.index["cards"].as_object_mut().expect("cards is an object")
    }
    /// The card's file name, only when it is a plain file name inside cards/.
    fn entry_file(&self, key: &str) -> Option<String> {
        self.cards().get(key)?.get("file")?.as_str().filter(|f| plain_file_name(f)).map(|s| s.to_string())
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
        if !self.has(key) || self.entry_file(key).is_none() {
            // New card, or an index entry without a usable file name: give it a fresh file.
            let created = self.cards().get(key).and_then(|e| e.get("createdAt").cloned()).unwrap_or_else(|| Value::String(now.clone()));
            self.cards_mut().remove(key);
            let file = unique_file_name(&self.dir.join("cards"), key);
            self.cards_mut().insert(key.to_string(), json!({ "file": file, "createdAt": created }));
        }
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

    /// The folder name a card's files use: its file's name, or for a name with no card here,
    /// what its file would be called.
    fn base_of(&self, key: &str) -> String {
        match self.entry_file(key) {
            Some(f) => f.trim_end_matches(".json").to_string(),
            None => slug(key),
        }
    }

    /// How many earlier versions a card has (Settings > Backup import keeps under the limit of 50).
    pub fn version_count(&self, key: &str) -> usize {
        fs::read_dir(self.dir.join("history").join(self.base_of(key)))
            .map(|rd| rd.filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().ends_with(".json")).count())
            .unwrap_or(0)
    }

    /// Adds an earlier version of a card from a backup, dated when it was saved. Never replaces
    /// or prunes anything: "same" when that version is already here, else "added".
    pub fn add_version(&self, key: &str, json_text: &str, saved_at: f64) -> std::io::Result<&'static str> {
        let dir = self.dir.join("history").join(self.base_of(key));
        fs::create_dir_all(&dir)?;
        if has_same_file(&dir, json_text, |_| true) {
            return Ok("same");
        }
        let mut ms = if saved_at > 0.0 { saved_at.floor() as i64 } else { chrono::Utc::now().timestamp_millis() };
        let name_of = |ms: i64| format!("{}.json", stamp_of(ms));
        while dir.join(name_of(ms)).exists() {
            ms += 1;
        }
        write_atomic(&dir.join(name_of(ms)), json_text.as_bytes())?;
        Ok("added")
    }

    /// Adds a deleted card from a backup to trash/, as the app's own delete would have left it.
    /// "same" when the same deleted card is already there, else "added".
    pub fn add_deleted(&self, key: &str, json_text: &str, deleted_at: f64) -> std::io::Result<&'static str> {
        let trash = self.dir.join("trash");
        fs::create_dir_all(&trash)?;
        let numbered = regex::Regex::new(r"^\d+-.+\.json$").unwrap();
        if has_same_file(&trash, json_text, |f| numbered.is_match(f)) {
            return Ok("same");
        }
        let file = format!("{}.json", self.base_of(key));
        let mut ms = if deleted_at > 0.0 { deleted_at.round() as i64 } else { chrono::Utc::now().timestamp_millis() };
        while trash.join(format!("{ms}-{file}")).exists() {
            ms += 1;
        }
        write_atomic(&trash.join(format!("{ms}-{file}")), json_text.as_bytes())?;
        Ok("added")
    }

    /// Deleted cards go to trash/ rather than vanishing.
    pub fn remove(&mut self, key: &str) -> std::io::Result<()> {
        let Some(entry) = self.cards().get(key).cloned() else { return Ok(()) };
        let file = self.entry_file(key);
        let trash = self.dir.join("trash");
        fs::create_dir_all(&trash)?;
        if let Some(file) = file.filter(|f| self.dir.join("cards").join(f).is_file()) {
            let src = self.dir.join("cards").join(&file);
            let ms = chrono::Utc::now().timestamp_millis();
            fs::rename(&src, trash.join(format!("{ms}-{file}")))?;
        }
        if let Some(thumb) = entry.get("thumb").and_then(|t| t.as_str()).filter(|t| plain_file_name(t)) {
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
                    .filter(|t| plain_file_name(t))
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
        let t = self.cards().get(key)?.get("thumb")?.as_str().filter(|t| plain_file_name(t))?;
        Some(self.dir.join("thumbs").join(t))
    }
}

/// A bare file name: not empty, no folders, no drive, not "." or "..".
pub fn plain_file_name(f: &str) -> bool {
    !f.is_empty() && f != "." && f != ".." && !f.contains(['/', '\\', ':', '\0'])
}

fn index_readable(dir: &Path) -> bool {
    fs::read_to_string(dir.join(INDEX))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .map(|v| v.get("cards").map(|c| c.is_object()).unwrap_or(false))
        .unwrap_or(false)
}

/// Builds an index from the files in cards/. Names come from what can still be read of the
/// damaged index, else from the card's title, else from the file name.
fn rebuild_index(dir: &Path, damaged: &[u8]) -> Value {
    let text = String::from_utf8_lossy(damaged);
    let mut names: std::collections::HashMap<String, String> = Default::default();
    let re = regex::Regex::new(r#""((?:[^"\\]|\\.)*)"\s*:\s*\{\s*"file"\s*:\s*"([^"\\]+)""#).unwrap();
    for c in re.captures_iter(&text) {
        if let Ok(key) = serde_json::from_str::<String>(&format!("\"{}\"", &c[1])) {
            names.insert(c[2].to_string(), key);
        }
    }
    let mut cards = Map::new();
    let mut files: Vec<_> = fs::read_dir(dir.join("cards")).map(|rd| rd.filter_map(|e| e.ok()).collect()).unwrap_or_default();
    files.sort_by_key(|e| e.file_name());
    for e in files {
        let file = e.file_name().to_string_lossy().into_owned();
        if !file.ends_with(".json") || file.contains(".tmp-") || !e.path().is_file() {
            continue;
        }
        let body = fs::read_to_string(e.path()).unwrap_or_default();
        let title = serde_json::from_str::<Value>(&body).ok().and_then(|v| v["text"]["title"]["text"].as_str().map(|t| strip_codes(t)));
        let stem = file.trim_end_matches(".json").to_string();
        let mut key = names.get(&file).cloned().or(title).filter(|k| !k.trim().is_empty()).unwrap_or(stem.clone());
        if cards.contains_key(&key) {
            key = stem.clone();
        }
        let mut n = 2;
        let base = key.clone();
        while cards.contains_key(&key) {
            key = format!("{base} ({n})");
            n += 1;
        }
        let when = e.metadata().and_then(|m| m.modified()).map(|t| chrono::DateTime::<chrono::Utc>::from(t).format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()).unwrap_or_else(|_| now_iso());
        let mut entry = json!({ "file": file, "createdAt": when, "updatedAt": when });
        if let Some(set) = set_id_of(&body) {
            entry["set"] = Value::String(set);
        }
        let thumb = format!("{stem}.jpg");
        if dir.join("thumbs").join(&thumb).is_file() {
            entry["thumb"] = Value::String(thumb);
        }
        cards.insert(key, entry);
    }
    json!({ "version": 1, "cards": cards })
}

/// Card Conjurer's text codes ({i}, {/i}, {lns} ...) removed from a title.
fn strip_codes(t: &str) -> String {
    regex::Regex::new(r"\{[^}]*\}").unwrap().replace_all(t, "").trim().to_string()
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

/// Names Windows keeps for devices (CON, NUL, COM1 ...): a file called so can't be written.
pub fn reserved_on_windows(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").trim_end_matches([' ', '.']).to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        || ((stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit())
}

fn unique_file_name(dir: &Path, key: &str) -> String {
    let mut base = slug(key);
    if reserved_on_windows(&base) {
        base = format!("card-{base}");
    }
    let mut name = format!("{base}.json");
    let mut i = 2;
    while dir.join(&name).exists() {
        name = format!("{base}-{i}.json");
        i += 1;
    }
    name
}

/// A history file's name for a moment: 2026-12-11T08-23-50-123Z (JavaScript's toISOString with : and . as -).
fn stamp_of(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms).unwrap_or_default().format("%Y-%m-%dT%H-%M-%S-%3fZ").to_string()
}

/// True when a folder already holds a .json file with exactly this text (only same-size files are read).
fn has_same_file(dir: &Path, text: &str, wanted: impl Fn(&str) -> bool) -> bool {
    let Ok(rd) = fs::read_dir(dir) else { return false };
    let size = text.len() as u64;
    rd.filter_map(|e| e.ok()).any(|e| {
        let name = e.file_name().to_string_lossy().into_owned();
        name.ends_with(".json") && wanted(&name) && e.metadata().is_ok_and(|m| m.len() == size) && fs::read(e.path()).is_ok_and(|b| b == text.as_bytes())
    })
}

fn prune_history(dir: &Path, keep: usize) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut files: Vec<String> = rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    // Files starting with "." are copies in progress (history import); never count or prune them.
    files.retain(|f| !f.starts_with('.'));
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
    {
        use std::io::Write;
        let mut f = fs::File::create(&tmp)?;
        let written = f.write_all(data).and_then(|_| f.sync_all());
        if let Err(e) = written {
            drop(f);
            let _ = fs::remove_file(&tmp);
            return Err(e);
        }
    }
    // Windows: a virus scanner, the search indexer or a sync app can hold the target for a
    // moment (access denied, or sharing/lock violation 32/33).
    let busy = |e: &std::io::Error| e.kind() == std::io::ErrorKind::PermissionDenied || matches!(e.raw_os_error(), Some(5 | 32 | 33));
    let mut tries = 0;
    loop {
        match fs::rename(&tmp, file) {
            Ok(()) => return Ok(()),
            Err(e) if tries < 10 && busy(&e) => {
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
    fn bad_index_entries_never_touch_other_files() {
        let d = tmp("bad-entry");
        let mut lib = Library::open(&d).unwrap();
        lib.set("Keep", r#"{"frames":[],"text":{}}"#).unwrap();
        for bad in ["", "..", "../library.json", "cards"] {
            lib.cards_mut().insert("Bad".into(), json!({ "file": bad, "thumb": "../library.json" }));
            lib.remove("Bad").unwrap();
            assert!(d.join("cards").is_dir() && d.join("library.json").is_file());
            assert!(lib.has("Keep") && lib.get("Keep").is_some());
        }
        lib.cards_mut().insert("Bad".into(), json!({ "file": "" }));
        lib.set("Bad", r#"{"frames":[],"text":{}}"#).unwrap();
        assert!(lib.get("Bad").is_some());
    }

    #[test]
    fn damaged_index_is_kept_and_rebuilt() {
        let d = tmp("damaged");
        let mut lib = Library::open(&d).unwrap();
        // The index names one card (its title differs); the other is named from its title.
        lib.set("Llanowar Elves", r#"{"frames":[],"text":{"title":{"text":"Elves"}},"sfSet":{"id":"s1"}}"#).unwrap();
        lib.set("Sung Jinwoo, Shadow Monarch", r#"{"frames":[],"text":{"title":{"text":"{i}Sung Jinwoo, Shadow Monarch{/i}"}}}"#).unwrap();
        let good = fs::read_to_string(d.join("library.json")).unwrap();
        let cut = good.find("\"Llanowar").unwrap().max(good.find("\"Sung").unwrap());
        assert!(good[..cut].contains("Llanowar"), "Llanowar must be the readable entry");
        fs::write(d.join("library.json"), &good[..cut]).unwrap();
        let lib = Library::open(&d).unwrap();
        assert_eq!(lib.keys(), vec!["Llanowar Elves", "Sung Jinwoo, Shadow Monarch"]);
        assert_eq!(lib.cards()["Llanowar Elves"]["set"], "s1");
        assert!(fs::read_dir(&d).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().starts_with("library.json.damaged-")));
        assert!(index_readable(&d));
    }

    #[test]
    fn backup_import_adds_versions_and_deleted_cards_without_pruning() {
        let d = tmp("backup-add");
        let mut lib = Library::open(&d).unwrap();
        lib.set("Bolt", "{\"v\":1}").unwrap();
        assert_eq!(lib.version_count("Bolt"), 0);
        assert_eq!(lib.add_version("Bolt", "{\"v\":0}", 1796119200000.0).unwrap(), "added");
        assert!(d.join("history").join("Bolt").join("2026-12-01T10-00-00-000Z.json").exists());
        assert_eq!(lib.add_version("Bolt", "{\"v\":0}", 1.0).unwrap(), "same");
        assert_eq!(lib.add_version("Bolt", "{\"v\":2}", 1796119200000.0).unwrap(), "added");
        assert!(d.join("history").join("Bolt").join("2026-12-01T10-00-00-001Z.json").exists());
        assert_eq!(lib.version_count("Bolt"), 2);
        // A name with no card here: its versions go under what its file would be called.
        assert_eq!(lib.add_version("Café Bolt", "{}", 0.0).unwrap(), "added");
        assert_eq!(lib.version_count("Café Bolt"), 1);
        assert_eq!(lib.add_deleted("Gone", "{\"g\":1}", 1700000000000.4).unwrap(), "added");
        assert!(d.join("trash").join("1700000000000-Gone.json").exists());
        assert_eq!(lib.add_deleted("Gone", "{\"g\":1}", 5.0).unwrap(), "same");
        assert_eq!(lib.add_deleted("Gone", "{\"g\":2}", 1700000000000.0).unwrap(), "added");
        assert!(d.join("trash").join("1700000000001-Gone.json").exists());
    }

    #[test]
    fn slugs_match_the_electron_app() {
        assert_eq!(slug("Sung Jinwoo, Shadow Monarch"), "Sung-Jinwoo-Shadow-Monarch");
        assert_eq!(slug("Æther Vial"), "ther-Vial");
        assert_eq!(slug("Café"), "Cafe");
        assert_eq!(slug("!!!"), "card");
        for n in ["CON", "nul", "Com1", "LPT9", "aux.json"] {
            assert!(reserved_on_windows(n), "{n}");
        }
        for n in ["Console", "COM", "Nullify", "card-CON"] {
            assert!(!reserved_on_windows(n), "{n}");
        }
        let d = tmp("reserved");
        let mut lib = Library::open(&d).unwrap();
        lib.set("CON", r#"{"frames":[],"text":{}}"#).unwrap();
        assert!(d.join("cards/card-CON.json").is_file());
    }
}

//! Settings > Backup, the Windows test app's side (src/ui/backup-zip.js does the rest in the
//! page). A port of the Electron app's src/main/backup-zip.js and the lazy reader in
//! src/main/desktop-library.js, so a backup made here has the same rows, with the same keys,
//! as one made by the Electron app from the same library folder.
//!
//! Export only reads the library. The zip the page streams here is written as
//! "<name>.part-<pid>", read back and checked, and only then renamed into place, so a failed or
//! cancelled backup never leaves a half file under the real name.
//!
//! Self-contained (std, serde_json, chrono, zip, base64, regex) so it can be tested on its own.

use base64::Engine;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

/// Card Conjurer's own scratch keys: card-shaped, but no one saved them as cards.
const TRANSIENT_KEYS: [&str; 2] = ["__temp_current_card_state__", "__spellforge_temp__"];
const TRANSIENT_NOTE: &str = "Card Conjurer's temporary card state, not a card anyone saved (kept anyway)";
/// Most a batch of rows carries, so a big library never sits in memory at once.
const BATCH_BYTES: usize = 8 * 1024 * 1024;
pub const READ_BACK_FAILED: &str = "The saved file did not read back correctly. Try again, and keep the old backup until a new one works.";

pub struct Row {
    pub key: String,
    pub value: Map<String, Value>,
    /// Where the row's json is (read when the row is asked for).
    pub file: Option<PathBuf>,
    /// Where the row's preview picture is.
    pub thumb_file: Option<PathBuf>,
}

pub struct Store {
    pub name: &'static str,
    pub key_path: Value,
    pub rows: Vec<Row>,
}

pub struct Snapshot {
    pub stores: Vec<Store>, // cards, history, trash, state
    pub local_storage: Map<String, Value>,
    pub problems: Vec<String>,
    pub unreadable: Vec<Value>,
    pub transient_cards: Vec<String>,
}

/// Node's error code for an I/O error, as the Electron app reports it.
fn code(e: &std::io::Error) -> &'static str {
    match e.raw_os_error() {
        Some(32 | 33) if cfg!(windows) => return "EBUSY",
        _ => {}
    }
    match e.kind() {
        std::io::ErrorKind::NotFound => "ENOENT",
        std::io::ErrorKind::PermissionDenied => "EPERM",
        _ => "UNKNOWN",
    }
}

/// JavaScript's Date.parse for the ISO dates the library writes; 0 when it isn't one.
fn parse_ms(v: Option<&Value>) -> Option<i64> {
    let t = v.and_then(Value::as_str).filter(|t| !t.is_empty())?;
    if let Ok(d) = chrono::DateTime::parse_from_rfc3339(t) {
        return Some(d.timestamp_millis());
    }
    chrono::NaiveDateTime::parse_from_str(t, "%Y-%m-%dT%H:%M:%S%.f").ok().map(|d| d.and_utc().timestamp_millis())
}
/// `e.updatedAt || e.createdAt`: the first one that is set (a non-empty value).
fn first_set<'a>(e: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().filter_map(|k| e.get(*k)).find(|v| match v {
        Value::Null | Value::Bool(false) => false,
        Value::String(s) => !s.is_empty(),
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        _ => true,
    })
}

/// history/<card>/2026-12-11T08-23-50-123Z.json -> ms
pub fn stamp_to_ms(name: &str) -> i64 {
    let re = regex::Regex::new(r"^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z").unwrap();
    let Some(m) = re.captures(name) else { return 0 };
    chrono::NaiveDateTime::parse_from_str(&format!("{}T{}:{}:{}.{}", &m[1], &m[2], &m[3], &m[4], &m[5]), "%Y-%m-%dT%H:%M:%S%.3f").map(|d| d.and_utc().timestamp_millis()).unwrap_or(0)
}

/// The name a saved card gives itself: its sfKey, else its title without {codes}.
/// Returns (name, from_sf_key).
fn own_name(json_text: &str) -> Option<(String, bool)> {
    let c: Value = serde_json::from_str(json_text).ok()?;
    if !(c.is_object() || c.is_array()) {
        return None;
    }
    if let Some(k) = c.get("sfKey").and_then(Value::as_str) {
        if !k.trim().is_empty() {
            return Some((k.to_string(), true));
        }
    }
    if let Some(t) = c.get("text").and_then(|t| t.get("title")).and_then(|t| t.get("text")).and_then(Value::as_str) {
        let re = regex::Regex::new(r"\{[^}]*\}").unwrap();
        let n = re.replace_all(t, "").trim().to_string();
        if !n.is_empty() {
            return Some((n, false));
        }
    }
    None
}
fn key_from_card(json_text: &str, fallback: &str) -> String {
    own_name(json_text).map(|o| o.0).unwrap_or_else(|| fallback.to_string())
}

/// A number as JavaScript would write it: whole numbers without ".0".
fn num(n: f64) -> Value {
    if n.fract() == 0.0 && n.abs() < 9.0e15 {
        json!(n as i64)
    } else {
        json!(n)
    }
}

struct Owner {
    key: String,
    created_at: Option<i64>,
}

struct Reader {
    problems: Vec<String>,
    unreadable: Vec<Value>,
    transient_cards: Vec<String>,
}

impl Reader {
    fn failed(&mut self, file: &Path, kind: &str, err: &std::io::Error, what: &str) {
        let c = code(err);
        self.unreadable.push(json!({ "path": file.display().to_string(), "code": c, "kind": kind }));
        let why = if c == "ENOENT" { "it disappeared while being read".to_string() } else { err.to_string() };
        self.problems.push(format!("Could not read {what}: {} ({c}: {why}). It is not in this copy.", file.display()));
    }
    fn read_text(&mut self, file: &Path, kind: &str, what: &str, optional: bool) -> Option<String> {
        match fs::read(file) {
            Ok(b) => Some(String::from_utf8_lossy(&b).into_owned()),
            Err(e) if optional && e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => {
                self.failed(file, kind, &e, what);
                None
            }
        }
    }
    /// (name, is_file, is_dir), in the order Node's readdirSync gives them.
    fn list_dir(&mut self, dir: &Path, kind: &str) -> Vec<(String, bool, bool)> {
        let rd = match fs::read_dir(dir) {
            Ok(rd) => rd,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return vec![],
            Err(e) => {
                self.failed(dir, kind, &e, "the folder");
                return vec![];
            }
        };
        let mut out: Vec<(String, bool, bool)> = rd
            .filter_map(|e| e.ok())
            .map(|e| {
                let t = e.file_type().ok();
                (e.file_name().to_string_lossy().into_owned(), t.is_some_and(|t| t.is_file()), t.is_some_and(|t| t.is_dir()))
            })
            .collect();
        // Node lists a folder in the order Windows gives it (as read_dir does), and sorted elsewhere.
        if !cfg!(windows) {
            out.sort_by(|a, b| a.0.cmp(&b.0));
        }
        out
    }
    fn mark_transient(&mut self, v: &mut Map<String, Value>) {
        let key = v.get("key").and_then(Value::as_str).unwrap_or_default().to_string();
        if TRANSIENT_KEYS.contains(&key.as_str()) {
            v.insert("transient".into(), json!(true));
            let note = match v.get("note").and_then(Value::as_str) {
                Some(n) if !n.is_empty() => format!("{n}; {TRANSIENT_NOTE}"),
                _ => TRANSIENT_NOTE.to_string(),
            };
            v.insert("note".into(), json!(note));
            if !self.transient_cards.contains(&key) {
                self.transient_cards.push(key);
            }
        }
    }
}

fn obj(v: Value) -> Map<String, Value> {
    match v {
        Value::Object(m) => m,
        _ => Map::new(),
    }
}

/// Reads the library folder and the auto-save, keeping only names and file paths (each row's
/// content is read by load_row when its batch is asked for). Files are only read.
pub fn read_desktop_library(library_dir: &Path, user_data_dir: Option<&Path>) -> Snapshot {
    let mut r = Reader { problems: vec![], unreadable: vec![], transient_cards: vec![] };
    let mut cards: Vec<Row> = vec![];
    let mut history: Vec<Row> = vec![];
    let mut trash: Vec<Row> = vec![];
    let mut state: Vec<Row> = vec![];

    let mut index_cards = Map::new();
    if let Some(text) = r.read_text(&library_dir.join("library.json"), "index", "the library index", true) {
        match serde_json::from_str::<Value>(&text) {
            Ok(v) => {
                if let Some(c) = v.get("cards").and_then(Value::as_object) {
                    index_cards = c.clone();
                }
            }
            Err(e) => r.problems.push(format!("library.json could not be read ({e}); cards are taken from the cards folder instead")),
        }
    }

    // Card file name -> its current owner.
    let mut owners: Vec<(String, Owner)> = vec![];
    let owner_index = |owners: &Vec<(String, Owner)>, f: &str| owners.iter().position(|(x, _)| x == f);
    for (key, e) in &index_cards {
        let Some(file_name) = e.get("file").and_then(Value::as_str).filter(|f| !f.is_empty()) else { continue };
        let created = parse_ms(e.get("createdAt"));
        match owner_index(&owners, file_name) {
            Some(i) => owners[i].1 = Owner { key: key.clone(), created_at: created },
            None => owners.push((file_name.to_string(), Owner { key: key.clone(), created_at: created })),
        }
        let file = library_dir.join("cards").join(file_name);
        if let Err(err) = fs::metadata(&file) {
            if err.kind() == std::io::ErrorKind::NotFound {
                r.problems.push(format!("{key}: its file {file_name} is missing"));
            } else {
                r.failed(&file, "card", &err, &format!("the card \"{key}\""));
            }
            continue;
        }
        let saved = parse_ms(first_set(e, &["updatedAt", "createdAt"])).unwrap_or(0);
        let mut value = obj(json!({ "key": key, "json": null, "savedAt": saved, "createdAt": created.unwrap_or(0), "desktopFile": file_name }));
        r.mark_transient(&mut value);
        cards.push(Row { key: key.clone(), value, file: Some(file), thumb_file: None });
        if let Some(thumb) = e.get("thumb").and_then(Value::as_str).filter(|t| !t.is_empty()) {
            let thumb_file = library_dir.join("thumbs").join(thumb);
            if thumb_file.exists() {
                let k = format!("thumb:{key}");
                state.push(Row { key: k.clone(), value: obj(json!({ "key": k, "dataUrl": null })), file: None, thumb_file: Some(thumb_file) });
            }
        }
    }

    // Card files the index doesn't list: still cards, so they are kept.
    let mut taken: Vec<String> = cards.iter().map(|c| c.key.clone()).collect();
    for (name, is_file, _) in r.list_dir(&library_dir.join("cards"), "folder") {
        if !is_file || !name.ends_with(".json") || owner_index(&owners, &name).is_some() {
            continue;
        }
        let file = library_dir.join("cards").join(&name);
        let Some(text) = r.read_text(&file, "card", "the card file", false) else { continue };
        let mut key = key_from_card(&text, name.strip_suffix(".json").unwrap_or(&name));
        let mut i = 2;
        while taken.contains(&key) {
            key = format!("{} ({i})", key_from_card(&text, &name));
            i += 1;
        }
        taken.push(key.clone());
        let now = chrono::Utc::now().timestamp_millis() as f64;
        let mtime = fs::metadata(&file).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(now).round();
        let mut value = obj(json!({ "key": key, "json": null, "savedAt": num(mtime), "createdAt": num(mtime), "desktopFile": name, "note": "not in library.json" }));
        r.mark_transient(&mut value);
        cards.push(Row { key: key.clone(), value, file: Some(file), thumb_file: None });
        owners.push((name.clone(), Owner { key, created_at: None }));
    }
    // The owner of a file name; on Windows `bolt` and `Bolt` are the same file and folder.
    let owner_of = |f: &str| -> Option<(String, Option<i64>)> {
        if let Some(i) = owner_index(&owners, f) {
            return Some((owners[i].1.key.clone(), owners[i].1.created_at));
        }
        let lower = f.to_lowercase();
        let hits: Vec<&(String, Owner)> = owners.iter().filter(|(x, _)| x.to_lowercase() == lower).collect();
        if hits.len() == 1 {
            Some((hits[0].1.key.clone(), hits[0].1.created_at))
        } else {
            None
        }
    };

    // Deleted cards: their own name comes first (a deleted card's file name may be reused).
    let mut deletions: HashMap<String, Vec<(f64, String)>> = HashMap::new();
    let re_trash = regex::Regex::new(r"^(\d+)-(.+)$").unwrap();
    for (name, is_file, _) in r.list_dir(&library_dir.join("trash"), "folder") {
        if !is_file || !name.ends_with(".json") {
            continue;
        }
        let trash_file = library_dir.join("trash").join(&name);
        let Some(text) = r.read_text(&trash_file, "trash", "the deleted card", false) else { continue };
        let (file, deleted_at) = match re_trash.captures(&name) {
            Some(m) => (m[2].to_string(), m[1].parse::<f64>().unwrap_or(0.0)),
            None => (name.clone(), 0.0),
        };
        let key = match own_name(&text) {
            Some((n, _)) => n,
            None => match owner_of(&file) {
                Some((k, _)) => k,
                None => file.strip_suffix(".json").unwrap_or(&file).to_string(),
            },
        };
        let mut value = obj(json!({ "key": key, "json": null, "deletedAt": num(deleted_at) }));
        r.mark_transient(&mut value);
        trash.push(Row { key: format!("desktop:trash/{name}"), value, file: Some(trash_file), thumb_file: None });
        if deleted_at != 0.0 {
            deletions.entry(file.to_lowercase()).or_default().push((deleted_at, key));
        }
    }
    for list in deletions.values_mut() {
        list.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    }

    // Earlier versions, each filed under: its sfKey; else the card that held the file name when
    // it was saved (deleted after that, else the current owner if it existed then); else its
    // own title; else the folder name.
    for (base, _, is_dir) in r.list_dir(&library_dir.join("history"), "folder") {
        if !is_dir {
            continue;
        }
        let owner = owner_of(&format!("{base}.json"));
        let dels = deletions.get(&format!("{base}.json").to_lowercase()).cloned().unwrap_or_default();
        for (name, is_file, _) in r.list_dir(&library_dir.join("history").join(&base), "folder") {
            if !is_file || !name.ends_with(".json") {
                continue;
            }
            let hist_file = library_dir.join("history").join(&base).join(&name);
            let Some(text) = r.read_text(&hist_file, "history", "the earlier version", false) else { continue };
            let saved_at = stamp_to_ms(&name);
            let own = own_name(&text);
            let mut key = String::new();
            if let Some((n, true)) = &own {
                key = n.clone();
            }
            if key.is_empty() && saved_at != 0 {
                if let Some(d) = dels.iter().find(|d| d.0 >= saved_at as f64) {
                    key = d.1.clone();
                }
            }
            if key.is_empty() {
                if let Some((k, created)) = &owner {
                    if created.is_none() || saved_at == 0 || Some(saved_at) >= *created {
                        key = k.clone();
                    }
                }
            }
            if key.is_empty() {
                key = own.map(|o| o.0).unwrap_or_else(|| base.clone());
            }
            let mut value = obj(json!({ "key": key, "json": null, "savedAt": saved_at }));
            r.mark_transient(&mut value);
            history.push(Row { key: format!("desktop:history/{base}/{name}"), value, file: Some(hist_file), thumb_file: None });
        }
    }

    let mut local_storage = Map::new();
    if let Some(ud) = user_data_dir {
        if let Some(auto) = r.read_text(&ud.join("autosave").join("current.json"), "autosave", "the auto-save", true) {
            match serde_json::from_str::<Value>(&auto) {
                Ok(a) => {
                    if let Some(j) = a.get("json").and_then(Value::as_str) {
                        let name = first_set(&a, &["name"]).cloned().unwrap_or(json!(""));
                        let saved = parse_ms(a.get("savedAt")).unwrap_or(0);
                        state.push(Row { key: "autosave".into(), value: obj(json!({ "key": "autosave", "json": j, "name": name, "savedAt": saved })), file: None, thumb_file: None });
                    }
                }
                Err(_) => r.problems.push("the auto-save file could not be read".into()),
            }
        }
        if let Some(cfg) = r.read_text(&ud.join("config.json"), "config", "the settings file", true) {
            local_storage.insert("sf-desktop-config".into(), json!(cfg));
        }
    }

    Snapshot {
        stores: vec![
            Store { name: "cards", key_path: json!("key"), rows: cards },
            Store { name: "history", key_path: Value::Null, rows: history },
            Store { name: "trash", key_path: Value::Null, rows: trash },
            Store { name: "state", key_path: json!("key"), rows: state },
        ],
        local_storage,
        problems: r.problems,
        unreadable: r.unreadable,
        transient_cards: r.transient_cards,
    }
}

/// What the page gets when it opens the library for a backup (beside the id).
pub fn open_info(snap: &Snapshot) -> Value {
    let mut stores = Map::new();
    for st in &snap.stores {
        stores.insert(st.name.into(), json!({ "keyPath": st.key_path, "autoIncrement": false, "count": st.rows.len() }));
    }
    json!({ "stores": stores, "localStorage": snap.local_storage, "problems": snap.problems, "unreadable": snap.unreadable, "transientCards": snap.transient_cards })
}

/// A row with its content read in: { key, value }.
pub fn load_row(row: &Row) -> std::io::Result<Value> {
    let mut value = row.value.clone();
    if let Some(f) = &row.file {
        value.insert("json".into(), json!(String::from_utf8_lossy(&fs::read(f)?)));
    } else if let Some(f) = &row.thumb_file {
        value.insert("dataUrl".into(), json!(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(fs::read(f)?))));
    }
    Ok(json!({ "key": row.key, "value": value }))
}

/// { rows: [{ key, value }], next, problems }: from `start`, up to `count` rows (200 at most)
/// or about BATCH_BYTES of content. A file that can no longer be read is left out and named.
pub fn rows(snap: &Snapshot, store: &str, start: usize, count: usize) -> Value {
    let Some(st) = snap.stores.iter().find(|s| s.name == store) else { return json!({ "rows": [], "next": start, "problems": [] }) };
    let max = count.clamp(1, 200);
    let mut out = vec![];
    let mut problems = vec![];
    let mut bytes = 0usize;
    let mut i = start;
    while i < st.rows.len() && out.len() < max && bytes < BATCH_BYTES {
        let r = &st.rows[i];
        match load_row(r) {
            Ok(row) => {
                bytes += row["value"]["json"].as_str().or(row["value"]["dataUrl"].as_str()).map_or(0, str::len);
                out.push(row);
            }
            Err(e) => {
                let f = r.file.as_ref().or(r.thumb_file.as_ref()).map(|p| p.display().to_string()).unwrap_or_default();
                problems.push(format!("Could not read {f} ({}); it is not in this backup.", code(&e)));
            }
        }
        i += 1;
    }
    json!({ "rows": out, "next": i, "problems": problems })
}

/// Reads a finished backup zip back: the backup inside must decompress with matching check
/// numbers, and every line must be there with the end line last. Streams the file, a piece at
/// a time. Returns the backup's summary.
pub fn verify_backup_file(file: &Path) -> Result<Value, String> {
    let bad = || READ_BACK_FAILED.to_string();
    let f = fs::File::open(file).map_err(|_| bad())?;
    let mut zip = zip::ZipArchive::new(std::io::BufReader::new(f)).map_err(|_| bad())?;
    let skip = regex::Regex::new(r"(^|/)(__MACOSX|\.)").unwrap();
    let idx = (0..zip.len()).find(|&i| zip.name_for_index(i).is_some_and(|n| n.to_lowercase().ends_with(".sfbackup") && !skip.is_match(n))).ok_or_else(bad)?;
    let mut entry = zip.by_index(idx).map_err(|_| bad())?;
    if entry.encrypted() || !matches!(entry.compression(), zip::CompressionMethod::Stored | zip::CompressionMethod::Deflated) {
        return Err(bad());
    }
    let expected = entry.size();
    let mut buf = vec![0u8; 1 << 20];
    let mut size = 0u64;
    let mut lines = 0u64;
    let mut tail: Vec<u8> = vec![];
    let mut tail_too_long = false;
    let mut last = String::new();
    loop {
        // The zip reader checks the CRC when the entry's end is reached (an error if it differs).
        let n = entry.read(&mut buf).map_err(|_| bad())?;
        if n == 0 {
            break;
        }
        size += n as u64;
        let chunk = &buf[..n];
        let mut from = 0;
        for (i, b) in chunk.iter().enumerate() {
            if *b != b'\n' {
                continue;
            }
            let len = if tail_too_long { usize::MAX } else { tail.len() + (i - from) };
            if len > 0 {
                lines += 1;
                last = if len < 1 << 20 {
                    let mut l = std::mem::take(&mut tail);
                    l.extend_from_slice(&chunk[from..i]);
                    String::from_utf8_lossy(&l).into_owned()
                } else {
                    String::new()
                };
            }
            tail.clear();
            tail_too_long = false;
            from = i + 1;
        }
        let rest = &chunk[from..];
        if !tail_too_long && tail.len() + rest.len() <= 1 << 20 {
            tail.extend_from_slice(rest);
        } else {
            tail.clear();
            tail_too_long = true;
        }
    }
    if tail_too_long || !tail.is_empty() {
        lines += 1;
        last = if tail_too_long { "x".into() } else { String::from_utf8_lossy(&tail).into_owned() };
    }
    if size != expected {
        return Err(bad());
    }
    let end: Option<Value> = if last.starts_with("{\"t\":\"end\"") { serde_json::from_str(&last).ok() } else { None };
    match end {
        Some(e) if e["lines"].as_u64() == Some(lines) => Ok(e.get("summary").cloned().unwrap_or(Value::Null)),
        _ => Err(bad()),
    }
}

// ------------------------------------------------------------------ open reads and saves
pub struct Save {
    pub file: Option<fs::File>,
    pub tmp: PathBuf,
    pub final_path: PathBuf,
}

#[derive(Default)]
pub struct Sessions {
    seq: u64,
    reads: Vec<(u64, Snapshot)>,
    saves: HashMap<u64, Save>,
}

impl Sessions {
    pub fn open_read(&mut self, snap: Snapshot) -> (u64, Value) {
        self.seq += 1;
        let info = open_info(&snap);
        // A page that never closed its read (it was reloaded) doesn't keep the library in memory for long.
        while self.reads.len() >= 4 {
            self.reads.remove(0);
        }
        self.reads.push((self.seq, snap));
        (self.seq, info)
    }
    pub fn read(&self, id: u64) -> Option<&Snapshot> {
        self.reads.iter().find(|(i, _)| *i == id).map(|(_, s)| s)
    }
    pub fn close_read(&mut self, id: u64) {
        self.reads.retain(|(i, _)| *i != id);
    }
    /// "<final>.part-<pid>", opened for writing.
    pub fn begin_save(&mut self, final_path: PathBuf) -> std::io::Result<u64> {
        if let Some(dir) = final_path.parent() {
            sweep_stale_parts(dir, std::process::id(), std::time::Duration::from_secs(600));
        }
        let tmp = PathBuf::from(format!("{}.part-{}", final_path.display(), std::process::id()));
        let file = fs::File::create(&tmp)?;
        self.seq += 1;
        self.saves.insert(self.seq, Save { file: Some(file), tmp, final_path });
        Ok(self.seq)
    }
    pub fn write(&mut self, id: u64, bytes: &[u8]) -> Result<(), String> {
        use std::io::Write;
        let s = self.saves.get_mut(&id).ok_or("This backup was already closed.")?;
        let f = s.file.as_mut().ok_or("This backup was already closed.")?;
        f.write_all(bytes).map_err(|e| e.to_string())
    }
    pub fn take_save(&mut self, id: u64) -> Option<Save> {
        self.saves.remove(&id)
    }
    pub fn abort(&mut self, id: u64) {
        if let Some(mut s) = self.saves.remove(&id) {
            drop(s.file.take());
            let _ = fs::remove_file(&s.tmp);
        }
    }
    /// The page went away: let go of its reads and remove its unfinished files.
    pub fn drop_all(&mut self) {
        self.reads.clear();
        let ids: Vec<u64> = self.saves.keys().copied().collect();
        for id in ids {
            self.abort(id);
        }
    }
}

/// Removes unfinished backups ("<name>.zip.part-<pid>") that an earlier run of the app left
/// behind when it was closed mid-export: another process's, untouched for at least `idle`.
fn sweep_stale_parts(dir: &Path, own_pid: u32, idle: std::time::Duration) {
    let Ok(list) = fs::read_dir(dir) else { return };
    for e in list.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some((stem, pid)) = name.rsplit_once(".part-") else { continue };
        let Ok(pid) = pid.parse::<u32>() else { continue };
        if pid == own_pid || !stem.to_ascii_lowercase().ends_with(".zip") {
            continue;
        }
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age >= idle);
        if old && e.file_type().is_ok_and(|t| t.is_file()) {
            let _ = fs::remove_file(e.path());
        }
    }
}

/// Syncs, closes, checks and renames a finished save. On any failure the .part file is removed.
pub fn finish_save(mut s: Save) -> Result<Value, String> {
    let done = (|| {
        if let Some(f) = s.file.take() {
            f.sync_all().map_err(|e| e.to_string())?;
        }
        let summary = verify_backup_file(&s.tmp)?;
        fs::rename(&s.tmp, &s.final_path).map_err(|e| e.to_string())?;
        Ok(json!({ "path": s.final_path.display().to_string(), "summary": summary }))
    })();
    if done.is_err() {
        drop(s.file.take());
        let _ = fs::remove_file(&s.tmp);
    }
    done
}

/// A file name the user can save to: without the characters Windows refuses.
pub fn clean_file_name(name: &str) -> String {
    let re = regex::Regex::new(r#"[<>:"/\\|?*\x00-\x1f]+"#).unwrap();
    let n = re.replace_all(name, "").into_owned();
    if n.trim().is_empty() {
        "Spellforge backup.zip".into()
    } else {
        n
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sf-backup-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn reads_cards_history_trash_and_autosave() {
        let lib = tmp("lib");
        let ud = tmp("ud");
        fs::create_dir_all(lib.join("cards")).unwrap();
        fs::create_dir_all(lib.join("history").join("Bolt")).unwrap();
        fs::create_dir_all(lib.join("trash")).unwrap();
        fs::create_dir_all(lib.join("thumbs")).unwrap();
        fs::create_dir_all(ud.join("autosave")).unwrap();
        fs::write(lib.join("library.json"), r#"{"version":1,"cards":{"Bolt":{"file":"Bolt.json","createdAt":"2026-12-01T00:00:00.000Z","updatedAt":"2026-12-02T00:00:00.000Z","thumb":"Bolt.jpg"},"Gone":{"file":"Gone.json","createdAt":"2026-12-01T00:00:00.000Z"}}}"#).unwrap();
        fs::write(lib.join("cards").join("Bolt.json"), r#"{"text":{"title":{"text":"Bolt"}}}"#).unwrap();
        fs::write(lib.join("cards").join("Stray.json"), r#"{"text":{"title":{"text":"Stray {w}"}}}"#).unwrap();
        fs::write(lib.join("thumbs").join("Bolt.jpg"), [0xff, 0xd8]).unwrap();
        fs::write(lib.join("history").join("Bolt").join("2026-12-01T10-00-00-000Z.json"), r#"{"a":1}"#).unwrap();
        fs::write(lib.join("trash").join("1700000000000-Old.json"), r#"{"sfKey":"Old card"}"#).unwrap();
        fs::write(ud.join("autosave").join("current.json"), r#"{"json":"{}","name":"Draft","savedAt":"2026-12-03T00:00:00.000Z"}"#).unwrap();
        let snap = read_desktop_library(&lib, Some(&ud));
        let info = open_info(&snap);
        assert_eq!(info["stores"]["cards"]["count"], 2);
        assert_eq!(info["problems"].as_array().unwrap().len(), 1, "{:?}", info["problems"]); // Gone's file is missing
        let cards = rows(&snap, "cards", 0, 50);
        assert_eq!(cards["rows"][0]["key"], "Bolt");
        assert_eq!(cards["rows"][0]["value"]["savedAt"], 1796169600000i64);
        assert_eq!(cards["rows"][1]["key"], "Stray");
        assert_eq!(cards["rows"][1]["value"]["note"], "not in library.json");
        let hist = rows(&snap, "history", 0, 50);
        assert_eq!(hist["rows"][0]["key"], "desktop:history/Bolt/2026-12-01T10-00-00-000Z.json");
        assert_eq!(hist["rows"][0]["value"]["key"], "Bolt");
        assert_eq!(hist["rows"][0]["value"]["savedAt"], 1796119200000i64);
        let tr = rows(&snap, "trash", 0, 50);
        assert_eq!(tr["rows"][0]["value"]["key"], "Old card");
        assert_eq!(tr["rows"][0]["value"]["deletedAt"], 1700000000000i64);
        let st = rows(&snap, "state", 0, 50);
        assert_eq!(st["rows"][0]["value"]["dataUrl"], "data:image/jpeg;base64,/9g=");
        assert_eq!(st["rows"][1]["value"]["name"], "Draft");
        assert_eq!(rows(&snap, "cards", 1, 1)["next"], 2);
    }

    #[test]
    fn verify_accepts_a_whole_backup_and_refuses_a_cut_one() {
        use std::io::Write;
        let d = tmp("verify");
        let body = "{\"t\":\"head\"}\n{\"t\":\"r\"}\n{\"t\":\"end\",\"summary\":{\"cards\":1},\"lines\":3}\n";
        let make = |name: &str, text: &str| {
            let p = d.join(name);
            let mut w = zip::ZipWriter::new(fs::File::create(&p).unwrap());
            w.start_file("README.txt", zip::write::SimpleFileOptions::default()).unwrap();
            w.write_all(b"hi").unwrap();
            w.start_file("Spellforge backup 2026-12-15.sfbackup", zip::write::SimpleFileOptions::default()).unwrap();
            w.write_all(text.as_bytes()).unwrap();
            w.finish().unwrap();
            p
        };
        assert_eq!(verify_backup_file(&make("good.zip", body)).unwrap()["cards"], 1);
        assert!(verify_backup_file(&make("short.zip", &body.replace("\"lines\":3", "\"lines\":4"))).is_err());
        let cut = d.join("cut.zip");
        let all = fs::read(d.join("good.zip")).unwrap();
        fs::write(&cut, &all[..all.len() - 30]).unwrap();
        assert!(verify_backup_file(&cut).is_err());
    }

    #[test]
    fn saves_are_written_to_a_part_file_and_renamed_only_when_checked() {
        let d = tmp("save");
        let mut s = Sessions::default();
        let id = s.begin_save(d.join("b.zip")).unwrap();
        s.write(id, b"not a zip").unwrap();
        assert!(finish_save(s.take_save(id).unwrap()).is_err());
        assert!(!d.join("b.zip").exists());
        assert_eq!(fs::read_dir(&d).unwrap().count(), 0, "the .part file is removed");
        assert_eq!(clean_file_name("a:b?.zip"), "ab.zip");
    }

    #[test]
    fn stale_part_files_from_another_run_are_swept() {
        let d = std::env::temp_dir().join(format!("sf-sweep-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        let other = d.join("Spellforge backup 2026-12-15.zip.part-1");
        let mine = d.join(format!("Spellforge backup 2026-12-15.zip.part-{}", std::process::id()));
        let unrelated = d.join("notes.txt.part-1");
        for f in [&other, &mine, &unrelated] {
            fs::write(f, b"x").unwrap();
        }
        sweep_stale_parts(&d, std::process::id(), std::time::Duration::from_secs(3600));
        assert!(other.exists(), "a recent file is left alone");
        sweep_stale_parts(&d, std::process::id(), std::time::Duration::ZERO);
        assert!(!other.exists() && mine.exists() && unrelated.exists());
        let _ = fs::remove_dir_all(&d);
    }
}

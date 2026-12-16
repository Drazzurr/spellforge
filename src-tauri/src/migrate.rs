//! Brings the Electron app's data into this app without ever changing the Electron app's
//! folders: everything is copied, the originals are only read.
//!
//!  - Card library (Documents/Spellforge/Library or the folder in the old config.json):
//!    every card, the trash and the previews are copied before the library opens; earlier
//!    versions (history) right after, in the background.
//!  - Auto-saved card (crash recovery).
//!  - Settings the old app kept in its browser storage (decks, sets, favourites, tips...):
//!    read from its "Local Storage" files and handed to the import page once (import.html).
//!  - My frames, My fonts and templates (IndexedDB): see idb.rs and import.html.
//!
//! Import safety (guard.rs): nothing from the old app is ever run. Links (symlinks, junctions)
//! and anything that isn't a plain file are never followed or copied, and files far bigger than
//! any card are left out. Every card, earlier version and deleted card is checked before it
//! lands; one that fails is kept whole in the library's quarantine/ folder (never listed or
//! loaded) with its reasons in quarantine/held.jsonl, so nothing is lost.

use crate::library::{read_index, write_atomic, Library};
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Progress of the first-run card copy, for the "Bringing over your cards" page.
pub static COPY_DONE: AtomicU64 = AtomicU64::new(0);
pub static COPY_TOTAL: AtomicU64 = AtomicU64::new(0);

/// Largest file copied from the old library (a card with all its art is far smaller).
pub const MAX_FILE: u64 = 128 * 1024 * 1024;

/// What an entry in the old folders is: only plain folders and plain files are ever copied.
/// Links (symlinks, and junctions on Windows) are never followed: they could point anywhere
/// on the computer.
enum Kind {
    Dir,
    File,
    Skip(&'static str),
}
fn kind_of(e: &fs::DirEntry) -> std::io::Result<Kind> {
    let ft = e.file_type()?; // does not follow links
    if ft.is_symlink() {
        return Ok(Kind::Skip("link"));
    }
    if ft.is_dir() {
        return Ok(Kind::Dir);
    }
    if !ft.is_file() {
        return Ok(Kind::Skip("link"));
    }
    let len = fs::symlink_metadata(e.path())?.len();
    Ok(if len > MAX_FILE { Kind::Skip("too-big") } else { Kind::File })
}

/// Copies a folder tree. Leftover temp files from interrupted writes are skipped, and so are
/// top-level folders named in `skip`, links and oversize files (listed in quarantine/held.jsonl).
pub fn copy_tree(from: &Path, to: &Path, count: &mut u64) -> std::io::Result<()> {
    copy_tree_except(from, to, &[], count)
}

pub fn copy_tree_except(from: &Path, to: &Path, skip: &[&str], count: &mut u64) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)? {
        let e = e?;
        let name = e.file_name();
        let name_s = name.to_string_lossy();
        if name_s.contains(".tmp-") || skip.contains(&name_s.as_ref()) {
            continue;
        }
        let src = e.path();
        let dst = to.join(&name);
        match kind_of(&e)? {
            Kind::Dir => copy_tree(&src, &dst, count)?,
            Kind::File => {
                fs::copy(&src, &dst)?;
                *count += 1;
                COPY_DONE.fetch_add(1, Ordering::Relaxed);
            }
            Kind::Skip(code) => SKIPPED.lock().unwrap_or_else(|e| e.into_inner()).push((src.display().to_string(), code)),
        }
    }
    Ok(())
}

/// Files left out of the last copy (links, oversize), noted in the library's held.jsonl.
static SKIPPED: std::sync::Mutex<Vec<(String, &'static str)>> = std::sync::Mutex::new(Vec::new());

// ------------------------------------------------------------------ quarantine
/// Where the library keeps what failed the safety check: never listed, loaded or backed up as
/// cards, and never deleted by the app.
pub fn quarantine_dir(lib_dir: &Path) -> PathBuf {
    lib_dir.join("quarantine")
}

/// Keeps `bytes` (a card, version or record that failed the check) in quarantine/ and notes
/// why in held.jsonl. Returns false if it couldn't be written (the caller then leaves it out
/// and says so; the old app still has it unchanged).
pub fn hold(lib_dir: &Path, kind: &str, key: &str, file_name: &str, bytes: &[u8], reasons: &[crate::guard::Reason]) -> bool {
    let dir = quarantine_dir(lib_dir);
    if fs::create_dir_all(&dir).is_err() {
        return false;
    }
    // The same thing kept aside before (a rerun of the import): already safe, not kept twice.
    let fp = format!("{:016x}-{}", fnv(bytes), bytes.len());
    let seen = fs::read_to_string(dir.join("held.jsonl")).unwrap_or_default().lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).any(|v| v["kind"] == kind && v["key"] == key && v["fp"] == fp.as_str() && v["file"].as_str().is_some_and(|f| dir.join(f).is_file()));
    if seen {
        return true;
    }
    let ms = chrono::Utc::now().timestamp_millis();
    let safe: String = file_name.chars().map(|c| if c.is_alphanumeric() || "-_. ()".contains(c) { c } else { '_' }).take(120).collect();
    let mut name = format!("{ms}-{kind}-{safe}");
    let mut n = 2;
    while dir.join(&name).exists() {
        name = format!("{ms}-{n}-{kind}-{safe}");
        n += 1;
    }
    if !name.ends_with(".json") {
        name.push_str(".held");
    }
    if write_atomic(&dir.join(&name), bytes).is_err() {
        return false;
    }
    note(lib_dir, json!({ "at": crate::library::now_iso(), "kind": kind, "key": key, "file": name, "fp": fp, "reasons": reasons, "why": crate::guard::describe(reasons) }));
    true
}

fn fnv(b: &[u8]) -> u64 {
    b.iter().fold(0xcbf29ce484222325u64, |h, &x| (h ^ x as u64).wrapping_mul(0x100000001b3))
}

/// The old app's settings and browser databases (read by read_old_local_storage and idb.rs)
/// with everything that fails the check taken out and kept in quarantine/. Returns how many
/// were kept aside. Nothing in them is ever run; what passes is written as plain data.
pub fn filter_browser_data(lib_dir: &Path, ls: &mut Map<String, Value>, dbs: &mut Vec<crate::idb::Database>) -> usize {
    let mut held = 0;
    let keys: Vec<String> = ls.keys().cloned().collect();
    for k in keys {
        let v = ls[&k].as_str().map(String::from).unwrap_or_else(|| ls[&k].to_string());
        let reasons = crate::guard::check_setting(&k, &v);
        if reasons.is_empty() {
            continue;
        }
        ls.remove(&k);
        let bytes = json!({ "key": k, "value": v }).to_string();
        hold(lib_dir, "setting", &k, "setting.json", bytes.as_bytes(), &reasons);
        held += 1;
    }
    // A database or store with a hidden field name for a name is never created here.
    let bad = |n: &str| crate::guard::BAD_KEYS.contains(&n) || n.encode_utf16().count() > crate::guard::KEY_LENGTH;
    dbs.retain(|d| {
        let names = std::iter::once(d.name.as_str()).chain(d.stores.iter().map(|s| s.name.as_str()));
        if !names.clone().any(bad) {
            return true;
        }
        let r = [crate::guard::Reason { code: "bad-key", at: format!("database {}", d.name.chars().take(60).collect::<String>()), detail: None }];
        let stores: Vec<Value> = d.stores.iter().map(|s| json!({ "name": s.name, "keyPath": s.key_path, "records": s.records })).collect();
        let bytes = json!({ "database": d.name, "stores": stores }).to_string();
        hold(lib_dir, "database", &d.name.chars().take(200).collect::<String>(), "database.json", bytes.as_bytes(), &r);
        held += 1;
        false
    });
    for d in dbs.iter_mut() {
        for s in d.stores.iter_mut() {
            let (db, store) = (d.name.clone(), s.name.clone());
            let kp = s.key_path.as_str().map(String::from);
            s.records.retain(|rec| {
                let reasons = crate::guard::check_db_record(&db, &store, rec);
                if reasons.is_empty() {
                    return true;
                }
                let id = kp.as_deref().and_then(|k| rec.get(k)).map(|v| v.as_str().map(String::from).unwrap_or_else(|| v.to_string())).unwrap_or_default();
                let key = format!("{db}/{store}/{}", id.chars().take(200).collect::<String>());
                let bytes = json!({ "database": db, "store": store, "record": rec }).to_string();
                hold(lib_dir, "record", &key, "record.json", bytes.as_bytes(), &reasons);
                held += 1;
                false
            });
        }
    }
    held
}

fn note(lib_dir: &Path, line: Value) {
    use std::io::Write;
    let dir = quarantine_dir(lib_dir);
    let _ = fs::create_dir_all(&dir);
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(dir.join("held.jsonl")) {
        let _ = writeln!(f, "{line}");
    }
}

/// Notes the files the last copy left out (links, oversize) and clears the list.
fn note_skipped(lib_dir: &Path) -> usize {
    let list = std::mem::take(&mut *SKIPPED.lock().unwrap_or_else(|e| e.into_inner()));
    for (path, code) in &list {
        let r = [crate::guard::Reason { code: if *code == "link" { "link" } else { "too-big" }, at: path.clone(), detail: None }];
        note(lib_dir, json!({ "at": crate::library::now_iso(), "kind": "file", "key": path, "file": null, "reasons": r, "why": crate::guard::describe(&r) }));
    }
    list.len()
}

/// The card names kept aside so far (so they don't read as "missing").
pub fn held_keys(lib_dir: &Path) -> std::collections::HashSet<String> {
    fs::read_to_string(quarantine_dir(lib_dir).join("held.jsonl"))
        .unwrap_or_default()
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|v| v["kind"] == "card")
        .filter_map(|v| v["key"].as_str().map(String::from))
        .collect()
}

/// How many things the library keeps aside.
pub fn held_count(lib_dir: &Path) -> usize {
    fs::read_to_string(quarantine_dir(lib_dir).join("held.jsonl")).map(|t| t.lines().filter(|l| !l.trim().is_empty()).count()).unwrap_or(0)
}

/// Checks every card in a library folder's index (a fresh copy, or an existing library once):
/// cards that fail move to quarantine/ and leave the index. Trash files are checked the same
/// way. Returns how many were kept aside.
pub fn check_library(lib_dir: &Path) -> usize {
    let mut index = read_index(lib_dir);
    let mut held = 0;
    let mut changed = false;
    // The index keeps only the fields this app writes, each of the kind it writes.
    let clean = clean_index(&index);
    if clean != index {
        index = clean;
        changed = true;
    }
    if let Some(cards) = index["cards"].as_object_mut() {
        let keys: Vec<String> = cards.keys().cloned().collect();
        for key in keys {
            // A thumbnail that isn't really a picture is dropped (the app makes a new one).
            if let Some(t) = cards[&key]["thumb"].as_str().filter(|t| crate::library::plain_file_name(t)).map(String::from) {
                let tp = lib_dir.join("thumbs").join(&t);
                let ok = fs::symlink_metadata(&tp).map(|m| m.is_file() && m.len() <= 16 * 1024 * 1024).unwrap_or(false)
                    && fs::read(&tp).ok().and_then(|b| crate::guard::picture_kind(&b).filter(|k| *k != "svg")).is_some();
                if !ok {
                    let _ = fs::remove_file(&tp);
                    if let Some(o) = cards.get_mut(&key).and_then(|e| e.as_object_mut()) {
                        o.remove("thumb");
                    }
                    changed = true;
                }
            }
            let e = &cards[&key];
            let Some(file) = e["file"].as_str().filter(|f| crate::library::plain_file_name(f)).map(String::from) else { continue };
            let path = lib_dir.join("cards").join(&file);
            let Ok(bytes) = fs::read(&path) else { continue };
            let reasons = check_old_card(&key, &bytes);
            if reasons.is_empty() {
                continue;
            }
            if !hold(lib_dir, "card", &key, &file, &bytes, &reasons) {
                continue; // can't keep it aside: leave it where it is rather than lose it
            }
            let _ = fs::remove_file(&path);
            if let Some(t) = e["thumb"].as_str().filter(|t| crate::library::plain_file_name(t)) {
                let _ = fs::remove_file(lib_dir.join("thumbs").join(t));
            }
            cards.remove(&key);
            held += 1;
            changed = true;
        }
    }
    if changed {
        let _ = write_atomic(&lib_dir.join("library.json"), serde_json::to_string_pretty(&index).unwrap_or_default().as_bytes());
    }
    held + check_folder(lib_dir, "trash", "deleted")
}

/// The library index with only the fields this app writes: file (a plain file name),
/// createdAt / updatedAt (short text), set (short plain text), thumb (a plain file name).
pub fn clean_index(index: &Value) -> Value {
    let mut cards = Map::new();
    for (key, e) in index["cards"].as_object().into_iter().flatten() {
        let Some(file) = e["file"].as_str().filter(|f| crate::library::plain_file_name(f)) else { continue };
        let mut o = Map::new();
        o.insert("file".into(), Value::String(file.into()));
        for k in ["createdAt", "updatedAt"] {
            if let Some(v) = e[k].as_str().filter(|v| v.len() <= 64 && !v.contains('<')) {
                o.insert(k.into(), Value::String(v.into()));
            }
        }
        if let Some(v) = e["set"].as_str().filter(|v| v.len() <= 256 && crate::guard::check_value(&Value::String((*v).into()), "set", false).is_empty()) {
            o.insert("set".into(), Value::String(v.into()));
        }
        if let Some(v) = e["thumb"].as_str().filter(|t| crate::library::plain_file_name(t)) {
            o.insert("thumb".into(), Value::String(v.into()));
        }
        cards.insert(key.clone(), Value::Object(o));
    }
    json!({ "version": 1, "cards": cards })
}

/// Checks one card read from the old library (its name and its file). Empty = fine.
pub fn check_old_card(key: &str, bytes: &[u8]) -> Vec<crate::guard::Reason> {
    let mut reasons = Vec::new();
    if key.encode_utf16().count() > crate::guard::KEY_LENGTH {
        reasons.push(crate::guard::Reason { code: "too-big", at: "card name".into(), detail: None });
    } else {
        reasons.extend(crate::guard::check_value(&Value::String(key.into()), "card name", false));
    }
    reasons.extend(crate::guard::check_card_bytes(bytes, "card"));
    reasons
}

/// Reads one card file from the old library: plain files only (never a link), at most MAX_FILE.
fn read_old_file(path: &Path) -> Option<Vec<u8>> {
    let m = fs::symlink_metadata(path).ok()?;
    if !m.is_file() || m.len() > MAX_FILE {
        return None;
    }
    fs::read(path).ok()
}

/// Checks the .json files in one folder of the library (trash/, or a card's history folder).
fn check_folder(lib_dir: &Path, sub: &str, kind: &str) -> usize {
    let dir = lib_dir.join(sub);
    let Ok(rd) = fs::read_dir(&dir) else { return 0 };
    let mut held = 0;
    for e in rd.filter_map(|e| e.ok()) {
        let name = e.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".json") || !matches!(kind_of(&e), Ok(Kind::File)) {
            continue;
        }
        let Ok(bytes) = fs::read(e.path()) else { continue };
        let reasons = crate::guard::check_card_bytes(&bytes, kind);
        if !reasons.is_empty() && hold(lib_dir, kind, &format!("{sub}/{name}"), &name, &bytes, &reasons) {
            let _ = fs::remove_file(e.path());
            held += 1;
        }
    }
    held
}

/// Once per library: checks what an earlier version of this app brought in before the check
/// existed. Marked done in quarantine/checked-v1.
pub fn check_existing_library_once(lib_dir: &Path) -> Option<usize> {
    let mark = quarantine_dir(lib_dir).join("checked-v1");
    if mark.exists() || !lib_dir.join("library.json").exists() {
        return None;
    }
    let before = held_lines(lib_dir).len();
    let mut held = check_library(lib_dir);
    if let Ok(rd) = fs::read_dir(lib_dir.join("history")) {
        for e in rd.filter_map(|e| e.ok()) {
            if matches!(kind_of(&e), Ok(Kind::Dir)) {
                held += check_folder(lib_dir, &format!("history/{}", e.file_name().to_string_lossy()), "version");
            }
        }
    }
    let _ = fs::create_dir_all(quarantine_dir(lib_dir));
    // What was moved out of the library is told once, at the next chance (see take_to_tell).
    remember_to_tell(lib_dir, before);
    let _ = fs::write(&mark, crate::library::now_iso());
    Some(held)
}

/// Adds what was kept aside since `before` (a count of held.jsonl lines) to what the person is
/// told once, at the next chance (take_to_tell). Anything not told yet is kept.
fn remember_to_tell(lib_dir: &Path, before: usize) {
    let moved: Vec<Value> = held_lines(lib_dir).into_iter().skip(before).map(|v| json!({ "kind": v["kind"], "key": v["key"], "why": v["why"] })).collect();
    if moved.is_empty() {
        return;
    }
    let f = quarantine_dir(lib_dir).join("to-tell.json");
    let mut items = fs::read_to_string(&f).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["items"].as_array().cloned()).unwrap_or_default();
    items.extend(moved);
    let _ = fs::create_dir_all(quarantine_dir(lib_dir));
    let _ = write_atomic(&f, json!({ "items": items }).to_string().as_bytes());
}

fn held_lines(lib_dir: &Path) -> Vec<Value> {
    fs::read_to_string(quarantine_dir(lib_dir).join("held.jsonl")).unwrap_or_default().lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

/// What the one-time check of an existing library moved aside and hasn't been told yet. Taking
/// it marks it told, so the message shows once.
pub fn take_to_tell(lib_dir: &Path) -> Vec<Value> {
    let f = quarantine_dir(lib_dir).join("to-tell.json");
    let items = fs::read_to_string(&f).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["items"].as_array().cloned()).unwrap_or_default();
    let _ = fs::rename(&f, quarantine_dir(lib_dir).join("told.json"));
    items
}

fn count_files(dir: &Path, skip: &[&str]) -> u64 {
    let Ok(rd) = fs::read_dir(dir) else { return 0 };
    rd.filter_map(|e| e.ok())
        .filter(|e| !skip.contains(&e.file_name().to_string_lossy().as_ref()))
        .map(|e| if e.path().is_dir() { count_files(&e.path(), &[]) } else { 1 })
        .sum()
}

/// True until the old library has been copied in full once (the report is written only then).
pub fn library_copy_pending(old_dir: &Path, report_file: &Path) -> bool {
    !report_file.exists() && old_dir.join("library.json").exists()
}

/// First run: copies the old library into `new_dir`. Done only once it has fully worked (the
/// report is saved then); until then every start tries again. When `new_dir` already has a
/// library (an earlier try stopped part way, or cards were saved since), only the cards it
/// doesn't have are added and nothing there is overwritten. Returns the report.
pub fn copy_library_once(old_dir: &Path, new_dir: &Path, report_file: &Path) -> Option<Value> {
    if report_file.exists() || old_dir == new_dir {
        return None;
    }
    if new_dir.join("library.json").exists() && old_dir.join("library.json").exists() && old_dir != new_dir {
        return Some(merge_missing(old_dir, new_dir, report_file));
    }
    if !old_dir.join("library.json").exists() {
        let report = json!({ "at": crate::library::now_iso(), "from": old_dir, "to": new_dir, "found": false });
        let _ = write_atomic(report_file, serde_json::to_string_pretty(&report).unwrap().as_bytes());
        return Some(report);
    }
    let staging = PathBuf::from(format!("{}.importing", new_dir.display()));
    let _ = fs::remove_dir_all(&staging);
    let mut files = 0;
    COPY_TOTAL.store(count_files(old_dir, &["history"]).max(1), Ordering::Relaxed);
    // Earlier versions (history/) can be large, so they are copied after the window opens
    // (copy_history_later); everything else is copied before the library opens.
    let mut copied = copy_tree_except(old_dir, &staging, &["history"], &mut files);
    // Check every card in the old index made it, byte for byte.
    let old_index = read_index(old_dir);
    let mut missing = Vec::new();
    let mut cards = 0;
    if let Some(map) = old_index["cards"].as_object() {
        for (key, e) in map {
            cards += 1;
            let Some(file) = e["file"].as_str().filter(|f| crate::library::plain_file_name(f)) else { continue };
            let a = fs::read(old_dir.join("cards").join(file));
            let b = fs::read(staging.join("cards").join(file));
            match (a, b) {
                (Ok(a), Ok(b)) if a == b => {}
                (Err(_), _) => {} // the old app had lost this file already: nothing to copy
                _ => missing.push(key.clone()),
            }
        }
    }
    // The safety check: cards that fail stay out of the library (kept in quarantine/).
    let held = if copied.is_ok() && missing.is_empty() {
        let n = check_library(&staging) + note_skipped(&staging);
        // The person is told which cards were kept aside (main.rs, after the copy).
        remember_to_tell(&staging, 0);
        let _ = fs::create_dir_all(quarantine_dir(&staging));
        let _ = fs::write(quarantine_dir(&staging).join("checked-v1"), crate::library::now_iso());
        n
    } else {
        0
    };
    if copied.is_ok() && missing.is_empty() {
        let moved = if new_dir.exists() { Err(()) } else { fs::rename(&staging, new_dir).map_err(|_| ()) };
        if moved.is_err() {
            // An empty folder we made earlier, or a rename across drives: copy instead.
            let mut n = 0;
            copied = copy_tree(&staging, new_dir, &mut n);
        }
    }
    let _ = fs::remove_dir_all(&staging);
    let ok = copied.is_ok() && missing.is_empty() && new_dir.join("library.json").exists() == old_dir.join("library.json").exists();
    let report = json!({
        "at": crate::library::now_iso(), "from": old_dir, "to": new_dir, "found": true, "ok": ok,
        "cards": cards, "files": files, "missing": missing, "held": held, "error": copied.err().map(|e| e.to_string()),
    });
    if ok {
        let _ = write_atomic(report_file, serde_json::to_string_pretty(&report).unwrap().as_bytes());
    }
    Some(report)
}

fn merge_missing(old_dir: &Path, new_dir: &Path, report_file: &Path) -> Value {
    COPY_TOTAL.store(read_index(old_dir)["cards"].as_object().map(|m| m.len() as u64).unwrap_or(0).max(1), Ordering::Relaxed);
    let before = held_lines(new_dir).len();
    let mut error = None;
    let mut added = 0;
    match Library::open(new_dir) {
        Ok(mut lib) => {
            match import_new_cards(old_dir, &mut lib) {
                Ok(n) => added = n,
                Err(e) => error = Some(e.to_string()),
            }
            let mut n = 0;
            if old_dir.join("trash").exists() {
                if let Err(e) = copy_missing(&old_dir.join("trash"), &new_dir.join("trash"), &mut n) {
                    error.get_or_insert(e.to_string());
                }
            }
        }
        Err(e) => error = Some(e.to_string()),
    }
    note_skipped(new_dir);
    remember_to_tell(new_dir, before);
    // Check every card of the old library is here now (by name; cards here are never replaced).
    let have = read_index(new_dir);
    let held = held_keys(new_dir);
    let old_index = read_index(old_dir);
    let mut missing = Vec::new();
    // Same name in both apps with different contents: this app's card is kept, and the old
    // app's version stays (unchanged) in the old app.
    let mut kept_here = Vec::new();
    let mut cards = 0;
    for (key, e) in old_index["cards"].as_object().cloned().unwrap_or_default() {
        cards += 1;
        let old_file = e["file"].as_str().filter(|f| crate::library::plain_file_name(f)).map(|f| old_dir.join("cards").join(f));
        let readable = old_file.as_ref().map(|f| f.is_file()).unwrap_or(false);
        match have["cards"].get(&key) {
            None if readable && !held.contains(&key) => missing.push(key),
            Some(here) if readable => {
                let here_file = here["file"].as_str().filter(|f| crate::library::plain_file_name(f)).map(|f| new_dir.join("cards").join(f));
                let same = match (old_file.as_ref().and_then(|f| fs::read(f).ok()), here_file.and_then(|f| fs::read(f).ok())) {
                    (Some(a), Some(b)) => a == b,
                    _ => true,
                };
                if !same {
                    kept_here.push(key);
                }
            }
            _ => {}
        }
    }
    let ok = error.is_none() && missing.is_empty();
    let report = json!({ "at": crate::library::now_iso(), "from": old_dir, "to": new_dir, "found": true, "ok": ok, "merged": true, "cards": cards, "added": added, "missing": missing, "keptHere": kept_here, "held": held.len(), "error": error });
    if ok {
        let _ = write_atomic(report_file, serde_json::to_string_pretty(&report).unwrap().as_bytes());
    }
    report
}

/// Copies the old library's earlier card versions (history/) in the background, adding only
/// files this library doesn't have yet.
pub fn copy_history_later(old_dir: PathBuf, new_dir: PathBuf, done: impl FnOnce(Result<u64, String>) + Send + 'static) {
    std::thread::spawn(move || {
        let from = old_dir.join("history");
        if !from.exists() {
            return done(Ok(0));
        }
        let before = held_lines(&new_dir).len();
        let mut n = 0;
        let r = copy_missing(&from, &new_dir.join("history"), &mut n).map(|_| n).map_err(|e| e.to_string());
        note_skipped(&new_dir);
        remember_to_tell(&new_dir, before);
        done(r)
    });
}

/// The library folder a history/ or trash/ folder belongs to (the one with library.json).
fn library_of(dir: &Path) -> Option<PathBuf> {
    dir.ancestors().find(|a| a.join("library.json").is_file() || a.join("history").is_dir() && a.join("cards").is_dir()).map(Path::to_path_buf)
}

fn copy_missing(from: &Path, to: &Path, count: &mut u64) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)? {
        let e = e?;
        let name = e.file_name();
        let n = name.to_string_lossy();
        if n.contains(".tmp-") || n.ends_with(".copying") {
            continue;
        }
        let dst = to.join(&name);
        // A copy that stopped part way on an earlier start left this temp file here (our folder only).
        let _ = fs::remove_file(to.join(format!(".{n}.copying")));
        match kind_of(&e)? {
            Kind::Dir => copy_missing(&e.path(), &dst, count)?,
            Kind::Skip(code) => SKIPPED.lock().unwrap_or_else(|e| e.into_inner()).push((e.path().display().to_string(), code)),
            Kind::File if dst.exists() => {}
            Kind::File => {
                // Card versions and deleted cards are checked before they land.
                if n.ends_with(".json") {
                    {
                        let lib = library_of(to).unwrap_or_else(|| to.to_path_buf());
                        let bytes = fs::read(e.path())?;
                        let reasons = crate::guard::check_card_bytes(&bytes, "card");
                        if !reasons.is_empty() {
                            let kind = if to.starts_with(lib.join("trash")) { "deleted" } else { "version" };
                            let rel = dst.strip_prefix(&lib).map(|p| p.display().to_string()).unwrap_or_default();
                            if hold(&lib, kind, &rel, &n, &bytes, &reasons) {
                                *count += 1;
                                continue;
                            }
                        }
                    }
                }
                let tmp = to.join(format!(".{}.copying", name.to_string_lossy()));
                fs::copy(e.path(), &tmp)?;
                if let Err(err) = fs::rename(&tmp, &dst) {
                    let _ = fs::remove_file(&tmp);
                    return Err(err);
                }
                *count += 1;
            }
        }
    }
    Ok(())
}

/// The menu's "Copy New Cards": like import_new_cards, but each old card is read before the
/// library is locked, and the lock is held only while that one card is added, so the editor
/// is never kept waiting for the whole copy.
/// Returns (added, kept aside).
pub fn add_new_cards(old_dir: &Path, lib: &std::sync::Mutex<Library>) -> std::io::Result<(u64, u64)> {
    let old_index = read_index(old_dir);
    let lib_dir = lib.lock().unwrap_or_else(|e| e.into_inner()).dir.clone();
    let already_held = held_keys(&lib_dir);
    let mut added = 0;
    let mut held = 0;
    for (key, e) in old_index["cards"].as_object().cloned().unwrap_or_default() {
        if already_held.contains(&key) || lib.lock().unwrap_or_else(|e| e.into_inner()).has(&key) {
            continue;
        }
        let Some(file) = e["file"].as_str().filter(|f| crate::library::plain_file_name(f)) else { continue };
        let Some(bytes) = read_old_file(&old_dir.join("cards").join(file)) else { continue };
        let reasons = check_old_card(&key, &bytes);
        if !reasons.is_empty() {
            if hold(&lib_dir, "card", &key, file, &bytes, &reasons) {
                held += 1;
            }
            continue;
        }
        let Ok(text) = String::from_utf8(bytes) else { continue };
        let thumb = old_thumb(old_dir, &e);
        let mut l = lib.lock().unwrap_or_else(|e| e.into_inner());
        if l.has(&key) {
            continue; // saved in the editor meanwhile: never replaced
        }
        l.set(&key, &text)?;
        if let Some(bytes) = thumb {
            use base64::Engine;
            let _ = l.set_thumb(&key, &format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)));
        }
        added += 1;
    }
    Ok((added, held))
}

/// An old card's thumbnail, only if it is really a (non-SVG) picture of a sensible size.
fn old_thumb(old_dir: &Path, e: &Value) -> Option<Vec<u8>> {
    let t = e.get("thumb")?.as_str().filter(|t| crate::library::plain_file_name(t))?;
    let b = read_old_file(&old_dir.join("thumbs").join(t)).filter(|b| b.len() <= 16 * 1024 * 1024)?;
    crate::guard::picture_kind(&b).filter(|k| *k != "svg")?;
    Some(b)
}

/// Adds cards that are in the old library but not in this one (made in the old app later).
/// Cards already here are never overwritten. Returns how many were added.
pub fn import_new_cards(old_dir: &Path, lib: &mut Library) -> std::io::Result<u64> {
    let old_index = read_index(old_dir);
    let held = held_keys(&lib.dir);
    let mut added = 0;
    if let Some(map) = old_index["cards"].as_object() {
        for (key, e) in map {
            COPY_DONE.fetch_add(1, Ordering::Relaxed);
            if lib.has(key) {
                continue;
            }
            let Some(file) = e["file"].as_str().filter(|f| crate::library::plain_file_name(f)) else { continue };
            let Some(bytes) = read_old_file(&old_dir.join("cards").join(file)) else { continue };
            if held.contains(key) {
                continue;
            }
            let reasons = check_old_card(key, &bytes);
            if !reasons.is_empty() {
                let dir = lib.dir.clone();
                hold(&dir, "card", key, file, &bytes, &reasons);
                continue;
            }
            let Ok(text) = String::from_utf8(bytes) else { continue };
            lib.set(key, &text)?;
            if let Some(bytes) = old_thumb(old_dir, e) {
                use base64::Engine;
                let url = format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes));
                let _ = lib.set_thumb(key, &url);
            }
            added += 1;
        }
    }
    Ok(added)
}

/// The name a card from the test version gets when this library already has a different card
/// of that name: "Name (Spellforge Test)", then "Name (Spellforge Test 2)" and so on.
fn test_copy_name(key: &str, n: u32) -> String {
    if n == 1 { format!("{key} (Spellforge Test)") } else { format!("{key} (Spellforge Test {n})") }
}

/// The card text with its own name (sfKey) set to `name`; the text as it is when it isn't an
/// object or has no sfKey.
fn with_key(text: &str, name: &str) -> String {
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Object(mut o)) if o.contains_key("sfKey") => {
            o.insert("sfKey".into(), Value::String(name.into()));
            serde_json::to_string(&Value::Object(o)).unwrap_or_else(|_| text.to_string())
        }
        _ => text.to_string(),
    }
}

/// Once, after the copy from the old app: adds the cards that were made or changed only in the
/// separate test version (Spellforge Test), so nothing made there is left behind. Add-only and
/// through the same safety check: a card this library already has with the same text is skipped;
/// one whose name is taken by a different card comes in as "Name (Spellforge Test)". Its deleted
/// cards and earlier versions are added where missing. The test version's folder is only read.
/// Done once it has fully worked (the report is saved then). Returns the report.
pub fn copy_test_library_once(test_dir: &Path, new_dir: &Path, report_file: &Path) -> Option<Value> {
    if report_file.exists() || test_dir == new_dir {
        return None;
    }
    if !test_dir.join("library.json").exists() {
        let report = json!({ "at": crate::library::now_iso(), "from": test_dir, "to": new_dir, "found": false });
        let _ = write_atomic(report_file, serde_json::to_string_pretty(&report).unwrap().as_bytes());
        return Some(report);
    }
    let before = held_lines(new_dir).len();
    let mut error = None;
    let (mut added, mut renamed, mut same, mut kept) = (0u64, 0u64, 0u64, 0u64);
    match Library::open(new_dir) {
        Ok(mut lib) => {
            let index = read_index(test_dir);
            let held = held_keys(new_dir);
            for (key, e) in index["cards"].as_object().cloned().unwrap_or_default() {
                let Some(file) = e["file"].as_str().filter(|f| crate::library::plain_file_name(f)).map(String::from) else { continue };
                let Some(bytes) = read_old_file(&test_dir.join("cards").join(&file)) else { continue };
                if held.contains(&key) {
                    continue;
                }
                let reasons = check_old_card(&key, &bytes);
                if !reasons.is_empty() {
                    hold(new_dir, "card", &key, &file, &bytes, &reasons);
                    kept += 1;
                    continue;
                }
                let Ok(text) = String::from_utf8(bytes) else { continue };
                let name = if !lib.has(&key) {
                    key.clone()
                } else if lib.get(&key).as_deref() == Some(text.as_str()) {
                    same += 1;
                    continue;
                } else {
                    // A different card of that name is here: keep both.
                    let mut n = 1;
                    let mut dup = false;
                    loop {
                        let c = test_copy_name(&key, n);
                        if !lib.has(&c) {
                            break;
                        }
                        if lib.get(&c).as_deref() == Some(with_key(&text, &c).as_str()) {
                            dup = true;
                            break;
                        }
                        n += 1;
                    }
                    if dup {
                        same += 1;
                        continue;
                    }
                    renamed += 1;
                    test_copy_name(&key, n)
                };
                let body = if name == key { text } else { with_key(&text, &name) };
                if let Err(err) = lib.set(&name, &body) {
                    error.get_or_insert(err.to_string());
                    continue;
                }
                if let Some(b) = old_thumb(test_dir, &e) {
                    use base64::Engine;
                    let url = format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(b));
                    let _ = lib.set_thumb(&name, &url);
                }
                added += 1;
            }
            for sub in ["trash", "history"] {
                if test_dir.join(sub).exists() {
                    let mut n = 0;
                    if let Err(err) = copy_missing(&test_dir.join(sub), &new_dir.join(sub), &mut n) {
                        error.get_or_insert(err.to_string());
                    }
                }
            }
        }
        Err(err) => error = Some(err.to_string()),
    }
    note_skipped(new_dir);
    remember_to_tell(new_dir, before);
    let ok = error.is_none();
    let report = json!({ "at": crate::library::now_iso(), "from": test_dir, "to": new_dir, "found": true, "ok": ok, "added": added, "renamed": renamed, "same": same, "held": kept, "error": error });
    if ok {
        let _ = write_atomic(report_file, serde_json::to_string_pretty(&report).unwrap().as_bytes());
    }
    Some(report)
}

/// Settings keys never brought over: Sync's record of what both sides last agreed on. Without
/// the matching databases it could read missing items as deletions, so Sync starts fresh here.
const SKIP_KEYS: &[&str] = &["sf-sync-state"];

/// Reads the old app's localStorage for its cc://app page. The files are only read, never
/// opened as a database, so this works while the old app is running and changes nothing.
pub fn read_old_local_storage(old_user_data: &Path) -> Result<Map<String, Value>, String> {
    let src = old_user_data.join("Local Storage").join("leveldb");
    if !src.exists() {
        return Ok(Map::new());
    }
    let mut out = Map::new();
    for (k, v) in crate::ldb::read_all(&src)? {
        if let Some((key, value)) = decode_entry(&k, &v) {
            if !SKIP_KEYS.contains(&key.as_str()) {
                out.insert(key, Value::String(value));
            }
        }
    }
    Ok(out)
}

/// Chromium keeps localStorage as "_" + origin + "\0" + key -> value, where key and value
/// start with a format byte: 0 = UTF-16LE, 1 = Latin-1.
pub fn decode_entry(k: &[u8], v: &[u8]) -> Option<(String, String)> {
    let rest = k.strip_prefix(b"_")?;
    let nul = rest.iter().position(|b| *b == 0)?;
    let origin = String::from_utf8_lossy(&rest[..nul]);
    if origin.trim_end_matches('/') != "cc://app" {
        return None;
    }
    Some((decode_str(&rest[nul + 1..])?, decode_str(v)?))
}

fn decode_str(b: &[u8]) -> Option<String> {
    let (fmt, body) = b.split_first()?;
    match fmt {
        0 => {
            let units: Vec<u16> = body.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            Some(String::from_utf16_lossy(&units))
        }
        1 => Some(body.iter().map(|&c| c as char).collect()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_chromium_local_storage_rows() {
        let mut k = b"_cc://app/\x00\x01sf-decks".to_vec();
        let v = b"\x01[]".to_vec();
        assert_eq!(decode_entry(&k, &v), Some(("sf-decks".into(), "[]".into())));
        k = b"_https://other/\x00\x01sf-decks".to_vec();
        assert_eq!(decode_entry(&k, &v), None);
        let mut k16 = b"_cc://app\x00\x00".to_vec();
        for u in "Ж".encode_utf16() {
            k16.extend_from_slice(&u.to_le_bytes());
        }
        assert_eq!(decode_entry(&k16, &v).unwrap().0, "Ж");
    }

    #[test]
    fn copies_library_and_never_touches_the_original() {
        let base = std::env::temp_dir().join(format!("sf-mig-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let old = base.join("old");
        let mut lib = Library::open(&old).unwrap();
        lib.set("A", r#"{"frames":[],"text":{}}"#).unwrap();
        lib.set("A", r#"{"frames":[{"src":"x.png"}],"text":{}}"#).unwrap();
        lib.set("B", r#"{"frames":[],"text":{}}"#).unwrap();
        lib.remove("B").unwrap();
        let before: Vec<_> = walk(&old);
        let report = copy_library_once(&old, &base.join("new"), &base.join("report.json")).unwrap();
        assert_eq!(report["ok"], true);
        assert_eq!(walk(&old), before);
        let new = Library::open(&base.join("new")).unwrap();
        assert_eq!(new.keys(), vec!["A"]);
        assert!(base.join("new/trash").exists() && !base.join("new/history/A").exists());
        let (tx, rx) = std::sync::mpsc::channel();
        copy_history_later(old.clone(), base.join("new"), move |r| tx.send(r).unwrap());
        assert_eq!(rx.recv().unwrap().unwrap(), walk(&old.join("history")).len() as u64);
        let rel = |d: &Path| walk(d).into_iter().map(|(p, b)| (p.replace(&d.display().to_string(), ""), b)).collect::<Vec<_>>();
        assert_eq!(rel(&old.join("history")), rel(&base.join("new/history")));
        assert_eq!(walk(&old), before);
        // second run does nothing
        assert!(copy_library_once(&old, &base.join("new"), &base.join("report.json")).is_none());
        // cards made later in the old app come over on request, existing ones stay
        let mut old_lib = Library::open(&old).unwrap();
        old_lib.set("C", r#"{"frames":[],"text":{}}"#).unwrap();
        let mut new = Library::open(&base.join("new")).unwrap();
        assert_eq!(import_new_cards(&old, &mut new).unwrap(), 1);
        assert_eq!(import_new_cards(&old, &mut new).unwrap(), 0);
    }

    #[test]
    fn a_failed_first_copy_is_finished_later_without_overwriting() {
        let base = std::env::temp_dir().join(format!("sf-mig-retry-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let old = base.join("old");
        let mut lib = Library::open(&old).unwrap();
        lib.set("A", r#"{"frames":[],"text":{"v":"old"}}"#).unwrap();
        lib.set("B", r#"{"frames":[],"text":{}}"#).unwrap();
        // The first try stopped part way: no report, and a card was saved here since.
        let mut new = Library::open(&base.join("new")).unwrap();
        new.set("A", r#"{"frames":[],"text":{"v":"new"}}"#).unwrap();
        let report = copy_library_once(&old, &base.join("new"), &base.join("report.json")).unwrap();
        assert_eq!(report["ok"], true, "{report}");
        let new = Library::open(&base.join("new")).unwrap();
        assert_eq!(new.keys(), vec!["A", "B"]);
        assert!(new.get("A").unwrap().contains("new"));
        assert!(copy_library_once(&old, &base.join("new"), &base.join("report.json")).is_none());
        assert_eq!(report["keptHere"], json!(["A"]), "same-name card kept here is listed");
    }

    #[test]
    fn copy_new_cards_adds_only_missing_and_keeps_edits() {
        let base = std::env::temp_dir().join(format!("sf-mig-add-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let old = base.join("old");
        let mut o = Library::open(&old).unwrap();
        o.set("A", r#"{"frames":[],"text":{},"v":"old"}"#).unwrap();
        o.set("C", r#"{"frames":[],"text":{},"v":"c"}"#).unwrap();
        let before = walk(&old);
        let mut n = Library::open(&base.join("new")).unwrap();
        n.set("A", r#"{"frames":[],"text":{},"v":"mine"}"#).unwrap();
        let lib = std::sync::Mutex::new(n);
        assert_eq!(add_new_cards(&old, &lib).unwrap(), (1, 0));
        let l = lib.lock().unwrap();
        assert_eq!(l.keys(), vec!["A", "C"]);
        assert!(l.get("A").unwrap().contains("mine"));
        assert_eq!(walk(&old), before, "old library only read");
    }

    #[test]
    fn copying_files_are_skipped_and_never_pruned() {
        let base = std::env::temp_dir().join(format!("sf-mig-dot-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("from")).unwrap();
        fs::write(base.join("from").join("x.json"), r#"{"frames":[],"text":{}}"#).unwrap();
        fs::write(base.join("from").join(".y.json.copying"), "half").unwrap();
        let mut c = 0;
        copy_missing(&base.join("from"), &base.join("to"), &mut c).unwrap();
        assert_eq!(c, 1);
        assert!(!base.join("to").join(".y.json.copying").exists());
    }

    const BAD: &str = r#"{"frames":[],"text":{"title":{"name":"Title","text":"<img src=x onerror=alert(1)>"}}}"#;
    const GOOD: &str = r#"{"frames":[],"text":{"title":{"name":"Title","text":"Llanowar <i>Elves</i> {g}"}}}"#;

    fn held_lines(lib: &Path) -> Vec<Value> {
        fs::read_to_string(quarantine_dir(lib).join("held.jsonl")).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    #[test]
    fn test_version_cards_are_added_once_without_replacing_any() {
        let base = std::env::temp_dir().join(format!("sf-mig-testver-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let old = base.join("old");
        let test = base.join("test");
        let new = base.join("new");
        let mut o = Library::open(&old).unwrap();
        o.set("Shared", GOOD).unwrap();
        o.set("Edited", r#"{"sfKey":"Edited","frames":[],"text":{}}"#).unwrap();
        // The test version copied the old library, then cards were made and changed there.
        let mut t = Library::open(&test).unwrap();
        t.set("Shared", GOOD).unwrap();
        t.set("Edited", r#"{"sfKey":"Edited","frames":[{"src":"x.png"}],"text":{}}"#).unwrap();
        t.set("Only in test", GOOD).unwrap();
        t.set("Harmful", BAD).unwrap();
        t.set("Deleted in test", GOOD).unwrap();
        t.remove("Deleted in test").unwrap();
        let before = walk(&test);
        assert_eq!(copy_library_once(&old, &new, &base.join("r1.json")).unwrap()["ok"], true);
        let r = copy_test_library_once(&test, &new, &base.join("r2.json")).unwrap();
        assert_eq!(r["ok"], true, "{r}");
        assert_eq!((r["added"].as_u64(), r["renamed"].as_u64(), r["same"].as_u64(), r["held"].as_u64()), (Some(2), Some(1), Some(1), Some(1)));
        let lib = Library::open(&new).unwrap();
        assert_eq!(lib.keys(), vec!["Edited", "Edited (Spellforge Test)", "Only in test", "Shared"]);
        // The old app's card stays as it was; the test version's copy is beside it, named for it.
        assert_eq!(lib.get("Edited").unwrap(), r#"{"sfKey":"Edited","frames":[],"text":{}}"#);
        let copy: Value = serde_json::from_str(&lib.get("Edited (Spellforge Test)").unwrap()).unwrap();
        assert_eq!(copy["sfKey"], "Edited (Spellforge Test)");
        assert_eq!(copy["frames"][0]["src"], "x.png");
        assert_eq!(lib.get("Only in test").unwrap(), GOOD);
        assert!(held_lines(&new).iter().any(|v| v["key"] == "Harmful"));
        // The deleted card came over to trash.
        assert_eq!(walk(&new.join("trash")).len(), walk(&test.join("trash")).len());
        // The test version's folder is unchanged, and a second start does nothing.
        assert_eq!(walk(&test), before);
        assert!(copy_test_library_once(&test, &new, &base.join("r2.json")).is_none());
        // No test version: noted once, nothing else.
        let none = copy_test_library_once(&base.join("missing"), &new, &base.join("r3.json")).unwrap();
        assert_eq!(none["found"], false);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn the_test_cards_are_what_the_tests_say() {
        assert!(!crate::guard::check_card_bytes(BAD.as_bytes(), "card").is_empty());
        assert!(crate::guard::check_card_bytes(GOOD.as_bytes(), "card").is_empty());
    }

    #[test]
    fn first_copy_keeps_a_harmful_card_aside_and_copies_the_rest() {
        let base = std::env::temp_dir().join(format!("sf-mig-guard-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let old = base.join("old");
        let mut o = Library::open(&old).unwrap();
        o.set("Good", GOOD).unwrap();
        o.set("Bad", BAD).unwrap();
        o.set("<script>alert(1)</script>", GOOD).unwrap();
        fs::create_dir_all(old.join("trash")).unwrap();
        fs::write(old.join("trash").join("gone.json"), BAD).unwrap();
        fs::write(old.join("trash").join("kept.json"), GOOD).unwrap();
        // an index field this app never writes, and a set name with a script in it
        let mut idx = read_index(&old);
        idx["cards"]["Good"]["onload"] = json!("alert(1)");
        idx["cards"]["Good"]["set"] = json!("<svg onload=alert(1)>");
        write_atomic(&old.join("library.json"), idx.to_string().as_bytes()).unwrap();
        let before = walk(&old);
        let new = base.join("new");
        let report = copy_library_once(&old, &new, &base.join("report.json")).unwrap();
        assert_eq!(report["ok"], true, "{report}");
        assert_eq!(report["held"], 3, "{report}");
        let lib = Library::open(&new).unwrap();
        assert_eq!(lib.keys(), vec!["Good"]);
        assert!(lib.get("Good").unwrap().contains("Llanowar"), "good card copied byte for byte");
        let entry = &read_index(&new)["cards"]["Good"];
        assert!(entry.get("onload").is_none() && entry.get("set").is_none(), "{entry}");
        assert!(new.join("trash/kept.json").exists() && !new.join("trash/gone.json").exists());
        let held = held_lines(&new);
        assert_eq!(held.len(), 3);
        for h in &held {
            let f = quarantine_dir(&new).join(h["file"].as_str().unwrap());
            assert!(f.is_file(), "kept whole: {h}");
            assert!(!h["why"].as_str().unwrap().is_empty());
        }
        let bad_file = held.iter().find(|h| h["key"] == "Bad").unwrap();
        assert_eq!(fs::read_to_string(quarantine_dir(&new).join(bad_file["file"].as_str().unwrap())).unwrap(), BAD, "kept unchanged");
        assert_eq!(walk(&old), before, "old library only read");
        // The person is told once which items were kept aside (shown after the copy).
        let told = take_to_tell(&new);
        assert_eq!(told.len(), 3, "{told:?}");
        assert!(told.iter().any(|t| t["key"] == "Bad" && t["kind"] == "card"));
        assert!(told.iter().any(|t| t["kind"] == "deleted"));
        assert!(take_to_tell(&new).is_empty(), "told once");
        // A held card isn't reported missing, the check isn't run twice, and nothing is copied again.
        assert!(copy_library_once(&old, &new, &base.join("report.json")).is_none());
        assert!(check_existing_library_once(&new).is_none(), "fresh copy is already marked checked");
        assert_eq!(import_new_cards(&old, &mut Library::open(&new).unwrap()).unwrap(), 0);
        assert_eq!(held_lines(&new).len(), 3, "a rerun keeps nothing aside twice");
        // the index is rebuilt from cards/ only, so a held card never comes back that way
        assert!(Library::open(&new).unwrap().get("Bad").is_none());
    }

    #[test]
    fn copy_new_cards_keeps_a_harmful_card_aside_once() {
        let base = std::env::temp_dir().join(format!("sf-mig-guard-add-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let old = base.join("old");
        let mut o = Library::open(&old).unwrap();
        o.set("Good", GOOD).unwrap();
        o.set("Bad", BAD).unwrap();
        let lib = std::sync::Mutex::new(Library::open(&base.join("new")).unwrap());
        assert_eq!(add_new_cards(&old, &lib).unwrap(), (1, 1));
        assert_eq!(add_new_cards(&old, &lib).unwrap(), (0, 0), "not kept aside a second time");
        assert_eq!(lib.lock().unwrap().keys(), vec!["Good"]);
        assert_eq!(held_count(&base.join("new")), 1);
    }

    #[test]
    fn earlier_versions_and_deleted_cards_are_checked_as_they_come_over() {
        let base = std::env::temp_dir().join(format!("sf-mig-guard-hist-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let mut new = Library::open(&base.join("new")).unwrap();
        new.set("Good", GOOD).unwrap();
        let from = base.join("oldhist");
        fs::create_dir_all(from.join("Good")).unwrap();
        fs::write(from.join("Good").join("1.json"), GOOD).unwrap();
        fs::write(from.join("Good").join("2.json"), BAD).unwrap();
        let mut n = 0;
        copy_missing(&from, &base.join("new/history"), &mut n).unwrap();
        assert!(base.join("new/history/Good/1.json").exists());
        assert!(!base.join("new/history/Good/2.json").exists());
        let held = held_lines(&base.join("new"));
        assert_eq!(held.len(), 1);
        assert_eq!(held[0]["kind"], "version");
        assert!(fs::read_dir(base.join("new/history/Good")).unwrap().count() == 1, "no quarantine folder inside history");
    }

    #[test]
    fn a_library_copied_before_the_check_is_checked_once() {
        let base = std::env::temp_dir().join(format!("sf-mig-guard-sweep-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let dir = base.join("lib");
        let mut lib = Library::open(&dir).unwrap();
        lib.set("Good", GOOD).unwrap();
        lib.set("Bad", BAD).unwrap();
        fs::create_dir_all(dir.join("history/Good")).unwrap();
        fs::write(dir.join("history/Good/1.json"), BAD).unwrap();
        fs::write(dir.join("history/Good/2.json"), GOOD).unwrap();
        // a thumbnail that is really a web page
        let mut idx = read_index(&dir);
        fs::create_dir_all(dir.join("thumbs")).unwrap();
        fs::write(dir.join("thumbs/good.jpg"), "<html><script>alert(1)</script></html>").unwrap();
        idx["cards"]["Good"]["thumb"] = json!("good.jpg");
        write_atomic(&dir.join("library.json"), idx.to_string().as_bytes()).unwrap();
        assert_eq!(check_existing_library_once(&dir), Some(2));
        assert!(check_existing_library_once(&dir).is_none());
        let told = take_to_tell(&dir);
        assert_eq!(told.len(), 2, "{told:?}");
        assert!(told.iter().any(|t| t["key"] == "Bad" && t["kind"] == "card"));
        assert!(take_to_tell(&dir).is_empty(), "told once");
        let lib = Library::open(&dir).unwrap();
        assert_eq!(lib.keys(), vec!["Good"]);
        assert!(read_index(&dir)["cards"]["Good"].get("thumb").is_none() && !dir.join("thumbs/good.jpg").exists());
        assert!(dir.join("history/Good/2.json").exists() && !dir.join("history/Good/1.json").exists());
    }

    #[cfg(unix)]
    #[test]
    fn links_in_the_old_library_are_never_followed() {
        let base = std::env::temp_dir().join(format!("sf-mig-guard-link-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let old = base.join("old");
        let mut o = Library::open(&old).unwrap();
        o.set("Good", GOOD).unwrap();
        fs::create_dir_all(base.join("secret")).unwrap();
        fs::write(base.join("secret/passwords.txt"), "hunter2").unwrap();
        std::os::unix::fs::symlink(base.join("secret"), old.join("cards/outside")).unwrap();
        std::os::unix::fs::symlink(base.join("secret/passwords.txt"), old.join("notes.txt")).unwrap();
        let new = base.join("new");
        let report = copy_library_once(&old, &new, &base.join("report.json")).unwrap();
        assert_eq!(report["ok"], true, "{report}");
        assert!(!new.join("cards/outside").exists() && !new.join("notes.txt").exists());
        assert_eq!(Library::open(&new).unwrap().keys(), vec!["Good"]);
        let held = held_lines(&new);
        assert_eq!(held.len(), 2, "{held:?}");
        assert!(held.iter().all(|h| h["reasons"][0]["code"] == "link"));
    }

    #[test]
    fn old_browser_settings_and_records_are_checked_before_the_import_page_writes_them() {
        let base = std::env::temp_dir().join(format!("sf-mig-guard-browser-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let lib = base.join("lib");
        Library::open(&lib).unwrap();
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8Dwn4GBgYGJAQoAACMDAf+3cMQAAAAASUVORK5CYII=";
        let mut ls: Map<String, Value> = serde_json::from_value(json!({
            "sf-decks": "[{\"name\":\"Elves\",\"cards\":[\"Llanowar Elves\"]}]",
            "autoFrame": "true",
            "sf-section": "<img src=x onerror=alert(1)>",
            "lockSetSymbolURL": "javascript:alert(1)",
            "cardKeys": "[\"Llanowar Elves\"]",
            "__proto__": "{}",
        })).unwrap();
        let store = |name: &str, recs: Vec<Value>| crate::idb::Store { name: name.into(), key_path: json!("id"), auto_increment: false, records: recs, failed: vec![] };
        let mut dbs = vec![
            crate::idb::Database { name: "spellforge-frames".into(), version: 1, stores: vec![store("styles", vec![json!({ "id": "ok", "name": "Showcase", "frame": png }), json!({ "id": "fake", "name": "x", "frame": "data:image/png;base64,PHNjcmlwdD4=" })])] },
            crate::idb::Database { name: "spellforge-fonts".into(), version: 1, stores: vec![store("fonts", vec![json!({ "id": "f", "faces": [{ "data": "data:font/ttf;base64,PHN2Zz4=" }] })])] },
            crate::idb::Database { name: "spellforge-studio".into(), version: 1, stores: vec![store("templates", vec![json!({ "id": "t", "name": "Token", "card": { "frames": [], "text": {} } })])] },
        ];
        assert_eq!(filter_browser_data(&lib, &mut ls, &mut dbs), 5);
        let mut kept: Vec<_> = ls.keys().cloned().collect();
        kept.sort();
        assert_eq!(kept, vec!["autoFrame", "cardKeys", "sf-decks"]);
        assert_eq!(dbs[0].stores[0].records.len(), 1);
        assert_eq!(dbs[0].stores[0].records[0]["id"], "ok");
        assert!(dbs[1].stores[0].records.is_empty());
        assert_eq!(dbs[2].stores[0].records.len(), 1);
        assert_eq!(held_count(&lib), 5);
        // the same data again (the import page runs again): nothing kept aside twice
        let mut ls2: Map<String, Value> = serde_json::from_value(json!({ "sf-section": "<img src=x onerror=alert(1)>" })).unwrap();
        filter_browser_data(&lib, &mut ls2, &mut vec![]);
        assert_eq!(held_count(&lib), 5);
        // a database or store named like a hidden field is never written
        let mut odd = vec![crate::idb::Database { name: "__proto__".into(), version: 1, stores: vec![store("x", vec![json!({ "id": "a" })])] }, crate::idb::Database { name: "ok".into(), version: 1, stores: vec![store("constructor", vec![])] }];
        filter_browser_data(&lib, &mut serde_json::Map::new(), &mut odd);
        assert!(odd.is_empty());
        assert_eq!(held_count(&lib), 7);
        assert!(held_keys(&lib).is_empty(), "settings and records never read as held cards");
    }

    fn walk(d: &Path) -> Vec<(String, Vec<u8>)> {
        let mut out = Vec::new();
        fn go(d: &Path, out: &mut Vec<(String, Vec<u8>)>) {
            let mut es: Vec<_> = fs::read_dir(d).unwrap().filter_map(|e| e.ok()).collect();
            es.sort_by_key(|e| e.path());
            for e in es {
                if e.path().is_dir() {
                    go(&e.path(), out)
                } else {
                    out.push((e.path().display().to_string(), fs::read(e.path()).unwrap()))
                }
            }
        }
        go(d, &mut out);
        out
    }
}

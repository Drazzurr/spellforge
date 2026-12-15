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

use crate::library::{read_index, write_atomic, Library};
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Progress of the first-run card copy, for the "Bringing over your cards" page.
pub static COPY_DONE: AtomicU64 = AtomicU64::new(0);
pub static COPY_TOTAL: AtomicU64 = AtomicU64::new(0);

/// Copies a folder tree. Leftover temp files from interrupted writes are skipped, and so are
/// top-level folders named in `skip`.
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
        if e.file_type()?.is_dir() {
            copy_tree(&src, &dst, count)?;
        } else {
            fs::copy(&src, &dst)?;
            *count += 1;
            COPY_DONE.fetch_add(1, Ordering::Relaxed);
        }
    }
    Ok(())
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
        "cards": cards, "files": files, "missing": missing, "error": copied.err().map(|e| e.to_string()),
    });
    if ok {
        let _ = write_atomic(report_file, serde_json::to_string_pretty(&report).unwrap().as_bytes());
    }
    Some(report)
}

fn merge_missing(old_dir: &Path, new_dir: &Path, report_file: &Path) -> Value {
    COPY_TOTAL.store(read_index(old_dir)["cards"].as_object().map(|m| m.len() as u64).unwrap_or(0).max(1), Ordering::Relaxed);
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
    // Check every card of the old library is here now (by name; cards here are never replaced).
    let have = read_index(new_dir);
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
            None if readable => missing.push(key),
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
    let report = json!({ "at": crate::library::now_iso(), "from": old_dir, "to": new_dir, "found": true, "ok": ok, "merged": true, "cards": cards, "added": added, "missing": missing, "keptHere": kept_here, "error": error });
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
        let mut n = 0;
        let r = copy_missing(&from, &new_dir.join("history"), &mut n).map(|_| n).map_err(|e| e.to_string());
        done(r)
    });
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
        if e.file_type()?.is_dir() {
            copy_missing(&e.path(), &dst, count)?;
        } else if !dst.exists() {
            let tmp = to.join(format!(".{}.copying", name.to_string_lossy()));
            fs::copy(e.path(), &tmp)?;
            if let Err(err) = fs::rename(&tmp, &dst) {
                let _ = fs::remove_file(&tmp);
                return Err(err);
            }
            *count += 1;
        }
    }
    Ok(())
}

/// The menu's "Copy New Cards": like import_new_cards, but each old card is read before the
/// library is locked, and the lock is held only while that one card is added, so the editor
/// is never kept waiting for the whole copy.
pub fn add_new_cards(old_dir: &Path, lib: &std::sync::Mutex<Library>) -> std::io::Result<u64> {
    let old_index = read_index(old_dir);
    let mut added = 0;
    for (key, e) in old_index["cards"].as_object().cloned().unwrap_or_default() {
        if lib.lock().unwrap_or_else(|e| e.into_inner()).has(&key) {
            continue;
        }
        let Some(file) = e["file"].as_str().filter(|f| crate::library::plain_file_name(f)) else { continue };
        let Ok(text) = fs::read_to_string(old_dir.join("cards").join(file)) else { continue };
        let thumb = e.get("thumb").and_then(|t| t.as_str()).filter(|t| crate::library::plain_file_name(t)).and_then(|t| fs::read(old_dir.join("thumbs").join(t)).ok());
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
    Ok(added)
}

/// Adds cards that are in the old library but not in this one (made in the old app later).
/// Cards already here are never overwritten. Returns how many were added.
pub fn import_new_cards(old_dir: &Path, lib: &mut Library) -> std::io::Result<u64> {
    let old_index = read_index(old_dir);
    let mut added = 0;
    if let Some(map) = old_index["cards"].as_object() {
        for (key, e) in map {
            COPY_DONE.fetch_add(1, Ordering::Relaxed);
            if lib.has(key) {
                continue;
            }
            let Some(file) = e["file"].as_str().filter(|f| crate::library::plain_file_name(f)) else { continue };
            let Ok(text) = fs::read_to_string(old_dir.join("cards").join(file)) else { continue };
            lib.set(key, &text)?;
            if let Some(thumb) = e.get("thumb").and_then(|t| t.as_str()).filter(|t| crate::library::plain_file_name(t)) {
                if let Ok(bytes) = fs::read(old_dir.join("thumbs").join(thumb)) {
                    use base64::Engine;
                    let url = format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes));
                    let _ = lib.set_thumb(key, &url);
                }
            }
            added += 1;
        }
    }
    Ok(added)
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
        lib.set("A", r#"{"frames":[2],"text":{}}"#).unwrap();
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
        o.set("A", r#"{"v":"old"}"#).unwrap();
        o.set("C", r#"{"v":"c"}"#).unwrap();
        let before = walk(&old);
        let mut n = Library::open(&base.join("new")).unwrap();
        n.set("A", r#"{"v":"mine"}"#).unwrap();
        let lib = std::sync::Mutex::new(n);
        assert_eq!(add_new_cards(&old, &lib).unwrap(), 1);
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
        fs::write(base.join("from").join("x.json"), "1").unwrap();
        fs::write(base.join("from").join(".y.json.copying"), "half").unwrap();
        let mut c = 0;
        copy_missing(&base.join("from"), &base.join("to"), &mut c).unwrap();
        assert_eq!(c, 1);
        assert!(!base.join("to").join(".y.json.copying").exists());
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

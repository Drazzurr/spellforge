//! Reads the old app's IndexedDB databases (My frames, My fonts, templates) straight from
//! Chromium's files, read-only, so the test app can copy them into its own storage.
//!
//! Layout (Chromium's indexed_db_leveldb_coding): every LevelDB key starts with a prefix that
//! names (database id, object store id, index id). Database ids come from the global
//! "database name" rows, store names from the database's metadata rows, and records live
//! under index id 1 with the primary key after the prefix. A record's value is a version
//! number followed by Blink's serialized value, which may be snappy-compressed or moved into
//! a separate blob file when large. Inside is V8's serialization format.

use crate::ldb::varint;
use serde_json::{json, Map, Number, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, PartialEq, Eq, Hash, Clone, Copy)]
struct Prefix {
    db: u64,
    store: u64,
    index: u64,
}

fn le_int(b: &[u8]) -> u64 {
    b.iter().rev().fold(0u64, |acc, x| (acc << 8) | *x as u64)
}

fn prefix(key: &[u8]) -> Option<(Prefix, &[u8])> {
    let first = *key.first()?;
    let (dl, sl, il) = ((first >> 5) as usize + 1, ((first >> 2) & 7) as usize + 1, (first & 3) as usize + 1);
    let end = 1 + dl + sl + il;
    if key.len() < end {
        return None;
    }
    Some((Prefix { db: le_int(&key[1..1 + dl]), store: le_int(&key[1 + dl..1 + dl + sl]), index: le_int(&key[1 + dl + sl..end]) }, &key[end..]))
}

fn utf16be(b: &[u8]) -> String {
    let units: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
    String::from_utf16_lossy(&units)
}

/// Chromium's StringWithLength: varint length in UTF-16 units, then UTF-16BE.
fn string_with_length(b: &[u8], pos: &mut usize) -> Option<String> {
    let n = varint(b, pos)? as usize;
    let s = b.get(*pos..*pos + n * 2)?;
    *pos += n * 2;
    Some(utf16be(s))
}

pub struct Store {
    pub name: String,
    pub key_path: Value,
    pub auto_increment: bool,
    pub records: Vec<Value>,
    pub failed: Vec<String>,
}

pub struct Database {
    pub name: String,
    pub version: u64,
    pub stores: Vec<Store>,
}

/// Reads every database of the old app's cc://app page. Missing folder: no databases.
pub fn read_old_indexed_db(old_user_data: &Path) -> Result<Vec<Database>, String> {
    let base = old_user_data.join("IndexedDB");
    let dir = base.join("cc_app_0.indexeddb.leveldb");
    if !dir.exists() {
        return Ok(vec![]);
    }
    read_dir(&dir, &base.join("cc_app_0.indexeddb.blob"))
}

/// The databases taken from the separate test version (Spellforge Test): My frames, My fonts
/// and templates. Nothing else of its web storage is read.
pub const TEST_VERSION_DBS: &[&str] = &["spellforge-frames", "spellforge-fonts", "spellforge-studio"];

/// Reads the test version's My frames, My fonts and templates from its web storage profile
/// folder (WebView2's `EBWebView\Default`), read-only. Its pages are served from
/// http://cc.localhost, so its databases are in that origin's folder. Missing folder: none.
pub fn read_test_version_indexed_db(profile_dir: &Path) -> Result<Vec<Database>, String> {
    let mut dbs = read_cc_localhost(profile_dir)?;
    dbs.retain(|d| TEST_VERSION_DBS.contains(&d.name.as_str()));
    Ok(dbs)
}

/// Every database of the http://cc.localhost pages in a WebView2 profile folder.
fn read_cc_localhost(profile_dir: &Path) -> Result<Vec<Database>, String> {
    let base = profile_dir.join("IndexedDB");
    let Ok(entries) = fs::read_dir(&base) else { return Ok(vec![]) };
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.contains("cc.localhost") && n.ends_with(".indexeddb.leveldb")))
        .collect();
    dirs.sort();
    let mut out = Vec::new();
    for dir in dirs {
        let name = dir.file_name().map(|n| n.to_string_lossy().replace(".indexeddb.leveldb", ".indexeddb.blob")).unwrap_or_default();
        out.extend(read_dir(&dir, &base.join(name))?);
    }
    Ok(out)
}

pub fn read_dir(dir: &Path, blob_dir: &Path) -> Result<Vec<Database>, String> {
    let entries = crate::ldb::read_all(dir)?;
    let mut db_names: HashMap<u64, String> = HashMap::new();
    let mut versions: HashMap<u64, u64> = HashMap::new();
    let mut store_meta: HashMap<(u64, u64), (Option<String>, Value, bool)> = HashMap::new();
    let mut blob_numbers: HashMap<(u64, u64, Vec<u8>), Vec<u64>> = HashMap::new();
    let mut raw_records: Vec<(Prefix, Vec<u8>, Vec<u8>)> = Vec::new();

    for (k, v) in &entries {
        let Some((p, rest)) = prefix(k) else { continue };
        if p.db == 0 && p.store == 0 && p.index == 0 {
            // global metadata: database name rows
            if rest.first() == Some(&201) {
                let mut pos = 1;
                let _origin = string_with_length(rest, &mut pos);
                if let Some(name) = string_with_length(rest, &mut pos) {
                    // The id is stored with Chromium's EncodeInt (little-endian, as few bytes as
                    // needed), not as a varint: they differ from 128 up.
                    if !v.is_empty() && v.len() <= 8 {
                        let id = v.iter().rev().fold(0u64, |a, b| (a << 8) | *b as u64);
                        db_names.insert(id, name);
                    }
                }
            }
        } else if p.store == 0 && p.index == 0 {
            // database metadata
            match rest.first() {
                Some(4) => {
                    let mut vp = 0;
                    if let Some(ver) = varint(v, &mut vp) {
                        versions.insert(p.db, ver);
                    }
                }
                Some(50) => {
                    let mut pos = 1;
                    let Some(store) = varint(rest, &mut pos) else { continue };
                    let entry = store_meta.entry((p.db, store)).or_insert((None, Value::Null, false));
                    match rest.get(pos) {
                        Some(0) => entry.0 = Some(utf16be(v)),
                        Some(1) => entry.1 = key_path(v),
                        Some(2) => entry.2 = v.first() == Some(&1),
                        _ => {}
                    }
                }
                _ => {}
            }
        } else if p.index == 1 {
            raw_records.push((p, rest.to_vec(), v.clone()));
        } else if p.index == 3 {
            blob_numbers.insert((p.db, p.store, rest.to_vec()), blob_infos(v));
        }
    }

    let mut dbs: Vec<Database> = Vec::new();
    let mut ids: Vec<_> = db_names.keys().copied().collect();
    ids.sort();
    for db in ids {
        let mut store_ids: Vec<u64> = store_meta.keys().filter(|(d, _)| *d == db).map(|(_, s)| *s).collect();
        store_ids.sort();
        let mut stores = Vec::new();
        for sid in store_ids {
            let (name, kp, ai) = store_meta[&(db, sid)].clone();
            let Some(name) = name else { continue };
            let mut records = Vec::new();
            let mut failed = Vec::new();
            for (p, key, val) in raw_records.iter().filter(|(p, _, _)| p.db == db && p.store == sid) {
                let blobs = blob_numbers.get(&(p.db, p.store, key.clone())).cloned().unwrap_or_default();
                match decode_record(val, &blobs, &blob_dir.join(format!("{:x}", p.db))) {
                    Ok(v) => records.push(v),
                    Err(e) => failed.push(format!("{}: {e}", describe_key(key))),
                }
            }
            stores.push(Store { name, key_path: kp, auto_increment: ai, records, failed });
        }
        dbs.push(Database { name: db_names[&db].clone(), version: versions.get(&db).copied().unwrap_or(1), stores });
    }
    Ok(dbs)
}

/// Encoded key path: 00 00 then type (0 null, 1 string, 2 array).
fn key_path(v: &[u8]) -> Value {
    if v.len() < 3 || v[0] != 0 || v[1] != 0 {
        // very old format: the whole value is the UTF-16BE string
        return Value::String(utf16be(v));
    }
    let mut pos = 3;
    match v[2] {
        1 => string_with_length(v, &mut pos).map(Value::String).unwrap_or(Value::Null),
        2 => {
            let n = varint(v, &mut pos).unwrap_or(0);
            Value::Array((0..n).filter_map(|_| string_with_length(v, &mut pos).map(Value::String)).collect())
        }
        _ => Value::Null,
    }
}

fn describe_key(k: &[u8]) -> String {
    if k.first() == Some(&1) {
        let mut pos = 1;
        if let Some(s) = string_with_length(k, &mut pos) {
            return s;
        }
    }
    format!("{k:02x?}")
}

/// Blob entry: for each blob, is_file (1 byte), blob number (varint), type, then file name or size.
fn blob_infos(v: &[u8]) -> Vec<u64> {
    let mut out = Vec::new();
    let mut pos = 0;
    while pos < v.len() {
        let Some(&is_file) = v.get(pos) else { break };
        pos += 1;
        let Some(num) = varint(v, &mut pos) else { break };
        out.push(num);
        if string_with_length(v, &mut pos).is_none() {
            break;
        }
        if is_file == 1 {
            if string_with_length(v, &mut pos).is_none() || varint(v, &mut pos).is_none() {
                break;
            }
        } else if varint(v, &mut pos).is_none() {
            break;
        }
    }
    out
}

fn blob_path(db_blob_dir: &Path, num: u64) -> PathBuf {
    db_blob_dir.join(format!("{:02x}", (num >> 8) & 0xff)).join(format!("{num:x}"))
}

fn decode_record(val: &[u8], blobs: &[u64], db_blob_dir: &Path) -> Result<Value, String> {
    let mut pos = 0;
    varint(val, &mut pos).ok_or("bad record")?; // record version
    decode_ssv(&val[pos..], blobs, db_blob_dir, 0)
}

fn decode_ssv(b: &[u8], blobs: &[u64], db_blob_dir: &Path, depth: u8) -> Result<Value, String> {
    if depth > 3 {
        return Err("value wrapped too deeply".into());
    }
    if b.len() >= 3 && b[0] == 0xff && b[1] == 0x11 {
        let mut pos = 3;
        return match b[2] {
            1 => {
                let _size = varint(b, &mut pos);
                let index = varint(b, &mut pos).ok_or("bad blob reference")? as usize;
                let num = *blobs.get(index).ok_or("missing blob entry")?;
                let file = blob_path(db_blob_dir, num);
                let data = fs::read(&file).map_err(|e| format!("{}: {e}", file.display()))?;
                decode_ssv(&data, blobs, db_blob_dir, depth + 1)
            }
            2 => {
                let data = snap::raw::Decoder::new().decompress_vec(&b[3..]).map_err(|e| e.to_string())?;
                decode_ssv(&data, blobs, db_blob_dir, depth + 1)
            }
            x => Err(format!("unknown value wrapping {x}")),
        };
    }
    let mut r = V8 { b, pos: 0, objects: Vec::new(), depth: 0 };
    // Blink header: FF <version>; from version 21 a trailer offset follows (FE + 8 + 4 bytes).
    if r.peek() == Some(0xff) {
        r.pos += 1;
        let ver = r.varint()?;
        if ver >= 21 && r.peek() == Some(0xfe) {
            r.pos += 13;
        }
    }
    // V8 header: FF <version>
    if r.peek() == Some(0xff) {
        r.pos += 1;
        r.varint()?;
    }
    Ok(r.value()?.unwrap_or(Value::Null))
}

/// The subset of V8's value serializer that plain data uses: objects, arrays, strings,
/// numbers, booleans, null, undefined and dates.
struct V8<'a> {
    b: &'a [u8],
    pos: usize,
    objects: Vec<Value>,
    depth: u32,
}

impl V8<'_> {
    fn peek(&self) -> Option<u8> {
        self.b.get(self.pos).copied()
    }
    fn byte(&mut self) -> Result<u8, String> {
        let x = self.peek().ok_or("value ends early")?;
        self.pos += 1;
        Ok(x)
    }
    fn varint(&mut self) -> Result<u64, String> {
        varint(self.b, &mut self.pos).ok_or_else(|| "bad number".to_string())
    }
    fn bytes(&mut self, n: usize) -> Result<&[u8], String> {
        let s = self.b.get(self.pos..self.pos.checked_add(n).ok_or("bad length")?).ok_or("value ends early")?;
        self.pos += n;
        Ok(s)
    }
    fn tag(&mut self) -> Result<u8, String> {
        loop {
            match self.byte()? {
                0 => continue, // padding
                b'?' => {
                    self.varint()?; // object count check
                }
                t => return Ok(t),
            }
        }
    }
    fn double(&mut self) -> Result<f64, String> {
        Ok(f64::from_le_bytes(self.bytes(8)?.try_into().unwrap()))
    }
    fn num(x: f64) -> Value {
        if x.is_finite() && x.fract() == 0.0 && x.abs() < 9.007_199_254_740_992e15 {
            json!(x as i64)
        } else {
            Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
        }
    }

    /// None stands for undefined.
    fn value(&mut self) -> Result<Option<Value>, String> {
        // Real card data nests a few levels; a damaged record could nest without end and
        // overflow the stack, which can't be caught. Such a record is reported as unreadable.
        if self.depth >= 200 {
            return Err("nested too deeply".into());
        }
        self.depth += 1;
        let t = self.tag()?;
        let r = self.value_of(t);
        self.depth -= 1;
        r
    }

    fn value_of(&mut self, t: u8) -> Result<Option<Value>, String> {
        Ok(Some(match t {
            b'_' => return Ok(None),
            b'0' => Value::Null,
            b'T' => Value::Bool(true),
            b'F' => Value::Bool(false),
            b'I' => {
                let z = self.varint()?;
                json!(((z >> 1) as i64) ^ -((z & 1) as i64))
            }
            b'U' => json!(self.varint()?),
            b'N' => {
                let x = self.double()?;
                Self::num(x)
            }
            b'"' => {
                let n = self.varint()? as usize;
                Value::String(self.bytes(n)?.iter().map(|&c| c as char).collect())
            }
            b'S' => {
                let n = self.varint()? as usize;
                Value::String(String::from_utf8_lossy(self.bytes(n)?).into_owned())
            }
            b'c' => {
                let n = self.varint()? as usize;
                let units: Vec<u16> = self.bytes(n)?.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                Value::String(String::from_utf16_lossy(&units))
            }
            b'D' => {
                let id = self.reserve();
                let v = Self::num(self.double()?);
                self.objects[id] = v.clone();
                v
            }
            b'^' => {
                let id = self.varint()? as usize;
                self.objects.get(id).cloned().ok_or("bad object reference")?
            }
            b'o' => {
                let id = self.reserve();
                let mut obj = Map::new();
                loop {
                    let t = self.tag()?;
                    if t == b'{' {
                        self.varint()?;
                        break;
                    }
                    let key = self.key_of(t)?;
                    if let Some(v) = self.value()? {
                        obj.insert(key, v);
                    }
                }
                let v = Value::Object(obj);
                self.objects[id] = v.clone();
                v
            }
            b'A' => {
                let id = self.reserve();
                let len = self.varint()? as usize;
                let mut arr = Vec::with_capacity(len.min(1 << 16));
                for _ in 0..len {
                    let t = self.tag()?;
                    arr.push(if t == b'-' { Value::Null } else { self.value_of(t)?.unwrap_or(Value::Null) });
                }
                self.array_props(&mut arr, b'$')?;
                let v = Value::Array(arr);
                self.objects[id] = v.clone();
                v
            }
            b'a' => {
                let id = self.reserve();
                let len = self.varint()? as usize;
                let mut arr = vec![Value::Null; len.min(1 << 20)];
                self.array_props(&mut arr, b'@')?;
                let v = Value::Array(arr);
                self.objects[id] = v.clone();
                v
            }
            t => return Err(format!("unsupported value type {:?}", t as char)),
        }))
    }

    /// Extra array properties (numeric ones set elements, others are dropped like JSON does).
    fn array_props(&mut self, arr: &mut Vec<Value>, end: u8) -> Result<(), String> {
        loop {
            let t = self.tag()?;
            if t == end {
                self.varint()?;
                self.varint()?;
                return Ok(());
            }
            let key = self.key_of(t)?;
            let v = self.value()?;
            if let (Ok(i), Some(v)) = (key.parse::<usize>(), v) {
                if i < arr.len() {
                    arr[i] = v;
                }
            }
        }
    }

    fn key_of(&mut self, t: u8) -> Result<String, String> {
        Ok(match self.value_of(t)? {
            Some(Value::String(s)) => s,
            Some(Value::Number(n)) => n.to_string(),
            other => return Err(format!("bad property name {other:?}")),
        })
    }

    fn reserve(&mut self) -> usize {
        self.objects.push(Value::Null);
        self.objects.len() - 1
    }
}

/// The databases as JSON for the import page.
pub fn to_json(dbs: &[Database]) -> Value {
    Value::Array(
        dbs.iter()
            .map(|d| {
                json!({
                    "name": d.name, "version": d.version,
                    "stores": d.stores.iter().map(|s| json!({ "name": s.name, "keyPath": s.key_path, "autoIncrement": s.auto_increment, "records": s.records, "failed": s.failed })).collect::<Vec<_>>(),
                })
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_v8_plain_data() {
        // {"a": -3, "s": "hé", "u": "Ω", "n": 1.5, "arr": [1, true, null], "x": undefined}
        let mut b = vec![0xff, 0x0f, b'o'];
        b.extend([b'"', 1, b'a', b'I', 5]);
        b.extend([b'"', 1, b's', b'"', 2, b'h', 0xe9]);
        b.extend([b'"', 1, b'u', 0, b'c', 2, 0xa9, 0x03]);
        b.extend([b'"', 1, b'n', b'N']);
        b.extend(1.5f64.to_le_bytes());
        b.extend([b'"', 3, b'a', b'r', b'r', b'A', 3, b'I', 2, b'T', b'0', b'$', 0, 3]);
        b.extend([b'"', 1, b'x', b'_']);
        b.extend([b'{', 6]);
        let v = decode_ssv(&b, &[], Path::new("."), 0).unwrap();
        assert_eq!(v, json!({ "a": -3, "s": "hé", "u": "Ω", "n": 1.5, "arr": [1, true, null] }));
    }

    #[test]
    fn prefixes() {
        let (p, rest) = prefix(&[0x00, 1, 2, 1, 9]).unwrap();
        assert_eq!((p.db, p.store, p.index, rest), (1, 2, 1, &[9u8][..]));
    }

    /// Run against a real WebView2 profile of this app (GitHub Actions, after the smoke test):
    /// WEBVIEW_PROFILE=<data>\EBWebView\Default cargo test webview_profile -- --ignored --nocapture
    /// The test version keeps its storage the same way, so this is how its frames, fonts and
    /// templates are found.
    #[test]
    #[ignore]
    fn webview_profile() {
        let dir = std::env::var("WEBVIEW_PROFILE").unwrap();
        let dbs = read_cc_localhost(Path::new(&dir)).unwrap();
        for d in &dbs {
            println!("{} v{}: {}", d.name, d.version, d.stores.iter().map(|s| format!("{} ({} records, {} unreadable)", s.name, s.records.len(), s.failed.len())).collect::<Vec<_>>().join(", "));
        }
        assert!(!dbs.is_empty(), "no databases of http://cc.localhost found in {dir}");
        assert!(dbs.iter().any(|d| TEST_VERSION_DBS.contains(&d.name.as_str())), "none of {TEST_VERSION_DBS:?} found");
    }

    /// Run against a real Electron profile: OLD_PROFILE=<userData> cargo test real_profile -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_profile() {
        let dir = std::env::var("OLD_PROFILE").unwrap();
        let dbs = read_old_indexed_db(Path::new(&dir)).unwrap();
        for d in &dbs {
            for s in &d.stores {
                println!("{} v{} / {} keyPath={} records={} failed={:?}", d.name, d.version, s.name, s.key_path, s.records.len(), s.failed);
                for r in &s.records {
                    let txt = serde_json::to_string(r).unwrap();
                    println!("   {} len={} {}", r["id"], txt.len(), &txt[..txt.len().min(120)]);
                }
            }
        }
    }
}

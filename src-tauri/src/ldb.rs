//! A small read-only LevelDB reader for Chromium's storage folders (Local Storage, IndexedDB).
//!
//! It reads the write-ahead logs and table files directly and keeps, for every key, the entry
//! with the highest sequence number. That needs no key comparator, so it works for IndexedDB's
//! custom "idb_cmp1" ordering too, and it never opens or changes the database it reads.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

pub fn varint(buf: &[u8], pos: &mut usize) -> Option<u64> {
    let mut out = 0u64;
    for shift in (0..64).step_by(7) {
        let b = *buf.get(*pos)?;
        *pos += 1;
        out |= ((b & 0x7f) as u64) << shift;
        if b & 0x80 == 0 {
            return Some(out);
        }
    }
    None
}

fn slice<'a>(buf: &'a [u8], pos: &mut usize, n: usize) -> Option<&'a [u8]> {
    let s = buf.get(*pos..pos.checked_add(n)?)?;
    *pos += n;
    Some(s)
}

/// key -> (sequence, value or None for a deletion)
type Entries = HashMap<Vec<u8>, (u64, Option<Vec<u8>>)>;

fn keep(map: &mut Entries, key: Vec<u8>, seq: u64, value: Option<Vec<u8>>) {
    match map.get(&key) {
        Some((s, _)) if *s >= seq => {}
        _ => {
            map.insert(key, (seq, value));
        }
    }
}

// ---------------------------------------------------------------- write-ahead log (*.log)
fn read_log(data: &[u8], map: &mut Entries) {
    const BLOCK: usize = 32768;
    let mut record = Vec::new();
    let mut block_start = 0;
    while block_start < data.len() {
        let block = &data[block_start..data.len().min(block_start + BLOCK)];
        let mut p = 0;
        while p + 7 <= block.len() {
            let len = u16::from_le_bytes([block[p + 4], block[p + 5]]) as usize;
            let kind = block[p + 6];
            if kind == 0 && len == 0 {
                break; // zero padding at the end of a block
            }
            let Some(body) = block.get(p + 7..p + 7 + len) else { break };
            match kind {
                1 => {
                    read_batch(body, map);
                    record.clear();
                }
                2 => record = body.to_vec(),
                3 => record.extend_from_slice(body),
                4 => {
                    record.extend_from_slice(body);
                    read_batch(&record, map);
                    record.clear();
                }
                _ => {}
            }
            p += 7 + len;
        }
        block_start += BLOCK;
    }
}

fn read_batch(b: &[u8], map: &mut Entries) {
    if b.len() < 12 {
        return;
    }
    let seq = u64::from_le_bytes(b[0..8].try_into().unwrap());
    let count = u32::from_le_bytes(b[8..12].try_into().unwrap()) as u64;
    let mut p = 12;
    for i in 0..count {
        let Some(&kind) = b.get(p) else { return };
        p += 1;
        let Some(kl) = varint(b, &mut p) else { return };
        let Some(key) = slice(b, &mut p, kl as usize) else { return };
        if kind == 1 {
            let Some(vl) = varint(b, &mut p) else { return };
            let Some(val) = slice(b, &mut p, vl as usize) else { return };
            keep(map, key.to_vec(), seq + i, Some(val.to_vec()));
        } else {
            keep(map, key.to_vec(), seq + i, None);
        }
    }
}

// ---------------------------------------------------------------- tables (*.ldb, *.sst)
/// Reads the block a varint (offset, size) handle at `handle[*pos..]` points to.
fn read_block(file: &[u8], handle: &[u8], pos: &mut usize) -> Option<Vec<u8>> {
    let off = varint(handle, pos)? as usize;
    let size = varint(handle, pos)? as usize;
    let raw = file.get(off..off.checked_add(size)?)?;
    match *file.get(off + size)? {
        0 => Some(raw.to_vec()),
        1 => snap::raw::Decoder::new().decompress_vec(raw).ok(),
        _ => None,
    }
}

/// Every (key, value) in a block, in order.
fn block_entries(block: &[u8]) -> Vec<(Vec<u8>, Vec<u8>)> {
    let mut out = Vec::new();
    if block.len() < 4 {
        return out;
    }
    let restarts = u32::from_le_bytes(block[block.len() - 4..].try_into().unwrap()) as usize;
    let end = block.len().saturating_sub(4 + restarts * 4);
    let mut p = 0;
    let mut key: Vec<u8> = Vec::new();
    while p < end {
        let (Some(shared), Some(unshared), Some(vlen)) = (varint(block, &mut p), varint(block, &mut p), varint(block, &mut p)) else { break };
        let Some(rest) = slice(block, &mut p, unshared as usize) else { break };
        key.truncate(shared as usize);
        key.extend_from_slice(rest);
        let Some(val) = slice(block, &mut p, vlen as usize) else { break };
        out.push((key.clone(), val.to_vec()));
    }
    out
}

fn read_table(file: &[u8], map: &mut Entries) -> Result<(), String> {
    if file.len() < 48 || file[file.len() - 8..] != 0xdb4775248b80fb57u64.to_le_bytes() {
        return Err("not a table file".into());
    }
    let footer = &file[file.len() - 48..];
    let mut p = 0;
    let _meta = (varint(footer, &mut p), varint(footer, &mut p));
    let index = read_block(file, footer, &mut p).ok_or("bad index block")?;
    for (_, handle) in block_entries(&index) {
        let mut hp = 0;
        let data = read_block(file, &handle, &mut hp).ok_or("bad data block")?;
        for (ikey, val) in block_entries(&data) {
            if ikey.len() < 8 {
                continue;
            }
            let (user, tag) = ikey.split_at(ikey.len() - 8);
            let tag = u64::from_le_bytes(tag.try_into().unwrap());
            let value = if tag & 0xff == 1 { Some(val) } else { None };
            keep(map, user.to_vec(), tag >> 8, value);
        }
    }
    Ok(())
}

/// All live (key, value) pairs of the LevelDB folder `dir`, read without opening the database.
pub fn read_all(dir: &Path) -> Result<Vec<(Vec<u8>, Vec<u8>)>, String> {
    let rd = fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut files: Vec<_> = rd.filter_map(|e| e.ok()).map(|e| e.path()).collect();
    files.sort();
    let mut map = Entries::new();
    for f in &files {
        let ext = f.extension().and_then(|e| e.to_str()).unwrap_or("");
        if !matches!(ext, "log" | "ldb" | "sst") {
            continue;
        }
        let data = fs::read(f).map_err(|e| format!("{}: {e}", f.display()))?;
        if ext == "log" {
            read_log(&data, &mut map);
        } else {
            read_table(&data, &mut map).map_err(|e| format!("{}: {e}", f.display()))?;
        }
    }
    let mut out: Vec<_> = map.into_iter().filter_map(|(k, (_, v))| v.map(|v| (k, v))).collect();
    out.sort();
    Ok(out)
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore]
    fn dump() {
        let dir = std::env::var("LDB_DUMP").unwrap();
        for (k, v) in super::read_all(std::path::Path::new(&dir)).unwrap() {
            let vs: String = v.iter().take(90).map(|b| if b.is_ascii_graphic() { *b as char } else { '.' }).collect();
            println!("{:02x?}\n   len {} {:02x?}\n   {vs}", k, v.len(), &v[..v.len().min(40)]);
        }
    }
}

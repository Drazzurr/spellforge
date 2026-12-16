//! A small ZIP writer (stored or deflated entries, UTF-8 names) for collection exports and
//! bulk PNG zips. Archives open in every common unzip tool; files over 4 GiB (ZIP64) are refused.

use miniz_oxide::deflate::compress_to_vec;

/// CRC-32 (IEEE), table-driven.
pub fn crc32(data: &[u8]) -> u32 {
    static TABLE: std::sync::OnceLock<[u32; 256]> = std::sync::OnceLock::new();
    let table = TABLE.get_or_init(|| {
        let mut t = [0u32; 256];
        for (i, e) in t.iter_mut().enumerate() {
            let mut c = i as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
            }
            *e = c;
        }
        t
    });
    let mut c = !0u32;
    for &b in data {
        c = table[((c ^ b as u32) & 0xFF) as usize] ^ (c >> 8);
    }
    !c
}

/// How an entry is stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Store,
    /// Deflate at a level 1..=10 (6 is the usual default).
    Deflate(u8),
}

/// A date and time for entry headers (local time as the caller gives it; ZIP has no zone).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DosTime {
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
}

impl DosTime {
    /// 1980-01-01 00:00, the earliest time ZIP can hold.
    pub const EPOCH: DosTime = DosTime { year: 1980, month: 1, day: 1, hour: 0, minute: 0, second: 0 };

    /// From milliseconds since 1970 (UTC).
    pub fn from_unix_ms(ms: f64) -> DosTime {
        if !ms.is_finite() || ms < 315_532_800_000.0 {
            return DosTime::EPOCH;
        }
        let secs = (ms / 1000.0).floor() as i64;
        let days = secs.div_euclid(86_400);
        let rem = secs.rem_euclid(86_400);
        // Civil date from days since 1970-01-01.
        let z = days + 719_468;
        let era = z.div_euclid(146_097);
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let day = (doy - (153 * mp + 2) / 5 + 1) as u8;
        let month = if mp < 10 { mp + 3 } else { mp - 9 } as u8;
        let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
        if year > 2107 {
            return DosTime { year: 2107, month: 12, day: 31, hour: 23, minute: 59, second: 58 };
        }
        DosTime { year: year as u16, month, day, hour: (rem / 3600) as u8, minute: (rem % 3600 / 60) as u8, second: (rem % 60) as u8 }
    }

    fn time(self) -> u16 {
        (self.hour as u16) << 11 | (self.minute as u16) << 5 | (self.second as u16 / 2)
    }
    fn date(self) -> u16 {
        (self.year.saturating_sub(1980)) << 9 | (self.month as u16) << 5 | self.day as u16
    }
}

struct CentralEntry {
    name: Vec<u8>,
    method: u16,
    time: DosTime,
    crc: u32,
    compressed: u32,
    size: u32,
    offset: u32,
    utf8: bool,
}

/// Builds a ZIP archive in memory. Entries are written as they are added.
pub struct ZipWriter {
    out: Vec<u8>,
    entries: Vec<CentralEntry>,
}

impl Default for ZipWriter {
    fn default() -> Self {
        Self::new()
    }
}

fn put16(v: &mut Vec<u8>, x: u16) {
    v.extend_from_slice(&x.to_le_bytes());
}
fn put32(v: &mut Vec<u8>, x: u32) {
    v.extend_from_slice(&x.to_le_bytes());
}

impl ZipWriter {
    pub fn new() -> ZipWriter {
        ZipWriter { out: Vec::new(), entries: Vec::new() }
    }

    /// Number of entries added so far.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Adds a file. Names use '/' between folders; a leading '/' or '\' and '..' parts are
    /// refused so an archive cannot write outside the folder it is unpacked into. A deflated
    /// entry that does not get smaller is stored instead.
    pub fn add(&mut self, name: &str, data: &[u8], method: Method, time: DosTime) -> Result<(), String> {
        let clean = name.replace('\\', "/");
        if clean.is_empty() || clean.starts_with('/') || clean.split('/').any(|p| p == "..") {
            return Err(format!("bad file name in zip: {name}"));
        }
        if self.entries.iter().any(|e| e.name == clean.as_bytes()) {
            return Err(format!("two files named {clean} in one zip"));
        }
        if data.len() > u32::MAX as usize || self.out.len() > u32::MAX as usize {
            return Err("zip is too large (over 4 GiB)".into());
        }
        let crc = crc32(data);
        let packed;
        let (body, code): (&[u8], u16) = match method {
            Method::Store => (data, 0),
            Method::Deflate(level) => {
                packed = compress_to_vec(data, level.clamp(1, 10));
                if packed.len() < data.len() {
                    (&packed[..], 8)
                } else {
                    (data, 0)
                }
            }
        };
        let utf8 = !clean.is_ascii();
        let offset = self.out.len() as u32;
        let o = &mut self.out;
        put32(o, 0x0403_4b50);
        put16(o, 20);
        put16(o, if utf8 { 1 << 11 } else { 0 });
        put16(o, code);
        put16(o, time.time());
        put16(o, time.date());
        put32(o, crc);
        put32(o, body.len() as u32);
        put32(o, data.len() as u32);
        put16(o, clean.len() as u16);
        put16(o, 0);
        o.extend_from_slice(clean.as_bytes());
        o.extend_from_slice(body);
        self.entries.push(CentralEntry { name: clean.into_bytes(), method: code, time, crc, compressed: body.len() as u32, size: data.len() as u32, offset, utf8 });
        if self.out.len() > u32::MAX as usize || self.entries.len() > 0xFFFF {
            return Err("zip is too large (over 4 GiB or 65535 files)".into());
        }
        Ok(())
    }

    /// Writes the central directory and returns the archive.
    pub fn finish(mut self) -> Vec<u8> {
        let start = self.out.len() as u32;
        let o = &mut self.out;
        for e in &self.entries {
            put32(o, 0x0201_4b50);
            put16(o, 20);
            put16(o, 20);
            put16(o, if e.utf8 { 1 << 11 } else { 0 });
            put16(o, e.method);
            put16(o, e.time.time());
            put16(o, e.time.date());
            put32(o, e.crc);
            put32(o, e.compressed);
            put32(o, e.size);
            put16(o, e.name.len() as u16);
            put16(o, 0);
            put16(o, 0);
            put16(o, 0);
            put16(o, 0);
            put32(o, 0);
            put32(o, e.offset);
            o.extend_from_slice(&e.name);
        }
        let size = self.out.len() as u32 - start;
        let o = &mut self.out;
        put32(o, 0x0605_4b50);
        put16(o, 0);
        put16(o, 0);
        put16(o, self.entries.len() as u16);
        put16(o, self.entries.len() as u16);
        put32(o, size);
        put32(o, start);
        put16(o, 0);
        self.out
    }
}

/// Reads back the entries of an archive made by [`ZipWriter`] (or any plain ZIP without
/// ZIP64): (name, data). Used by tests and by the CLI to check what it wrote.
pub fn read_entries(zip: &[u8]) -> Result<Vec<(String, Vec<u8>)>, String> {
    let le16 = |p: usize| -> Result<u16, String> { zip.get(p..p + 2).map(|b| u16::from_le_bytes([b[0], b[1]])).ok_or("cut short".to_string()) };
    let le32 = |p: usize| -> Result<u32, String> { zip.get(p..p + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).ok_or("cut short".to_string()) };
    let eocd = (0..zip.len().saturating_sub(21)).rev().find(|&p| le32(p) == Ok(0x0605_4b50)).ok_or("not a zip file")?;
    let count = le16(eocd + 10)? as usize;
    let mut p = le32(eocd + 16)? as usize;
    let mut out = vec![];
    for _ in 0..count {
        if le32(p)? != 0x0201_4b50 {
            return Err("bad central directory".into());
        }
        let method = le16(p + 10)?;
        let crc = le32(p + 16)?;
        let csize = le32(p + 20)? as usize;
        let size = le32(p + 24)? as usize;
        let (nl, xl, cl) = (le16(p + 28)? as usize, le16(p + 30)? as usize, le16(p + 32)? as usize);
        let local = le32(p + 42)? as usize;
        let name = String::from_utf8_lossy(zip.get(p + 46..p + 46 + nl).ok_or("cut short")?).into_owned();
        p += 46 + nl + xl + cl;
        let data_at = local + 30 + le16(local + 26)? as usize + le16(local + 28)? as usize;
        let raw = zip.get(data_at..data_at + csize).ok_or("cut short")?;
        let data = match method {
            0 => raw.to_vec(),
            8 => miniz_oxide::inflate::decompress_to_vec_with_limit(raw, size).map_err(|e| format!("bad deflate data: {e:?}"))?,
            m => return Err(format!("unsupported zip method {m}")),
        };
        if data.len() != size || crc32(&data) != crc {
            return Err(format!("{name}: damaged (size or CRC does not match)"));
        }
        out.push((name, data));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc_and_time() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32(b""), 0);
        let t = DosTime::from_unix_ms(1_700_000_000_000.0);
        assert_eq!((t.year, t.month, t.day, t.hour, t.minute, t.second), (2023, 11, 14, 22, 13, 20));
        assert_eq!(DosTime::from_unix_ms(0.0), DosTime::EPOCH);
    }

    #[test]
    fn round_trip() {
        let mut z = ZipWriter::new();
        let big = "Spellforge card ".repeat(500);
        z.add("cards/a.sfcard", big.as_bytes(), Method::Deflate(6), DosTime::EPOCH).unwrap();
        z.add("b.png", &[1, 2, 3], Method::Deflate(6), DosTime::EPOCH).unwrap();
        z.add("ä/ü.txt", b"x", Method::Store, DosTime::EPOCH).unwrap();
        assert!(z.add("../x", b"", Method::Store, DosTime::EPOCH).is_err());
        assert!(z.add("b.png", b"", Method::Store, DosTime::EPOCH).is_err());
        let bytes = z.finish();
        let back = read_entries(&bytes).unwrap();
        assert_eq!(back.len(), 3);
        assert_eq!(back[0].1, big.as_bytes());
        assert_eq!(back[1].1, vec![1, 2, 3]);
        assert_eq!(back[2].0, "ä/ü.txt");
        assert!(bytes.len() < big.len() / 4);
    }
}

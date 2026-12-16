//! The import safety check, the desktop test app's side. A port of migrate/src/guard.js, the
//! check the web test version runs: both are held to the same answers by one shared list of
//! cases (migrate/test/fixtures/guard-corpus.json), so they can't drift apart.
//!
//! Everything that comes from the old app (its library folder, its browser storage, a backup)
//! is treated as data that may have been tampered with. Nothing in it is ever run. A card,
//! setting or stored record that fails is not lost: the caller keeps it aside (quarantine),
//! never loaded, with the plain reasons from `describe`. A card's text is never changed.
//!
//! Self-contained (std, serde_json, regex, base64-free byte checks) so it can be tested alone.

use regex::Regex;
use serde_json::{Map, Value};
use std::sync::LazyLock;

const MIB: usize = 1024 * 1024;
pub const CARD_TEXT: usize = 256 * MIB;
const DATA_URL_MAX: usize = 128 * MIB;
const FONT_BYTES: usize = 32 * MIB;
const PLAIN_STRING: usize = 4 * MIB;
const SVG_TEXT: usize = 8 * MIB;
const DEPTH: usize = 64;
const NODES: usize = 500_000;
const KEYS_PER_OBJECT: usize = 20_000;
const CARD_SIDE: f64 = 8192.0;
const FRAMES: usize = 2000;
const MASKS: usize = 500;
const TEXT_BOXES: usize = 1000;
pub const KEY_LENGTH: usize = 1024;
const SETTING: usize = 8 * MIB;
const SETTING_KEY: usize = 512;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Reason {
    pub code: &'static str,
    #[serde(rename = "where")]
    pub at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

fn reason(code: &'static str, at: &str, detail: Option<&str>) -> Reason {
    Reason { code, at: at.chars().take(200).collect(), detail: detail.map(|d| d.chars().take(120).collect()) }
}

/// Plain words for each problem (the same as guard.js).
fn words(code: &str) -> &'static str {
    match code {
        "not-json" => "its card text can't be read (it isn't valid card data)",
        "not-card" => "it isn't a card",
        "not-text" => "it isn't stored as text",
        "too-big" => "it is far bigger than any real card or file",
        "too-deep" => "its data is nested far deeper than any real card",
        "too-many" => "it has far more parts than any real card",
        "bad-key" => "it has a hidden field name (__proto__, constructor or prototype) that can change how the app behaves",
        "html" => "it has web-page code (HTML that can run a script) in its text",
        "bad-address" => "it has a link that runs code or opens files on the device (javascript:, file: and similar)",
        "bad-data-type" => "it has embedded data of a kind Spellforge never stores (for example a web page or a script)",
        "bad-picture" => "a picture in it isn't really a picture file",
        "bad-svg" => "an SVG picture in it has scripts or links in it",
        "bad-font" => "a font in it isn't really a font file",
        "bad-size" => "its card size is far bigger than any real card",
        "bad-shape" => "its parts aren't the kind a card has (for example the frame list isn't a list)",
        "bad-setting" => "this setting doesn't have the kind of value Spellforge uses",
        "unreadable" => "it couldn't be read",
        "link" => "it is a link to somewhere else on the computer, not a file",
        _ => "it didn't pass the safety check",
    }
}

/// One sentence for a list of reasons (the first three kinds).
pub fn describe(reasons: &[Reason]) -> String {
    let mut kinds: Vec<&str> = Vec::new();
    for r in reasons {
        if !kinds.contains(&r.code) {
            kinds.push(r.code);
        }
    }
    let mut s = kinds.iter().take(3).map(|k| words(k)).collect::<Vec<_>>().join("; ");
    if kinds.len() > 3 {
        s.push_str(&format!("; and {} more", kinds.len() - 3));
    }
    s
}

// ------------------------------------------------------------------ text checks
fn re(s: &str) -> Regex {
    Regex::new(s).expect("guard regex")
}
static DANGER_TAG: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)</?(script|iframe|frame|frameset|object|embed|applet|svg|math|img|image|video|audio|source|track|picture|link|meta|style|base|form|input|button|textarea|select|template|portal|noscript|marquee|isindex|body|html|head|xml|xss)(?:[\s/>]|$)"));
static HANDLER: LazyLock<Regex> = LazyLock::new(|| re(r#"(?i)<[a-z!?/][^<>]*?[\s"'/](on[a-z]+|formaction|srcdoc|xlink:href|href|src|action|style)\s*="#));
static SCRIPT_SCHEME: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(?:^|[^a-z0-9+.\-])(?:java|vb|live|j)script\s*:|(?:^|[^a-z0-9+.\-])mocha\s*:"));
static FILE_SCHEME: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(?:^|[^a-z0-9+.\-])(?:file|filesystem|jar|view-source|chrome|chrome-extension|moz-extension|ms-appx|ms-appx-web|res|resource|ms-settings|ms-msdt|search-ms)\s*:\s*(?:/|\\)"));
static DATA_URL: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(?:^|[^a-z0-9+.\-])data\s*:\s*([a-z][a-z0-9!#$&^_.+-]*/[a-z0-9!#$&^_.+-]+)?((?:\s*;\s*[a-z0-9_.-]+(?:\s*=\s*[^;,]*)?)*)\s*,"));
static DATA_HEAD: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^\s*data\s*:"));
static DATA_ANY: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)data\s*:"));
static B64_PARAM: LazyLock<Regex> = LazyLock::new(|| re(r"(?i);\s*base64\s*(;|$)"));
static IMAGE_TYPES: LazyLock<Regex> = LazyLock::new(|| re(r"^image/(png|apng|jpeg|jpg|pjpeg|gif|webp|avif|bmp|x-ms-bmp|x-bmp|x-icon|vnd\.microsoft\.icon|heic|heif|tiff)$"));
static FONT_TYPES: LazyLock<Regex> = LazyLock::new(|| re(r"^(font/(ttf|otf|woff|woff2|sfnt|collection)|application/(font-woff|font-woff2|x-font-woff|x-font-ttf|x-font-otf|x-font-truetype|x-font-opentype|vnd\.ms-opentype|font-sfnt|x-font|font|octet-stream))$"));
static ENTITY: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));?"));
static PCT: LazyLock<Regex> = LazyLock::new(|| re(r"%(?:09|0a|0A|0d|0D)"));
static PCT_COLON: LazyLock<Regex> = LazyLock::new(|| re(r"%(?:3a|3A)"));

/// What a browser would see in an address: entities decoded, tabs and line breaks removed.
fn url_view(s: &str) -> String {
    let mut t = s.to_string();
    if t.contains('&') {
        t = ENTITY
            .replace_all(&t, |c: &regex::Captures| {
                if let Some(h) = c.get(1).or_else(|| c.get(2)) {
                    let n = u32::from_str_radix(h.as_str(), if c.get(1).is_some() { 16 } else { 10 }).unwrap_or(0);
                    return if n > 0 && n < 0x110000 { char::from_u32(n).map(String::from).unwrap_or_default() } else { String::new() };
                }
                let name = c.get(3).map(|m| m.as_str().to_ascii_lowercase()).unwrap_or_default();
                let v = match name.as_str() {
                    "colon" => Some(":"),
                    "tab" | "newline" => Some(""),
                    "lpar" => Some("("),
                    "rpar" => Some(")"),
                    "sol" => Some("/"),
                    "bsol" => Some("\\"),
                    "semi" => Some(";"),
                    "amp" => Some("&"),
                    "lt" => Some("<"),
                    "gt" => Some(">"),
                    "quot" => Some("\""),
                    "apos" => Some("'"),
                    _ => None,
                };
                v.map(String::from).unwrap_or_else(|| c[0].to_string())
            })
            .into_owned();
    }
    if t.contains('%') {
        t = PCT_COLON.replace_all(&t, ":").into_owned();
        t = PCT.replace_all(&t, "").into_owned();
    }
    t.chars().filter(|c| !matches!(c, '\0' | '\t' | '\n' | '\r')).collect()
}

// ------------------------------------------------------------------ bytes
fn b64_val(c: u8) -> Option<u32> {
    Some(match c {
        b'A'..=b'Z' => c - b'A',
        b'a'..=b'z' => c - b'a' + 26,
        b'0'..=b'9' => c - b'0' + 52,
        b'+' | b'-' => 62,
        b'/' | b'_' => 63,
        _ => return None,
    } as u32)
}
/// The first `n` bytes of base64 text starting at byte `start` (skips spaces).
fn b64_head(text: &[u8], start: usize, n: usize) -> Vec<u8> {
    let mut out = Vec::new();
    let (mut acc, mut bits) = (0u32, 0u32);
    for &c in text.iter().skip(start) {
        if out.len() >= n || c == b'=' {
            break;
        }
        let Some(v) = b64_val(c) else {
            if matches!(c, b' ' | b'\t' | b'\n' | b'\r') {
                continue;
            }
            break;
        };
        acc = ((acc << 6) | v) & 0xffff;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((acc >> bits) & 0xff) as u8);
        }
    }
    out
}
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = ((b[i + 1] as char).to_digit(16), (b[i + 2] as char).to_digit(16)) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}
fn at(b: &[u8], i: usize, v: &[u8]) -> bool {
    b.len() >= i + v.len() && &b[i..i + v.len()] == v
}
/// The kind of picture these first bytes start, or None.
pub fn picture_kind(b: &[u8]) -> Option<&'static str> {
    if b.len() < 4 {
        return None;
    }
    if at(b, 0, &[0x89, b'P', b'N', b'G']) {
        return Some("png");
    }
    if at(b, 0, &[0xff, 0xd8, 0xff]) {
        return Some("jpeg");
    }
    if at(b, 0, b"GIF8") {
        return Some("gif");
    }
    if at(b, 0, b"RIFF") && at(b, 8, b"WEBP") {
        return Some("webp");
    }
    if at(b, 0, b"BM") {
        return Some("bmp");
    }
    if at(b, 0, &[0, 0, 1, 0]) || at(b, 0, &[0, 0, 2, 0]) {
        return Some("ico");
    }
    if at(b, 0, &[0x49, 0x49, 0x2a, 0]) || at(b, 0, &[0x4d, 0x4d, 0, 0x2a]) {
        return Some("tiff");
    }
    if b.len() >= 12 && at(b, 4, b"ftyp") && matches!(&b[8..12], b"avif" | b"avis" | b"heic" | b"heix" | b"heim" | b"heis" | b"hevc" | b"hevx" | b"mif1" | b"msf1") {
        return Some("heif");
    }
    None
}
/// The kind of font these first bytes start, or None.
pub fn font_kind(b: &[u8]) -> Option<&'static str> {
    if b.len() < 4 {
        return None;
    }
    if at(b, 0, &[0, 1, 0, 0]) || at(b, 0, b"true") || at(b, 0, b"typ1") {
        return Some("ttf");
    }
    if at(b, 0, b"OTTO") {
        return Some("otf");
    }
    if at(b, 0, b"wOFF") {
        return Some("woff");
    }
    if at(b, 0, b"wOF2") {
        return Some("woff2");
    }
    if at(b, 0, b"ttcf") {
        return Some("ttc");
    }
    None
}

// ------------------------------------------------------------------ SVG
static SVG_BAD: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    vec![
        re(r"(?i)<\s*(script|foreignObject|iframe|embed|object|audio|video|handler|listener|a)(?:[\s/>]|$)"),
        re(r"(?i)<!\s*ENTITY"),
        re(r"(?i)<!\s*DOCTYPE[^>]*\["), // a plain DOCTYPE line is fine; one with its own definitions isn't
        re(r#"(?i)[\s"'/]on[a-z]+\s*="#),
        re(r"(?i)<\s*(set|animate|animateTransform|animateMotion)\b[^>]*attributeName\s*=\s*['\x22]?\s*(?:xlink:)?href"),
        re(r"(?i)@import"),
        re(r"(?i)<\?xml-stylesheet"),
    ]
});
static SVG_HREF: LazyLock<Regex> = LazyLock::new(|| re(r#"(?i)(?:^|[\s"'])(?:xlink:)?href\s*=\s*["']?\s*"#));
static SVG_URL: LazyLock<Regex> = LazyLock::new(|| re(r#"(?i)url\(\s*["']?\s*"#));
static SAFE_REF: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^(?:#|data:image/(?:png|jpe?g|gif|webp)[;,])"));
fn svg_problems(svg: &str) -> bool {
    if svg.len() > SVG_TEXT {
        return true;
    }
    if SCRIPT_SCHEME.is_match(&url_view(svg)) || SVG_BAD.iter().any(|r| r.is_match(svg)) {
        return true;
    }
    // A link or url() that points anywhere but inside the picture or at a plain picture.
    for r in [&*SVG_HREF, &*SVG_URL] {
        for m in r.find_iter(svg) {
            if !SAFE_REF.is_match(&svg[m.end()..]) {
                return true;
            }
        }
    }
    false
}

// ------------------------------------------------------------------ data: addresses
#[derive(Clone, Copy, Default)]
struct Ctx {
    font: bool,
}

static B64_ONLY: LazyLock<Regex> = LazyLock::new(|| re(r"^[A-Za-z0-9+/_\-\s]*=*\s*$"));

fn check_data_urls(s: &str, at_: &str, out: &mut Vec<Reason>, ctx: Ctx) {
    let bytes = s.as_bytes();
    for (n, m) in DATA_URL.captures_iter(s).enumerate() {
        if n >= 1000 {
            break;
        }
        let all = m.get(0).unwrap();
        let mime = m.get(1).map(|x| x.as_str().to_ascii_lowercase()).unwrap_or_else(|| "text/plain".into());
        let params = m.get(2).map(|x| x.as_str()).unwrap_or("");
        let is_b64 = B64_PARAM.is_match(params);
        let start = all.end();
        let whole = all.start() == 0 || (all.start() == 1 && s.starts_with(char::is_whitespace));
        let mut end = s.len();
        if !whole {
            if let Some(p) = s[start..].find(|c: char| c == '"' || c == '\'' || c == ')' || c.is_whitespace()) {
                end = start + p;
            }
        }
        if end - start > DATA_URL_MAX {
            out.push(reason("too-big", at_, Some("embedded file")));
            continue;
        }
        // A whole base64 address is only base64 after the comma: nothing can hide behind it.
        if whole && is_b64 && !B64_ONLY.is_match(&s[start..end]) {
            out.push(reason("bad-data-type", at_, Some("not base64")));
            continue;
        }
        // A picture or font written out as text: tag or quote characters don't belong in it.
        if whole && !is_b64 && mime != "text/plain" && mime != "image/svg+xml" && s[start..end].contains(['<', '>', '"', '\'', '`']) {
            out.push(reason("bad-data-type", at_, Some(&mime)));
            continue;
        }
        if mime == "text/plain" {
            // Plain text is never run, but it can reach a page as text: the same checks as any text.
            let text = if is_b64 {
                if (end - start) * 3 / 4 > SVG_TEXT {
                    out.push(reason("too-big", at_, Some("embedded file")));
                    continue;
                }
                String::from_utf8_lossy(&b64_head(bytes, start, (end - start) * 3 / 4 + 3)).into_owned()
            } else if whole {
                percent_decode(&s[start..end])
            } else {
                continue;
            };
            if text.contains('<') && (DANGER_TAG.is_match(&text) || HANDLER.is_match(&text)) {
                out.push(reason("html", at_, None));
            }
            if SCRIPT_SCHEME.is_match(&url_view(&text)) {
                out.push(reason("bad-address", at_, Some("script")));
            }
            continue;
        }
        let head = |n: usize| -> Vec<u8> {
            if is_b64 {
                b64_head(bytes, start, n)
            } else {
                let lim = floor_boundary(s, (start + 96).min(end));
                percent_decode(&s[start..lim]).chars().take(16).map(|c| (c as u32 & 0xff) as u8).collect()
            }
        };
        if mime == "image/svg+xml" {
            let text = if is_b64 {
                if (end - start) * 3 / 4 > SVG_TEXT {
                    None
                } else {
                    Some(String::from_utf8_lossy(&b64_head(bytes, start, (end - start) * 3 / 4 + 3)).into_owned())
                }
            } else {
                Some(percent_decode(&s[start..end]))
            };
            if text.map(|t| svg_problems(&t)).unwrap_or(true) {
                out.push(reason("bad-svg", at_, None));
            }
            continue;
        }
        if IMAGE_TYPES.is_match(&mime) {
            let h = head(16);
            if picture_kind(&h).is_none() && !(ctx.font && font_kind(&h).is_some()) {
                out.push(reason("bad-picture", at_, Some(&mime)));
            }
            continue;
        }
        if FONT_TYPES.is_match(&mime) {
            let h = head(16);
            if font_kind(&h).is_none() && picture_kind(&h).is_none() {
                out.push(reason("bad-font", at_, Some(&mime)));
            } else if font_kind(&h).is_some() && (end - start) as f64 * 0.75 > FONT_BYTES as f64 {
                out.push(reason("too-big", at_, Some("font")));
            }
            continue;
        }
        out.push(reason("bad-data-type", at_, Some(&mime)));
    }
}
fn floor_boundary(s: &str, mut i: usize) -> usize {
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

/// Checks one string (a value or a field name).
fn check_string(s: &str, at_: &str, out: &mut Vec<Reason>, ctx: Ctx) {
    // Lengths are counted the way JavaScript does (UTF-16 units) only roughly: bytes are never fewer.
    let is_data = DATA_HEAD.is_match(&s[..floor_boundary(s, s.len().min(64))]);
    let units = s.encode_utf16().count();
    if units > if is_data { DATA_URL_MAX + 512 } else { PLAIN_STRING } {
        out.push(reason("too-big", at_, None));
        return;
    }
    if !s.contains(['<', ':', '&', '%']) {
        return;
    }
    if is_data {
        check_data_urls(s, at_, out, ctx);
        return;
    }
    if s.contains('<') && (DANGER_TAG.is_match(s) || HANDLER.is_match(s)) {
        out.push(reason("html", at_, None));
    }
    let view = url_view(s);
    if SCRIPT_SCHEME.is_match(&view) {
        out.push(reason("bad-address", at_, Some("script")));
    } else if FILE_SCHEME.is_match(&view) {
        out.push(reason("bad-address", at_, Some("file")));
    }
    if DATA_ANY.is_match(&view) {
        check_data_urls(&view, at_, out, ctx);
    }
}

// ------------------------------------------------------------------ walking a value
pub const BAD_KEYS: [&str; 3] = ["__proto__", "constructor", "prototype"];

fn walk(value: &Value, base: &str, out: &mut Vec<Reason>, ctx: Ctx) {
    let mut stack: Vec<(&Value, String, usize)> = vec![(value, base.to_string(), 0)];
    let mut nodes = 0;
    let mut deep_reported = false;
    while let Some((v, at_, depth)) = stack.pop() {
        nodes += 1;
        if nodes > NODES {
            out.push(reason("too-many", base, None));
            break;
        }
        match v {
            Value::String(s) => check_string(s, &at_, out, ctx),
            Value::Array(_) | Value::Object(_) if depth >= DEPTH => {
                if !deep_reported {
                    out.push(reason("too-deep", &at_, None));
                }
                deep_reported = true;
            }
            Value::Array(a) => {
                if a.len() > KEYS_PER_OBJECT {
                    out.push(reason("too-many", &at_, None));
                    continue;
                }
                for (i, x) in a.iter().enumerate() {
                    stack.push((x, format!("{at_}[{i}]"), depth + 1));
                }
            }
            Value::Object(o) => {
                if o.len() > KEYS_PER_OBJECT {
                    out.push(reason("too-many", &at_, None));
                    continue;
                }
                for (k, x) in o {
                    let short: String = k.chars().take(40).collect();
                    let a2 = if at_.is_empty() { short } else { format!("{at_}.{short}") };
                    if BAD_KEYS.contains(&k.as_str()) {
                        out.push(reason("bad-key", &a2, None));
                    } else {
                        check_string(k, &a2, out, ctx);
                    }
                    stack.push((x, a2, depth + 1));
                }
            }
            _ => {}
        }
    }
}

/// Checks a value read from the old app's storage (frames, fonts, templates, other records).
/// `font`: fonts are expected in it.
pub fn check_value(v: &Value, at_: &str, font: bool) -> Vec<Reason> {
    let mut out = Vec::new();
    walk(v, at_, &mut out, Ctx { font });
    out
}

// ------------------------------------------------------------------ cards
static NUM: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$"));
fn to_num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) if NUM.is_match(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
}
fn card_of(v: &Value) -> &Value {
    if v["format"] == "spellforge-card" && v["card"].is_object() {
        &v["card"]
    } else {
        v
    }
}
fn check_card_shape(obj: &Value, at_: &str, out: &mut Vec<Reason>) {
    let card = card_of(obj);
    let Some(c) = card.as_object() else {
        out.push(reason("not-card", at_, None));
        return;
    };
    let looks = c.get("frames").map(|f| f.is_array()).unwrap_or(false) || c.get("text").map(|t| t.is_object()).unwrap_or(false) || c.get("artSource").map(|a| a.is_string()).unwrap_or(false);
    if !looks {
        out.push(reason("not-card", at_, None));
    }
    for side in ["width", "height"] {
        let Some(v) = c.get(side) else { continue };
        if v.is_null() || v == "" {
            continue;
        }
        match to_num(v) {
            None if !v.is_string() => out.push(reason("bad-shape", &format!("{at_}.{side}"), None)),
            Some(n) if !n.is_finite() || n > CARD_SIDE => out.push(reason("bad-size", &format!("{at_}.{side}"), None)),
            _ => {}
        }
    }
    if let Some(f) = c.get("frames") {
        match f.as_array() {
            None => out.push(reason("bad-shape", &format!("{at_}.frames"), None)),
            Some(fr) => {
                if fr.len() > FRAMES {
                    out.push(reason("too-many", &format!("{at_}.frames"), None));
                }
                for (i, f) in fr.iter().take(FRAMES).enumerate() {
                    let w = format!("{at_}.frames[{i}]");
                    let Some(fo) = f.as_object() else {
                        out.push(reason("bad-shape", &w, None));
                        continue;
                    };
                    if fo.get("src").is_some_and(|s| !s.is_null() && !s.is_string()) {
                        out.push(reason("bad-shape", &format!("{w}.src"), None));
                    }
                    if let Some(m) = fo.get("masks").filter(|m| !m.is_null()) {
                        match m.as_array() {
                            None => out.push(reason("bad-shape", &format!("{w}.masks"), None)),
                            Some(ms) if ms.len() > MASKS => out.push(reason("too-many", &format!("{w}.masks"), None)),
                            Some(ms) => {
                                for (j, mk) in ms.iter().enumerate() {
                                    if !mk.is_object() || mk.get("src").is_some_and(|s| !s.is_null() && !s.is_string()) {
                                        out.push(reason("bad-shape", &format!("{w}.masks[{j}]"), None));
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(t) = c.get("text").filter(|t| !t.is_null()) {
        match t.as_object() {
            None => out.push(reason("bad-shape", &format!("{at_}.text"), None)),
            Some(boxes) => {
                if boxes.len() > TEXT_BOXES {
                    out.push(reason("too-many", &format!("{at_}.text"), None));
                }
                for (k, b) in boxes.iter().take(TEXT_BOXES) {
                    if b.is_null() {
                        continue;
                    }
                    let bad = match b.as_object() {
                        None => true,
                        Some(bo) => bo.get("text").is_some_and(|x| !x.is_null() && !x.is_string() && !x.is_number()),
                    };
                    if bad {
                        out.push(reason("bad-shape", &format!("{at_}.text.{}", k.chars().take(40).collect::<String>()), None));
                    }
                }
            }
        }
    }
    for k in ["artSource", "setSymbolSource", "watermarkSource"] {
        if c.get(k).is_some_and(|v| !v.is_null() && !v.is_string()) {
            out.push(reason("bad-shape", &format!("{at_}.{k}"), None));
        }
    }
}

/// JSON text as the browser reads it: a lone half of an emoji (a "\ud83d" escape with no
/// partner) is allowed there, so for this check it reads as a replacement character.
fn mend_surrogates(text: &str) -> std::borrow::Cow<'_, str> {
    if !text.contains("\\u") {
        return text.into();
    }
    let b = text.as_bytes();
    let hex = |i: usize| -> Option<u16> { text.get(i..i + 4).and_then(|h| u16::from_str_radix(h, 16).ok()) };
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    let mut last = 0;
    let mut in_str = false;
    while i < b.len() {
        let c = b[i];
        if !in_str {
            if c == b'"' {
                in_str = true;
            }
            i += 1;
            continue;
        }
        if c == b'"' {
            in_str = false;
            i += 1;
            continue;
        }
        if c != b'\\' {
            i += 1;
            continue;
        }
        if b.get(i + 1) != Some(&b'u') {
            i += 2;
            continue;
        }
        let Some(u) = hex(i + 2) else {
            i += 2;
            continue;
        };
        if (0xd800..0xdc00).contains(&u) {
            // A first half: fine if a second half follows.
            if b.get(i + 6) == Some(&b'\\') && b.get(i + 7) == Some(&b'u') && hex(i + 8).is_some_and(|l| (0xdc00..0xe000).contains(&l)) {
                i += 12;
                continue;
            }
        } else if !(0xdc00..0xe000).contains(&u) {
            i += 6;
            continue;
        }
        out.push_str(&text[last..i]);
        out.push_str("\\ufffd");
        i += 6;
        last = i;
    }
    if last == 0 {
        return text.into();
    }
    out.push_str(&text[last..]);
    out.into()
}

/// Checks a card's saved text. Returns the reasons it fails (empty when it may be used).
pub fn check_card_text(text: &str, at_: &str) -> Vec<Reason> {
    if text.encode_utf16().count() > CARD_TEXT {
        return vec![reason("too-big", at_, None)];
    }
    let t = text.strip_prefix('\u{feff}').unwrap_or(text);
    let obj: Value = match serde_json::from_str(&mend_surrogates(t)) {
        Ok(v) => v,
        Err(e) if e.to_string().contains("recursion limit") => return vec![reason("too-deep", at_, None)],
        Err(_) => return vec![reason("not-json", at_, None)],
    };
    let mut out = Vec::new();
    check_card_shape(&obj, at_, &mut out);
    walk(&obj, at_, &mut out, Ctx::default());
    out
}
/// Same, for card bytes read from a file (not UTF-8 = can't be read).
pub fn check_card_bytes(bytes: &[u8], at_: &str) -> Vec<Reason> {
    match std::str::from_utf8(bytes) {
        Ok(t) => check_card_text(t, at_),
        Err(_) => vec![reason("not-json", at_, Some("not text"))],
    }
}

// ------------------------------------------------------------------ settings
fn token(v: &str) -> bool {
    v.encode_utf16().count() <= 256 && !v.contains(['<', '>', '"', '\'', '`'])
}
fn json_of(v: &str) -> Option<Value> {
    serde_json::from_str::<Value>(&mend_surrogates(v)).ok().filter(|o| o.is_object() || o.is_array())
}
static HTTP_OR_PATH: LazyLock<Regex> = LazyLock::new(|| re(r#"(?i)^(https?://|/|\.{0,2}/|[\w-]+/)[^\s<>"'`]*$"#));
static RASTER: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^data:image/(png|jpe?g|gif|webp|svg\+xml)[;,]"));
fn http_or_path(v: &str) -> bool {
    v.len() <= 4096 && (v.is_empty() || HTTP_OR_PATH.is_match(v.trim()) || RASTER.is_match(v))
}
/// The settings the new app picks up, each with the kind of value it must have (guard.js
/// SAFE_SETTINGS). Any other key is kept as data but never applied.
fn safe_setting(key: &str, v: &str) -> Option<bool> {
    let list = || json_of(v).is_some_and(|o| o.is_array());
    let any = || json_of(v).is_some();
    Some(match key {
        "sf-decks" | "sf-favorites" | "sf-favorite-frames" => list(),
        "sf-sets" | "sf-exports" | "sf-card-meta" | "sf-dash-prefs" => any(),
        "defaultCollector" => token(v) || any(),
        "lockSetSymbolURL" => http_or_path(v),
        "sf-deck-frame" | "sf-section" | "sf-lib-sort" | "autoFrame" | "autoFit" | "autoLoadFrameVersion" | "autoframe-always-nyx" | "enableCollectorInfo" | "enableImportCollectorInfo" | "enableNewCollectorStyle" | "high-res" | "lockSetSymbolCode" | "preserveArtPosition" | "set-symbol-source" => token(v),
        _ => return None,
    })
}

/// Checks one setting (a localStorage key and value).
pub fn check_setting(key: &str, value: &str) -> Vec<Reason> {
    let at_ = format!("setting {}", key.chars().take(60).collect::<String>());
    if key.encode_utf16().count() > SETTING_KEY {
        return vec![reason("bad-setting", &at_, Some("name"))];
    }
    if BAD_KEYS.contains(&key) {
        return vec![reason("bad-key", &at_, None)];
    }
    let mut out = Vec::new();
    check_string(key, &at_, &mut out, Ctx::default());
    if value.encode_utf16().count() > SETTING {
        out.push(reason("too-big", &at_, None));
        return out;
    }
    if safe_setting(key, value) == Some(false) {
        out.push(reason("bad-setting", &at_, None));
    }
    let parsed = if value.len() > 1 && (value.starts_with('{') || value.starts_with('[')) { json_of(value) } else { None };
    match parsed {
        Some(Value::Array(items)) if key == "sf-pending-writes" => {
            for (i, o) in items.iter().take(10000).enumerate() {
                let json = o.get("json").and_then(|j| j.as_str()).or_else(|| o.get("value").and_then(|v| v.get("json")).and_then(|j| j.as_str()));
                if let Some(j) = json {
                    out.extend(check_card_text(j, &format!("{at_}[{i}]")));
                }
                let mut rest = o.clone();
                if let Some(m) = rest.as_object_mut() {
                    m.remove("json");
                    if let Some(Value::Object(vm)) = m.get_mut("value") {
                        vm.remove("json");
                    }
                }
                walk(&rest, &at_, &mut out, Ctx::default());
            }
        }
        Some(p) => walk(&p, &at_, &mut out, Ctx::default()),
        None => check_string(value, &at_, &mut out, Ctx::default()),
    }
    out
}

/// Checks a record from the old app's browser databases before it is written here.
/// Fonts (spellforge-fonts) may hold font files; templates hold a card (object or text).
pub fn check_db_record(db: &str, store: &str, rec: &Value) -> Vec<Reason> {
    let at_ = format!("{db}/{store}");
    let font = db == "spellforge-fonts";
    let mut out = Vec::new();
    if db == "spellforge-studio" && store == "templates" {
        if let Some(card) = rec.get("card").filter(|c| !c.is_null()) {
            match card {
                Value::String(t) => out.extend(check_card_text(t, &format!("{at_} card"))),
                _ => {
                    check_card_shape(card, &format!("{at_} card"), &mut out);
                    walk(card, &format!("{at_} card"), &mut out, Ctx::default());
                }
            }
            let mut rest: Map<String, Value> = rec.as_object().cloned().unwrap_or_default();
            rest.remove("card");
            walk(&Value::Object(rest), &at_, &mut out, Ctx::default());
            return out;
        }
    }
    walk(rec, &at_, &mut out, Ctx { font });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same cases guard.js is tested with (migrate/test/guard.test.js): both must agree.
    #[test]
    fn shared_corpus_gets_the_same_answers_as_guard_js() {
        let corpus: Value = serde_json::from_str(include_str!("../../migrate/test/fixtures/guard-corpus.json")).unwrap();
        let mut wrong = Vec::new();
        let cases = corpus["cases"].as_array().unwrap();
        assert!(cases.len() > 40);
        for c in cases {
            let text = c["text"].as_str().unwrap();
            let r = if c["kind"] == "card" { check_card_text(text, "card") } else { check_setting(c["key"].as_str().unwrap(), text) };
            if r.is_empty() != c["ok"].as_bool().unwrap() {
                wrong.push(format!("{}: {:?}", c["name"], r));
            }
        }
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    #[test]
    fn signatures() {
        assert_eq!(picture_kind(&[0x89, b'P', b'N', b'G', 13, 10]), Some("png"));
        assert_eq!(picture_kind(b"<html>"), None);
        assert_eq!(font_kind(&[0, 1, 0, 0]), Some("ttf"));
        assert_eq!(font_kind(b"<svg"), None);
        assert_eq!(b64_head(b"iVBORw0KGgo=", 0, 4), vec![0x89, b'P', b'N', b'G']);
    }

    #[test]
    fn records_from_the_old_browser_storage() {
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8Dwn4GBgYGJAQoAACMDAf+3cMQAAAAASUVORK5CYII=";
        let ok = serde_json::json!({ "id": "s1", "name": "Shadow Showcase", "frame": png, "thumb": png });
        assert!(check_db_record("spellforge-frames", "styles", &ok).is_empty());
        let fake = serde_json::json!({ "id": "s2", "name": "x", "frame": "data:image/png;base64,PHNjcmlwdD4=" });
        assert!(!check_db_record("spellforge-frames", "styles", &fake).is_empty());
        let font = serde_json::json!({ "id": "f", "faces": [{ "data": "data:font/ttf;base64,AAEAAAALAIAAAwAwT1MvMg==" }] });
        assert!(check_db_record("spellforge-fonts", "fonts", &font).is_empty());
        let bad_font = serde_json::json!({ "id": "f", "faces": [{ "data": "data:font/ttf;base64,PHN2Zz4=" }] });
        assert!(!check_db_record("spellforge-fonts", "fonts", &bad_font).is_empty());
        let tpl = serde_json::json!({ "id": "t", "name": "<img src=x onerror=alert(1)>", "card": { "frames": [] } });
        assert!(!check_db_record("spellforge-studio", "templates", &tpl).is_empty());
        assert!(!describe(&check_db_record("spellforge-studio", "templates", &tpl)).is_empty());
    }

    #[test]
    fn half_an_emoji_is_still_a_card() {
        assert!(check_card_text(r#"{"frames":[],"text":{"t":{"text":"Shadow \ud83d"}}}"#, "c").is_empty());
        assert!(check_card_text(r#"{"frames":[],"text":{"t":{"text":"ok 😀 \\ud83d"}}}"#, "c").is_empty());
    }
}

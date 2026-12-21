//! Card checks that report problems without changing anything: missing frame list, layers
//! without images, broken `data:` URLs, art and frames on remote links, image paths that are not
//! available locally. Also lists every image a card refers to.

use crate::js;
use crate::jsre::Regex;
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
    Info,
}

impl Severity {
    pub fn as_str(&self) -> &'static str {
        match self {
            Severity::Error => "error",
            Severity::Warning => "warning",
            Severity::Info => "info",
        }
    }
}

/// One problem: where it is (a JS-style path such as `frames[2].masks[0].src`), what kind.
#[derive(Debug, Clone, PartialEq)]
pub struct Problem {
    pub severity: Severity,
    pub code: &'static str,
    pub path: String,
    pub message: String,
}

impl Problem {
    pub fn to_value(&self) -> Value {
        json!({ "severity": self.severity.as_str(), "code": self.code, "path": self.path, "message": self.message })
    }
}

/// What kind of address an image field holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RefKind {
    /// A built-in asset path ("/img/...", "/fonts/...", "/sfx/..."), after normalizing.
    Asset,
    /// The transparent placeholder or an empty field (nothing to load).
    Blank,
    Data,
    Blob,
    Remote,
    /// Something else (a relative path that is not an asset, an unknown scheme).
    Other,
}

impl RefKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            RefKind::Asset => "asset",
            RefKind::Blank => "blank",
            RefKind::Data => "data",
            RefKind::Blob => "blob",
            RefKind::Remote => "remote",
            RefKind::Other => "other",
        }
    }
}

/// One image a card refers to.
#[derive(Debug, Clone, PartialEq)]
pub struct ImageRef {
    pub path: String,
    pub src: String,
    pub normalized: String,
    pub kind: RefKind,
    /// True when an old absolute app address was rewritten to an asset path.
    pub legacy: bool,
}

impl ImageRef {
    pub fn to_value(&self) -> Value {
        // A data URL is shortened in the listing: the caller has the card.
        let short = |s: &str| if s.starts_with("data:") { format!("{}…", s.chars().take(30).collect::<String>()) } else { s.to_string() };
        json!({ "path": self.path, "src": short(&self.src), "normalized": short(&self.normalized), "kind": self.kind.as_str(), "legacy": self.legacy })
    }
}

// ------------------------------------------------------------------------------- path normalizing

fn own_host(host: &str, extra: &[String]) -> bool {
    let h = host.to_ascii_lowercase();
    let port_ok = |base: &str| h == base || (h.starts_with(&format!("{base}:")) && h[base.len() + 1..].bytes().all(|b| b.is_ascii_digit()) && h.len() > base.len() + 1);
    h == "app"
        || h == "drazzurr.github.io"
        || matches!(h.as_str(), "cardconjurer.com" | "www.cardconjurer.com" | "cardconjurer.app" | "www.cardconjurer.app")
        || h == "card-conjurer.storage.googleapis.com"
        || port_ok("localhost")
        || port_ok("127.0.0.1")
        || extra.iter().any(|e| e.eq_ignore_ascii_case(host))
}

fn re(cell: &'static OnceLock<Regex>, pat: &str, flags: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pat, flags))
}

fn remap_missing(p: String) -> String {
    static A: OnceLock<Regex> = OnceLock::new();
    static B: OnceLock<Regex> = OnceLock::new();
    if !p.starts_with("/img/frames/") {
        return p;
    }
    let p = re(&A, r"\/borderless\/m15GenericShowcaseFrameV\.png$", "").replace(&p, "/borderless/m15GenericShowcaseFrameA.png");
    re(&B, r"\/innerCrowns\/new\/fullart\/([a-z]+)\.png$", "").replace(&p, "/innerCrowns/new/nyx/$1.png")
}

/// The canonical form of an image address, as engine/assets.js normalizePath gives it (without
/// the browser's own host, which callers pass in `own_hosts`).
pub fn normalize_path(path: &str, own_hosts: &[String]) -> String {
    static ABS: OnceLock<Regex> = OnceLock::new();
    static UP1: OnceLock<Regex> = OnceLock::new();
    static UP2: OnceLock<Regex> = OnceLock::new();
    static URL: OnceLock<Regex> = OnceLock::new();
    static HIT: OnceLock<Regex> = OnceLock::new();
    static REL: OnceLock<Regex> = OnceLock::new();
    static QUERY: OnceLock<Regex> = OnceLock::new();
    let mut p = js::trim(path).to_string();
    if p.is_empty() {
        return String::new();
    }
    let lower = p.to_ascii_lowercase();
    if lower.starts_with("data:") || lower.starts_with("blob:") {
        return p;
    }
    if p.starts_with("//") {
        p = format!("https:{p}");
    }
    if re(&ABS, r"^[a-z][a-z0-9+.-]*:", "i").test(&p) {
        for r in [
            re(&UP1, r"^https?:\/\/raw\.githubusercontent\.com\/[^/]+\/cardconjurer\/[^/]+\/((?:img|fonts)\/.*)$", "i"),
            re(&UP2, r"^https?:\/\/cdn\.jsdelivr\.net\/gh\/[^/]+\/cardconjurer@[^/]+\/((?:img|fonts)\/.*)$", "i"),
        ] {
            if let Some(m) = r.exec(&p) {
                return remap_missing(format!("/{}", m.str(1)));
            }
        }
        let Some(m) = re(&URL, r"^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(\/[^?#]*)?", "i").exec(&p) else {
            return p;
        };
        let scheme = m.str(1).to_ascii_lowercase();
        let host = m.str(2);
        let pathname = m.str(3);
        if !(scheme == "cc" || own_host(&host, own_hosts)) {
            return p;
        }
        let whole: Vec<char> = p.chars().collect();
        let rest: String = whole[m.str(0).chars().count() - pathname.chars().count()..].iter().collect();
        let Some(hit) = re(&HIT, r"\/(img|fonts|sfx)\/[^]*$", "").exec(&rest) else {
            return if scheme == "cc" {
                if rest.is_empty() {
                    "/".into()
                } else {
                    rest
                }
            } else {
                p
            };
        };
        return remap_missing(re(&QUERY, r"[?#].*$", "").replace(&hit.str(0), ""));
    }
    if let Some(m) = re(&REL, r"^(?:\.{1,2}\/)*((?:img|fonts|sfx)\/.*)$", "").exec(&p) {
        return remap_missing(format!("/{}", m.str(1)));
    }
    if p.starts_with('/') {
        return remap_missing(p);
    }
    p
}

/// Kind of an address after normalizing.
pub fn ref_kind(normalized: &str) -> RefKind {
    let l = normalized.to_ascii_lowercase();
    if normalized.is_empty() || normalized == "/img/blank.png" || normalized.ends_with("/img/blank.png") {
        RefKind::Blank
    } else if l.starts_with("data:") {
        RefKind::Data
    } else if l.starts_with("blob:") {
        RefKind::Blob
    } else if l.starts_with("http:") || l.starts_with("https:") {
        RefKind::Remote
    } else if normalized.starts_with("/img/") || normalized.starts_with("/fonts/") || normalized.starts_with("/sfx/") {
        RefKind::Asset
    } else {
        RefKind::Other
    }
}

// ------------------------------------------------------------------------------- data URLs

/// Why a data URL cannot be decoded, or None when it is well formed.
pub fn data_url_problem(url: &str) -> Option<String> {
    let body = &url[5..];
    let Some(comma) = body.find(',') else {
        return Some("data URL has no comma (no data part)".into());
    };
    let meta = &body[..comma];
    let data = &body[comma + 1..];
    let base64 = meta.split(';').skip(1).any(|p| js::trim(p).eq_ignore_ascii_case("base64"));
    if data.is_empty() {
        return Some("data URL is empty".into());
    }
    if base64 {
        // Forgiving-base64: ASCII whitespace ignored, up to two '=' at the end.
        let mut s: Vec<u8> = data.bytes().filter(|b| !matches!(b, b' ' | b'\t' | b'\n' | b'\x0C' | b'\r')).collect();
        // Percent-encoded characters are decoded before base64 decoding.
        if s.contains(&b'%') {
            s = percent_decode(&s);
        }
        if s.len().is_multiple_of(4) {
            if s.ends_with(b"==") {
                s.truncate(s.len() - 2);
            } else if s.ends_with(b"=") {
                s.truncate(s.len() - 1);
            }
        }
        if s.len() % 4 == 1 {
            return Some("base64 data has a wrong length (the file was cut off)".into());
        }
        if let Some(bad) = s.iter().find(|b| !(b.is_ascii_alphanumeric() || **b == b'+' || **b == b'/')) {
            return Some(format!("base64 data holds an invalid character {:?}", *bad as char));
        }
    }
    None
}

fn percent_decode(s: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        if s[i] == b'%' && i + 2 < s.len() {
            let h = std::str::from_utf8(&s[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok());
            if let Some(b) = h {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(s[i]);
        i += 1;
    }
    out
}

/// The media type of a data URL ("" when none is given).
pub fn data_url_type(url: &str) -> String {
    let body = &url[5..];
    let meta = body.split(',').next().unwrap_or("");
    js::trim(meta.split(';').next().unwrap_or("")).to_ascii_lowercase()
}

// ------------------------------------------------------------------------------- references

fn push_ref(out: &mut Vec<ImageRef>, path: String, v: Option<&Value>, own_hosts: &[String]) {
    let Some(Value::String(src)) = v else { return };
    let normalized = normalize_path(src, own_hosts);
    let kind = ref_kind(&normalized);
    let legacy = kind == RefKind::Asset && !js::trim(src).starts_with('/');
    out.push(ImageRef { path, src: src.clone(), normalized, kind, legacy });
}

/// Every image a card names: art, set symbol, watermark, frame layers and their masks, and the
/// same for the other face of a two-sided card (paths start with `sfDFC.other.`).
pub fn image_refs(card: &Value, own_hosts: &[String]) -> Vec<ImageRef> {
    let mut out = Vec::new();
    if let Value::Object(m) = card {
        collect_refs(m, "", &mut out, own_hosts, Some(0));
    }
    out
}

/// `depth`: None = this face only; Some(n) = with the other face (up to 4 levels).
fn collect_refs(m: &Map<String, Value>, prefix: &str, out: &mut Vec<ImageRef>, own_hosts: &[String], depth: Option<usize>) {
    for k in ["artSource", "setSymbolSource", "watermarkSource"] {
        push_ref(out, format!("{prefix}{k}"), m.get(k), own_hosts);
    }
    if let Some(Value::Array(frames)) = m.get("frames") {
        for (i, layer) in frames.iter().enumerate() {
            let Value::Object(l) = layer else { continue };
            push_ref(out, format!("{prefix}frames[{i}].src"), l.get("src"), own_hosts);
            if let Some(Value::Array(masks)) = l.get("masks") {
                for (j, mask) in masks.iter().enumerate() {
                    if let Value::Object(mm) = mask {
                        push_ref(out, format!("{prefix}frames[{i}].masks[{j}].src"), mm.get("src"), own_hosts);
                    }
                }
            }
        }
    }
    if let Some(d) = depth.filter(|d| *d < 4) {
        if let Some(Value::Object(other)) = m.get("sfDFC").and_then(|x| x.get("other")) {
            collect_refs(other, &format!("{prefix}sfDFC.other."), out, own_hosts, Some(d + 1));
        }
    }
}

/// Options of [`validate`].
#[derive(Debug, Clone, Default)]
pub struct ValidateOptions {
    /// Hosts whose /img/ addresses are the app's own (the browser's host).
    pub own_hosts: Vec<String>,
    /// When given, asset paths that are not in this set are reported as missing.
    pub available: Option<HashSet<String>>,
}

/// Problems of a card. Nothing is changed.
pub fn validate(card: &Value, o: &ValidateOptions) -> Vec<Problem> {
    let mut out = Vec::new();
    let p = |severity, code, path: &str, message: String| Problem { severity, code, path: path.to_string(), message };
    let Value::Object(m) = card else {
        out.push(p(Severity::Error, "not-a-card", "", "the card is not a JSON object".into()));
        return out;
    };
    validate_card(m, "", o, &mut out, 0);
    out
}

fn validate_card(m: &Map<String, Value>, prefix: &str, o: &ValidateOptions, out: &mut Vec<Problem>, depth: usize) {
    let mut add = |severity, code, path: String, message: String| out.push(Problem { severity, code, path, message });
    match m.get("frames") {
        None => add(Severity::Error, "missing-frames", format!("{prefix}frames"), "the card has no frames list".into()),
        Some(Value::Array(frames)) => {
            for (i, layer) in frames.iter().enumerate() {
                let at = format!("{prefix}frames[{i}]");
                let Value::Object(l) = layer else {
                    add(Severity::Error, "bad-layer", at, "frame layer is not an object".into());
                    continue;
                };
                match l.get("src") {
                    Some(Value::String(s)) if !js::trim(s).is_empty() => {}
                    _ => add(Severity::Warning, "missing-layer-image", format!("{at}.src"), "frame layer has no image".into()),
                }
                match l.get("masks") {
                    Some(Value::Array(masks)) => {
                        for (j, mask) in masks.iter().enumerate() {
                            let ok = matches!(mask.get("src"), Some(Value::String(s)) if !js::trim(s).is_empty());
                            if !ok {
                                add(Severity::Warning, "missing-mask-image", format!("{at}.masks[{j}].src"), "mask has no image".into());
                            }
                        }
                    }
                    None => add(Severity::Info, "missing-masks", format!("{at}.masks"), "frame layer has no masks list (drawn unmasked)".into()),
                    Some(_) => add(Severity::Warning, "bad-masks", format!("{at}.masks"), "masks is not a list (drawn unmasked)".into()),
                }
            }
        }
        Some(_) => add(Severity::Error, "bad-frames", format!("{prefix}frames"), "frames is not a list".into()),
    }
    match m.get("text") {
        None | Some(Value::Object(_)) => {}
        Some(_) => add(Severity::Warning, "bad-text", format!("{prefix}text"), "text is not an object (no text is drawn)".into()),
    }
    for k in ["width", "height"] {
        if let Some(v) = m.get(k) {
            let n = crate::card::to_number(v);
            if !matches!(n, Some(x) if x > 0.0) {
                add(Severity::Warning, "bad-size", format!("{prefix}{k}"), format!("{k} is not a positive number (the default is used)"));
            }
        }
    }
    let mut refs = Vec::new();
    collect_refs(m, prefix, &mut refs, &o.own_hosts, None); // this face only
    for r in refs {
        match r.kind {
            RefKind::Data => {
                if let Some(why) = data_url_problem(js::trim(&r.src)) {
                    add(Severity::Error, "broken-data-url", r.path.clone(), why);
                } else {
                    let t = data_url_type(js::trim(&r.src));
                    if !t.starts_with("image/") && !t.is_empty() && t != "application/octet-stream" {
                        add(Severity::Warning, "data-url-type", r.path.clone(), format!("data URL is not an image ({t})"));
                    }
                }
            }
            RefKind::Remote => add(Severity::Warning, "remote-image", r.path.clone(), format!("image is a remote link ({}); it needs the internet and may disappear", host_of(&r.normalized))),
            RefKind::Blob => add(Severity::Error, "blob-url", r.path.clone(), "image is a blob: address, which only lived in the page that made it".into()),
            RefKind::Other => add(Severity::Warning, "unknown-image-path", r.path.clone(), "image path is not an app asset, data URL or web address".into()),
            RefKind::Asset => {
                if r.legacy {
                    add(Severity::Info, "legacy-asset-url", r.path.clone(), format!("old app address, read as {}", r.normalized));
                }
                if let Some(av) = &o.available {
                    if !av.contains(&r.normalized) {
                        add(Severity::Warning, "missing-asset", r.path.clone(), format!("{} is not in the downloaded assets", r.normalized));
                    }
                }
            }
            RefKind::Blank => {}
        }
    }
    if depth < 4 {
        if let Some(Value::Object(other)) = m.get("sfDFC").and_then(|d| d.get("other")) {
            validate_card(other, &format!("{prefix}sfDFC.other."), o, out, depth + 1);
        }
    }
}

fn host_of(url: &str) -> String {
    let after = url.split("://").nth(1).unwrap_or(url);
    after.split(['/', '?', '#']).next().unwrap_or("").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_like_assets_js() {
        let n = |s| normalize_path(s, &[]);
        assert_eq!(n("img/frames/a.png"), "/img/frames/a.png");
        assert_eq!(n("../../img/x.png"), "/img/x.png");
        assert_eq!(n("cc://app/img/x.png?v=2"), "/img/x.png");
        assert_eq!(n("https://drazzurr.github.io/spellforge-phone/img/a.svg"), "/img/a.svg");
        assert_eq!(n("https://raw.githubusercontent.com/x/cardconjurer/main/img/b.png"), "/img/b.png");
        assert_eq!(n("https://example.com/img/a.png"), "https://example.com/img/a.png");
        assert_eq!(n("//cardconjurer.com/img/c.png"), "/img/c.png");
        assert_eq!(n("https://localhost:8080/fonts/f.ttf"), "/fonts/f.ttf");
        assert_eq!(n("/img/frames/m15/borderless/m15GenericShowcaseFrameV.png"), "/img/frames/m15/borderless/m15GenericShowcaseFrameA.png");
        assert_eq!(n("/img/frames/m15/innerCrowns/new/fullart/w.png"), "/img/frames/m15/innerCrowns/new/nyx/w.png");
        assert_eq!(n("cc://app"), "/");
        assert_eq!(n("data:image/png;base64,AA"), "data:image/png;base64,AA");
        assert_eq!(normalize_path("https://my.host/img/a.png", &["my.host".into()]), "/img/a.png");
    }

    #[test]
    fn data_urls() {
        assert!(data_url_problem("data:image/png;base64,iVBORw0KGgo=").is_none());
        assert!(data_url_problem("data:image/png;base64,iVBORw0KGgo").is_none());
        assert!(data_url_problem("data:image/png;base64,iVBOR").is_some()); // length 5 mod 4 = 1
        assert!(data_url_problem("data:image/png;base64").is_some());
        assert!(data_url_problem("data:image/png;base64,").is_some());
        assert!(data_url_problem("data:image/png;base64,ab*d").is_some());
        assert!(data_url_problem("data:image/svg+xml,<svg/>").is_none());
        assert!(data_url_problem("data:image/png;base64,iVBORw%3D%3D").is_none());
    }

    #[test]
    fn reports_without_changing() {
        let card: Value = serde_json::from_str(
            r#"{"artSource":"https://i.imgur.com/x.png","setSymbolSource":"data:image/png;base64,abc*","watermarkSource":"/img/blank.png",
                "frames":[{"name":"a","src":"/img/frames/a.png","masks":[{"src":"cc://app/img/m.png"}]},{"name":"b"},5],
                "sfDFC":{"other":{"artSource":"blob:https://x/1"}}}"#,
        )
        .unwrap();
        let before = card.clone();
        let mut av = HashSet::new();
        av.insert("/img/frames/a.png".to_string());
        let probs = validate(&card, &ValidateOptions { available: Some(av), ..Default::default() });
        assert_eq!(card, before);
        let codes: Vec<&str> = probs.iter().map(|p| p.code).collect();
        for c in ["remote-image", "broken-data-url", "missing-layer-image", "missing-masks", "bad-layer", "legacy-asset-url", "missing-asset", "missing-frames", "blob-url"] {
            assert!(codes.contains(&c), "{c} in {codes:?}");
        }
        let blob = probs.iter().find(|p| p.code == "blob-url").unwrap();
        assert_eq!(blob.path, "sfDFC.other.artSource");
        assert_eq!(validate(&Value::Null, &ValidateOptions::default())[0].code, "not-a-card");
        let refs = image_refs(&card, &[]);
        assert_eq!(refs.len(), 6);
        assert_eq!(refs[4].path, "frames[0].masks[0].src");
        assert!(refs[4].legacy);
    }
}

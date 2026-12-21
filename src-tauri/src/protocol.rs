//! The app's private cc:// protocol (port of src/main/protocol.js and the IPC handlers in
//! src/main/main.js).
//!
//!   /creator/           the new editor's page (editor_page.rs); with the hidden legacy
//!                       setting, Card Conjurer's own page with Spellforge's scripts injected
//!   /...                Card Conjurer's files (images, fonts, frame packs) from the local copy
//!                       (its own files are never changed)
//!   /__spellforge/...   Spellforge's own scripts and styles (built into the app)
//!   /__setup/...        first-run setup page
//!   /sfx/...            extra assets, downloaded once and cached
//!   /__host/<name>      the page's host calls (window.spellforgeHost, see host.js)

use crate::{cc_dir, AppState, Paths};
use base64::Engine;
use include_dir::{include_dir, Dir};
use serde_json::{json, Value};
use std::borrow::Cow;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tauri::http::{Request, Response};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

static UI: Dir = include_dir!("$CARGO_MANIFEST_DIR/../src/ui");
static INJECT: Dir = include_dir!("$CARGO_MANIFEST_DIR/../src/inject");
static PRESETS: Dir = include_dir!("$CARGO_MANIFEST_DIR/../src/presets");
static SETUP: Dir = include_dir!("$CARGO_MANIFEST_DIR/../src/setup");
static JSZIP: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../node_modules/jszip/dist/jszip.min.js"));
static IMPORT_HTML: &str = include_str!("import.html");
static COPYING_HTML: &str = include_str!("copying.html");
static EXTRAS_JSON: &str = include_str!("../extras.json");
static EXTRAS: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(EXTRAS_JSON).unwrap());
static RE_HTML: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)<html[\s>]").unwrap());
static RE_CREATOR: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)^/?creator(/|/index\.html)?$").unwrap());
static RE_HEAD: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)<head[^>]*>").unwrap());
static RE_JSZIP: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"https://cdnjs\.cloudflare\.com/ajax/libs/jszip/[^/]+/jszip(\.min)?\.js").unwrap());
static RE_SVG: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)<svg[\s>]").unwrap());
/// A version stamp for the files built into the app (they only change with the app).
static BUILD_TAG: LazyLock<String> = LazyLock::new(|| format!("\"b-{}-{}\"", env!("CARGO_PKG_VERSION"), std::process::id()));
/// Card files the user picked in a file dialog this session: the only places save-card may write
/// without asking again.
static PICKED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

const INJECT_HEAD: &str = r#"<script src="/__spellforge/bridge-early.js"></script>"#;
const INJECT_BODY: &str = r#"<link rel="stylesheet" href="/__spellforge/bridge.css"><script defer src="/__spellforge/bridge.js"></script>"#;

type Res = Response<Cow<'static, [u8]>>;

fn respond(status: u16, ctype: &str, body: impl Into<Cow<'static, [u8]>>) -> Res {
    Response::builder()
        .status(status)
        .header("content-type", ctype)
        .header("access-control-allow-origin", "*")
        .header("cache-control", "no-cache")
        .body(body.into())
        .unwrap()
}
/// For a host call that panicked: the page gets an error instead of waiting forever.
pub fn failed() -> Res {
    text(500, "Spellforge hit an internal error. Details are in Help > Open Log Folder.")
}
/// Files that may be cached: the browser asks again with If-None-Match and gets 304 when the
/// file is the same, so the file isn't read or sent again.
fn cached(status: u16, ctype: &str, etag: &str, body: impl Into<Cow<'static, [u8]>>) -> Res {
    Response::builder()
        .status(status)
        .header("content-type", ctype)
        .header("cache-control", "no-cache")
        .header("etag", etag)
        .body(body.into())
        .unwrap()
}
fn not_modified(etag: &str) -> Res {
    Response::builder().status(304).header("etag", etag).header("cache-control", "no-cache").body(Cow::Borrowed(&[][..])).unwrap()
}
fn file_etag(meta: &fs::Metadata) -> String {
    let m = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis()).unwrap_or(0);
    format!("\"f-{}-{m}\"", meta.len())
}
fn text(status: u16, s: impl Into<String>) -> Res {
    respond(status, "text/plain; charset=utf-8", s.into().into_bytes())
}
fn json_res(v: &Value) -> Res {
    respond(200, "application/json; charset=utf-8", serde_json::to_vec(v).unwrap())
}
fn mime_of(path: &str) -> String {
    let m = mime_guess::from_path(path).first_or_octet_stream();
    let s = m.essence_str();
    if s.starts_with("text/") || s == "application/javascript" || s == "application/json" {
        format!("{s}; charset=utf-8")
    } else {
        s.to_string()
    }
}

pub fn handle(app: &AppHandle, req: Request<Vec<u8>>) -> Res {
    let uri = req.uri().clone();
    let path = percent_encoding::percent_decode_str(uri.path()).decode_utf8_lossy().into_owned();
    let query = uri.query().unwrap_or("").to_string();
    let state = app.state::<AppState>();

    let if_none_match = req.headers().get("if-none-match").and_then(|v| v.to_str().ok()).map(String::from);
    if let Some(name) = path.strip_prefix("/__host/") {
        // Only this app's own pages may call the host, and only with POST.
        if req.method() != tauri::http::Method::POST {
            return text(405, "Method not allowed");
        }
        let from = req.headers().get("origin").and_then(|v| v.to_str().ok()).unwrap_or("");
        if !own_origin(from) {
            crate::log(&state.paths, &format!("host {name} refused from origin {from:?}"));
            return text(403, "Forbidden");
        }
        return match host(app, name, &query, req.body()) {
            Ok(v) => json_res(&v),
            Err(e) => {
                crate::log(&state.paths, &format!("host {name} failed: {e}"));
                text(500, e)
            }
        };
    }
    if let Some(rel) = path.strip_prefix("/sfx/") {
        return extra_file(rel, &state.paths);
    }
    if path == "/__spellforge/cc-fonts.css" {
        let css = cc_dir(&state.paths).map(|d| cc_fonts_css(&d)).unwrap_or_default();
        return respond(200, "text/css; charset=utf-8", css.into_bytes());
    }
    if let Some(name) = path.strip_prefix("/__spellforge/") {
        if name == "import.html" {
            return respond(200, "text/html; charset=utf-8", IMPORT_HTML.as_bytes());
        }
        if name == "copying.html" {
            return respond(200, "text/html; charset=utf-8", COPYING_HTML.as_bytes());
        }
        if name == crate::editor_page::CC_CREATOR_PAGE {
            // Card Conjurer's own creator page as it is, for the new editor's frame catalog.
            let Some(root) = cc_dir(&state.paths) else { return text(404, "Not found") };
            return match fs::read(root.join("creator").join("index.html")) {
                Ok(bytes) => respond(200, "text/html; charset=utf-8", bytes),
                Err(_) => text(404, "Not found"),
            };
        }
        let tag = BUILD_TAG.as_str();
        if let Some((bytes, ctype)) = crate::editor_page::bundled(name) {
            if if_none_match.as_deref() == Some(tag) {
                return not_modified(tag);
            }
            return cached(200, &ctype, tag, bytes);
        }
        if if_none_match.as_deref() == Some(tag) && (name == "vendor/jszip.min.js" || [&INJECT, &UI, &PRESETS].iter().any(|d| d.get_file(name).is_some())) {
            return not_modified(tag);
        }
        if name == "vendor/jszip.min.js" {
            return cached(200, "application/javascript; charset=utf-8", tag, JSZIP);
        }
        for dir in [&INJECT, &UI, &PRESETS] {
            if let Some(f) = dir.get_file(name) {
                return cached(200, &mime_of(name), tag, f.contents());
            }
        }
        return text(404, "Not found");
    }
    if let Some(name) = path.strip_prefix("/__setup/") {
        return match SETUP.get_file(name) {
            Some(f) => respond(200, &mime_of(name), f.contents()),
            None => text(404, "Not found"),
        };
    }

    // Card Conjurer's own files.
    let Some(root) = cc_dir(&state.paths) else {
        return redirect(&crate::setup_url());
    };
    let rel = path.trim_start_matches('/');
    if !safe_rel(rel) {
        return text(403, "Forbidden");
    }
    let mut file = root.join(rel);
    let mut meta = fs::metadata(&file);
    if meta.as_ref().map(|m| m.is_dir()).unwrap_or(false) {
        file = file.join("index.html");
        meta = fs::metadata(&file);
    }
    let Ok(meta) = meta.and_then(|m| if m.is_file() { Ok(m) } else { Err(std::io::ErrorKind::NotFound.into()) }) else {
        return text(404, "Not found");
    };
    let hx = req.headers().contains_key("hx-request");
    if file.extension().map(|e| e == "html").unwrap_or(false) {
        // Spellforge is the card creator only: other pages of the site lead there.
        if !is_creator_path(&path) && !hx {
            let q = if query.is_empty() { String::new() } else { format!("?{query}") };
            return redirect(&format!("{}{q}", crate::editor_url()));
        }
        if !hx && is_creator_path(&path) && !legacy_editor(&state.paths) {
            return respond(200, "text/html; charset=utf-8", inject_into_html(&new_editor_page(&root)).into_bytes());
        }
        let Ok(mut html) = fs::read_to_string(&file) else { return text(404, "Not found") };
        if hx {
            return respond(200, "text/html; charset=utf-8", html.into_bytes());
        }
        if !RE_HTML.is_match(&html) {
            html = wrap_fragment(&html);
        }
        html = inject_into_html(&html);
        html = offline_cdn(&html);
        return respond(200, "text/html; charset=utf-8", html.into_bytes());
    }
    // Card Conjurer's images, fonts and scripts: only sent again when they changed.
    let etag = file_etag(&meta);
    if if_none_match.as_deref() == Some(etag.as_str()) {
        return not_modified(&etag);
    }
    match fs::read(&file) {
        Ok(bytes) => cached(200, &mime_of(rel), &etag, bytes),
        Err(_) => text(404, "Not found"),
    }
}

/// The page origin of this app. A page loaded from anywhere else is refused.
fn own_origin(origin: &str) -> bool {
    origin == crate::origin() || (cfg!(not(windows)) && (origin.is_empty() || origin == "null" || origin == "cc://localhost"))
}

fn redirect(to: &str) -> Res {
    Response::builder().status(302).header("location", to).body(Cow::Borrowed(&[][..])).unwrap()
}

pub fn is_creator_path(rel: &str) -> bool {
    RE_CREATOR.is_match(rel)
}

/// Card Conjurer's own editor instead of the new one (hidden fallback, off by default):
/// SPELLFORGE_LEGACY_EDITOR=1, or "legacyEditor": true in config.json.
pub fn legacy_editor(p: &Paths) -> bool {
    let env = std::env::var("SPELLFORGE_LEGACY_EDITOR").map(|v| !v.is_empty() && v != "0" && !v.eq_ignore_ascii_case("false")).unwrap_or(false);
    env || crate::read_config(p).get("legacyEditor").and_then(Value::as_bool).unwrap_or(false)
}

/// The creator page for the new editor (editor/ on engine/); see editor_page.rs.
fn new_editor_page(cc_root: &Path) -> String {
    use crate::editor_page as ep;
    let head = UI.get_file("shell-head.html").and_then(|f| f.contents_utf8()).unwrap_or("");
    let tail = UI.get_file("shell-tail.html").and_then(|f| f.contents_utf8()).unwrap_or("");
    let info = crate::ccmanager::read_source_info(cc_root);
    let config = ep::config_script(ep::cc_ref(cc_root, info.as_ref()).as_deref(), &ep::font_css_path(cc_root));
    ep::build_page(head, tail, &config)
}

pub fn wrap_fragment(fragment: &str) -> String {
    let head = UI.get_file("shell-head.html").and_then(|f| f.contents_utf8()).unwrap_or("");
    let tail = UI.get_file("shell-tail.html").and_then(|f| f.contents_utf8()).unwrap_or("");
    format!("{head}{fragment}{tail}")
}

pub fn inject_into_html(html: &str) -> String {
    let mut out = match RE_HEAD.find(html) {
        Some(m) => format!("{}{INJECT_HEAD}{}", &html[..m.end()], &html[m.end()..]),
        None => format!("{INJECT_HEAD}{html}"),
    };
    match out.rfind("</body>") {
        Some(i) => out.insert_str(i, INJECT_BODY),
        None => out.push_str(INJECT_BODY),
    }
    out
}

/// Card Conjurer's one CDN script (JSZip) is served from the bundled copy, so it works offline.
fn offline_cdn(html: &str) -> String {
    RE_JSZIP.replace_all(html, "/__spellforge/vendor/jszip.min.js").into_owned()
}

/// The @font-face rules from Card Conjurer's site stylesheet (the card fonts), with absolute URLs.
fn cc_fonts_css(root: &Path) -> String {
    let re_name = regex::Regex::new(r"^style-(\d+)\.css$").unwrap();
    let Ok(rd) = fs::read_dir(root.join("css")) else { return String::new() };
    let newest = rd
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let n = e.file_name().to_string_lossy().into_owned();
            re_name.captures(&n).and_then(|c| c[1].parse::<u64>().ok()).map(|v| (v, n))
        })
        .max();
    let Some((_, name)) = newest else { return String::new() };
    let css = fs::read_to_string(root.join("css").join(name)).unwrap_or_default();
    let blocks = regex::Regex::new(r"@font-face\s*\{[^}]*\}").unwrap();
    let urls = regex::Regex::new(r#"url\((['"]?)\.\./fonts/"#).unwrap();
    blocks.find_iter(&css).map(|m| urls.replace_all(m.as_str(), "url(${1}/fonts/").into_owned()).collect::<Vec<_>>().join("\n")
}

// ------------------------------------------------------------------ extras (/sfx/<source>/<path>)
fn urls_for(rel: &str) -> Vec<String> {
    let extras = &*EXTRAS;
    let Some((source, file)) = rel.split_once('/') else { return vec![] };
    if !safe_rel(file) || file.split('/').any(|p| p.is_empty()) {
        return vec![];
    }
    let src = &extras["sources"][source];
    if let Some(files) = src.get("files") {
        return files[file].as_array().map(|a| a.iter().filter_map(|u| u.as_str().map(String::from)).collect()).unwrap_or_default();
    }
    let enc: Vec<String> = file.split('/').map(|p| percent_encoding::utf8_percent_encode(p, URI_COMPONENT).to_string()).collect();
    src["mirrors"].as_array().map(|a| a.iter().filter_map(|b| b.as_str().map(|b| format!("{b}{}", enc.join("/")))).collect()).unwrap_or_default()
}

/// What encodeURIComponent leaves alone: A-Z a-z 0-9 - _ . ! ~ * ' ( )
const URI_COMPONENT: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'!').remove(b'~').remove(b'*').remove(b'\'').remove(b'(').remove(b')');

fn sniff(buf: &[u8], rel: &str) -> String {
    if buf.starts_with(&[0x89, 0x50]) {
        return "image/png".into();
    }
    if buf.starts_with(&[0xff, 0xd8]) {
        return "image/jpeg".into();
    }
    mime_of(rel)
}
fn looks_right(buf: &[u8], rel: &str) -> bool {
    if rel.to_lowercase().ends_with(".svg") {
        let head = String::from_utf8_lossy(&buf[..buf.len().min(4096)]);
        return RE_SVG.is_match(&head);
    }
    buf.starts_with(&[0x89, 0x50]) || buf.starts_with(&[0xff, 0xd8])
}

fn extra_file(rel: &str, p: &Paths) -> Res {
    if rel == "catalog.json" {
        return json_res(&EXTRAS["catalog"]);
    }
    let urls = urls_for(rel);
    if urls.is_empty() {
        return text(404, "Not found");
    }
    let parts: Vec<&str> = rel.split('/').collect();
    let mine = parts.iter().fold(p.user_data.join("extras"), |acc, s| acc.join(s));
    // Already downloaded, here or by the old app (read only).
    let old = parts.iter().fold(p.old_user_data.join("extras"), |acc, s| acc.join(s));
    for f in [&mine, &old] {
        if let Ok(buf) = fs::read(f) {
            let t = sniff(&buf, rel);
            return respond(200, &t, buf);
        }
    }
    let mut last = String::from("no mirror answered");
    let client = http();
    for (i, u) in urls.iter().enumerate() {
        match tauri::async_runtime::block_on(async { client.get(u).send().await }) {
            Ok(res) if res.status().is_success() => {
                let Ok(bytes) = tauri::async_runtime::block_on(res.bytes()) else { continue };
                let buf = bytes.to_vec();
                if !looks_right(&buf, rel) {
                    last = "unexpected content".into();
                    continue;
                }
                let _ = crate::library::write_atomic(&mine, &buf);
                let t = sniff(&buf, rel);
                return respond(200, &t, buf);
            }
            Ok(res) => {
                last = format!("HTTP {}", res.status().as_u16());
                if res.status().as_u16() == 404 && i == urls.len() - 1 {
                    return text(404, "Not found");
                }
            }
            Err(e) => last = e.to_string(),
        }
    }
    text(504, format!("Offline and not downloaded yet: {rel} ({last})"))
}

/// One shared HTTP client (connection reuse across the many small extra files).
pub fn http() -> reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| reqwest::Client::builder().user_agent("spellforge-desktop").build().unwrap_or_default()).clone()
}

/// A relative path that stays inside its folder on every OS (no "..", drive letters or
/// backslash tricks).
fn safe_rel(rel: &str) -> bool {
    !rel.contains(':') && !rel.contains('\\') && !rel.contains('\0') && rel.split('/').all(|p| p != ".." && p != ".")
}

// ------------------------------------------------------------------ host calls
fn remember_picked(f: &Path) {
    let mut p = PICKED.lock().unwrap_or_else(|e| e.into_inner());
    if !p.iter().any(|x| x == f) {
        p.push(f.to_path_buf());
    }
}

/// Open backup reads and saves (Settings > Backup), for the one page that uses them.
static BACKUPS: LazyLock<Mutex<crate::backup::Sessions>> = std::sync::LazyLock::new(Default::default);

fn v_or(v: &Value, k: &str, fallback: &str) -> String {
    v[k].as_str().filter(|x| !x.is_empty()).unwrap_or(fallback).to_string()
}
/// A host call's JSON body. An empty body is Null; a body that doesn't parse is an error, so a
/// write never goes ahead with empty text in place of what the page sent.
fn body_json(body: &[u8]) -> Result<Value, String> {
    if body.iter().all(u8::is_ascii_whitespace) {
        return Ok(Value::Null);
    }
    serde_json::from_slice(body).map_err(|e| format!("Spellforge couldn't read what the page sent ({e}), so nothing was changed."))
}
/// Host calls whose body is raw bytes, not JSON.
const RAW_BODY: &[&str] = &["backup-save-chunk", "save-png"];
fn query_param(query: &str, key: &str) -> Option<String> {
    url::form_urlencoded::parse(query.as_bytes()).find(|(k, _)| k == key).map(|(_, v)| v.into_owned())
}
fn s(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or_default().to_string()
}
fn b64(v: &Value) -> Option<Vec<u8>> {
    v.as_str().and_then(|t| base64::engine::general_purpose::STANDARD.decode(t).ok())
}

fn host(app: &AppHandle, name: &str, query: &str, body: &[u8]) -> Result<Value, String> {
    let state = app.state::<AppState>();
    let p = &state.paths;
    let parsed = if RAW_BODY.contains(&name) { Value::Null } else { body_json(body)? };
    let b = || parsed.clone();
    let e = |e: std::io::Error| e.to_string();
    let window = crate::main_window(app);
    match name {
        // ---- card library (the page calls these synchronously)
        "library-keys" => Ok(json!(state.library.lock().unwrap_or_else(|e| e.into_inner()).keys())),
        "library-has" => Ok(json!(state.library.lock().unwrap_or_else(|e| e.into_inner()).has(&s(&b(), "key")))),
        "library-get" => Ok(state.library.lock().unwrap_or_else(|e| e.into_inner()).get(&s(&b(), "key")).map(Value::String).unwrap_or(Value::Null)),
        "library-set" => {
            let v = b();
            state.library.lock().unwrap_or_else(|e| e.into_inner()).set(&s(&v, "key"), &s(&v, "value")).map_err(e)?;
            Ok(json!(true))
        }
        "library-remove" => {
            state.library.lock().unwrap_or_else(|e| e.into_inner()).remove(&s(&b(), "key")).map_err(e)?;
            Ok(json!(true))
        }
        "library-list" => Ok(state.library.lock().unwrap_or_else(|e| e.into_inner()).list()),
        "library-set-thumb" => {
            let v = b();
            Ok(json!(state.library.lock().unwrap_or_else(|e| e.into_inner()).set_thumb(&s(&v, "key"), &s(&v, "dataUrl")).map_err(e)?))
        }

        // ---- Settings > Backup (src/ui/backup-zip.js; export only reads, import only adds)
        "backup-library-open" => {
            let snap = crate::backup::read_desktop_library(&state.library_dir, Some(&p.user_data));
            let (id, mut info) = BACKUPS.lock().unwrap_or_else(|e| e.into_inner()).open_read(snap);
            info["id"] = json!(id);
            Ok(info)
        }
        "backup-library-rows" => {
            let v = b();
            let start = v["start"].as_u64().unwrap_or(0) as usize;
            let sessions = BACKUPS.lock().unwrap_or_else(|e| e.into_inner());
            Ok(match sessions.read(v["id"].as_u64().unwrap_or(0)) {
                Some(snap) => crate::backup::rows(snap, &s(&v, "store"), start, v["count"].as_u64().unwrap_or(200) as usize),
                None => json!({ "rows": [], "next": start, "problems": [] }),
            })
        }
        "backup-library-close" => {
            BACKUPS.lock().unwrap_or_else(|e| e.into_inner()).close_read(b()["id"].as_u64().unwrap_or(0));
            Ok(Value::Null)
        }
        "backup-save-begin" => {
            let dir = state.library_dir.parent().map(Path::to_path_buf).unwrap_or_else(|| p.documents.clone()).join("Backups");
            fs::create_dir_all(&dir).map_err(e)?;
            let name = crate::backup::clean_file_name(v_or(&b(), "name", "Spellforge backup.zip").as_str());
            let picked = if state.automation {
                // --selftest: no dialog, the backup goes to a folder of the test run's own.
                let d = p.user_data.join("selftest-backups");
                fs::create_dir_all(&d).map_err(e)?;
                d.join(name)
            } else {
                let mut d = app.dialog().file().set_directory(&dir).set_file_name(name).add_filter("Spellforge backup", &["zip"]);
                if let Some(w) = &window {
                    d = d.set_parent(w);
                }
                let Some(picked) = d.blocking_save_file().and_then(|f| f.into_path().ok()) else { return Ok(Value::Null) };
                picked
            };
            let final_path = if picked.extension().is_some_and(|x| x.eq_ignore_ascii_case("zip")) { picked } else { PathBuf::from(format!("{}.zip", picked.display())) };
            let id = BACKUPS.lock().unwrap_or_else(|e| e.into_inner()).begin_save(final_path.clone()).map_err(e)?;
            Ok(json!({ "id": id, "path": final_path.display().to_string() }))
        }
        "backup-save-chunk" => {
            let id = query_param(query, "id").and_then(|x| x.parse().ok()).unwrap_or(0);
            BACKUPS.lock().unwrap_or_else(|e| e.into_inner()).write(id, body)?;
            Ok(json!(true))
        }
        "backup-save-end" => {
            let id = b()["id"].as_u64().unwrap_or(0);
            let save = BACKUPS.lock().unwrap_or_else(|e| e.into_inner()).take_save(id).ok_or_else(|| "This backup was already closed.".to_string())?;
            let res = crate::backup::finish_save(save)?;
            crate::log(p, &format!("backup saved: {}", res["path"].as_str().unwrap_or_default()));
            Ok(res)
        }
        "backup-save-abort" => {
            BACKUPS.lock().unwrap_or_else(|e| e.into_inner()).abort(b()["id"].as_u64().unwrap_or(0));
            Ok(Value::Null)
        }
        "backup-drop-all" => {
            BACKUPS.lock().unwrap_or_else(|e| e.into_inner()).drop_all();
            Ok(Value::Null)
        }
        "backup-version-count" => Ok(json!(state.library.lock().unwrap_or_else(|e| e.into_inner()).version_count(&s(&b(), "key")))),
        "backup-add-version" => {
            let v = b();
            Ok(json!(state.library.lock().unwrap_or_else(|e| e.into_inner()).add_version(&s(&v, "key"), &s(&v, "json"), v["savedAt"].as_f64().unwrap_or(0.0)).map_err(e)?))
        }
        "backup-add-deleted" => {
            let v = b();
            Ok(json!(state.library.lock().unwrap_or_else(|e| e.into_inner()).add_deleted(&s(&v, "key"), &s(&v, "json"), v["deletedAt"].as_f64().unwrap_or(0.0)).map_err(e)?))
        }

        // ---- auto-save and crash recovery
        "autosave" => {
            let json_text = s(&b(), "json");
            let name = serde_json::from_str::<Value>(&json_text).ok().and_then(|c| c["text"]["title"]["text"].as_str().map(String::from)).unwrap_or_default();
            let rec = json!({ "savedAt": crate::library::now_iso(), "name": name, "json": json_text });
            crate::library::write_atomic(&crate::autosave_file(p), serde_json::to_string(&rec).unwrap().as_bytes()).map_err(e)?;
            Ok(json!(true))
        }
        "recovery" => {
            // Every time the editor opens (also after a reload or a crash), it reopens the card
            // in auto-save, so a reload never starts over on a new card and overwrites it.
            let first = state.startup_recovery.lock().unwrap_or_else(|e| e.into_inner()).take().is_some();
            let crash_reload = crate::native::CRASH_RELOAD.swap(false, std::sync::atomic::Ordering::SeqCst);
            let rec: Option<Value> = fs::read_to_string(crate::autosave_file(p)).ok().and_then(|t| serde_json::from_str(&t).ok());
            let Some(mut rec) = rec else { return Ok(Value::Null) };
            let saved = rec["savedAt"].as_str().unwrap_or_default().to_string();
            let clean = state.previous_clean_exit.as_deref().map(|c| c >= saved.as_str()).unwrap_or(false);
            rec["afterCrash"] = json!(crash_reload || (first && !clean));
            Ok(rec)
        }
        "autosave-clear" => {
            let _ = fs::remove_file(crate::autosave_file(p));
            Ok(Value::Null)
        }
        // ---- first run: the old app's browser storage (read-only), see import.html
        "migration-browser-data" => {
            let mut errors = Vec::new();
            let mut ls = crate::migrate::read_old_local_storage(&p.old_user_data).unwrap_or_else(|err| {
                errors.push(format!("Settings: {err}"));
                Default::default()
            });
            let mut dbs = crate::idb::read_old_indexed_db(&p.old_user_data).unwrap_or_else(|err| {
                errors.push(format!("Frames, fonts and templates: {err}"));
                vec![]
            });
            // The safety check: anything that fails is kept in the library's quarantine folder.
            let held = crate::migrate::filter_browser_data(&state.library_dir, &mut ls, &mut dbs);
            let n: usize = dbs.iter().map(|d| d.stores.iter().map(|s| s.records.len()).sum::<usize>()).sum();
            crate::log(p, &format!("browser data import: {} settings, {} databases, {n} records, {held} kept aside, errors {errors:?}", ls.len(), dbs.len()));
            Ok(json!({ "localStorage": ls, "indexedDB": crate::idb::to_json(&dbs), "errors": errors, "held": held }))
        }
        // ---- first start after this was added: what was made only in the test version
        // (Spellforge Test): its My frames, My fonts and templates, read-only. import.html adds
        // them without replacing anything (a different one with the same id is added as a copy).
        "migration-test-browser-data" => {
            let mut errors = Vec::new();
            let mut dbs = match crate::test_webview_profile() {
                Some(dir) => crate::idb::read_test_version_indexed_db(&dir).unwrap_or_else(|err| {
                    errors.push(format!("Spellforge Test's frames, fonts and templates: {err}"));
                    vec![]
                }),
                None => vec![],
            };
            let mut none = Default::default();
            let held = crate::migrate::filter_browser_data(&state.library_dir, &mut none, &mut dbs);
            let n: usize = dbs.iter().map(|d| d.stores.iter().map(|s| s.records.len()).sum::<usize>()).sum();
            crate::log(p, &format!("test version browser data: {} databases, {n} records, {held} kept aside, errors {errors:?}", dbs.len()));
            Ok(json!({ "indexedDB": crate::idb::to_json(&dbs), "errors": errors, "held": held }))
        }
        "migration-test-done" => {
            let v = b();
            crate::log(p, &format!("test version browser data result: {v}"));
            if v["ok"] == true || v["onlyUnreadable"] == true {
                crate::write_config(p, json!({ "importedTestBrowserData": { "at": crate::library::now_iso(), "added": v["records"], "copies": v["copies"] } }));
            }
            Ok(json!(true))
        }
        "library-copy-status" => Ok(json!({
            "done": !crate::COPYING.load(std::sync::atomic::Ordering::SeqCst),
            "copied": crate::migrate::COPY_DONE.load(std::sync::atomic::Ordering::Relaxed),
            "total": crate::migrate::COPY_TOTAL.load(std::sync::atomic::Ordering::Relaxed),
        })),
        "migration-done" => {
            let v = b();
            crate::log(p, &format!("browser data import result: {v}"));
            // Done when everything came over, or when what's left can never be read (a damaged
            // record): those are listed once and not asked about again at every start.
            if v["ok"] == true || v["onlyUnreadable"] == true {
                crate::write_config(p, json!({ "importedBrowserData": { "at": crate::library::now_iso(), "settings": v["settings"], "records": v["records"] } }));
            }
            Ok(json!(true))
        }

        // ---- files
        "save-card" => {
            let v = b();
            // Saving again goes to the card file picked in this session; any other path asks.
            let picked = v["path"].as_str().filter(|x| !x.is_empty()).map(PathBuf::from).filter(|t| PICKED.lock().unwrap_or_else(|e| e.into_inner()).contains(t));
            let target = match picked {
                Some(t) => t,
                None => {
                    let dir = state.library_dir.parent().map(Path::to_path_buf).unwrap_or_else(|| p.documents.clone());
                    let mut d = app.dialog().file().set_directory(dir).set_file_name(format!("{}.sfcard", crate::safe_name(&s(&v, "name")))).add_filter("Spellforge card", &["sfcard"]);
                    if let Some(w) = &window {
                        d = d.set_parent(w);
                    }
                    match d.blocking_save_file().and_then(|f| f.into_path().ok()) {
                        Some(t) => t,
                        None => return Ok(Value::Null),
                    }
                }
            };
            let engine_ref = cc_dir(p).and_then(|d| crate::ccmanager::read_source_info(&d)).map(|i| i["ref"].clone()).unwrap_or(Value::Null);
            let payload = json!({ "format": "spellforge-card", "version": 1, "savedAt": crate::library::now_iso(), "engine": { "name": "cardconjurer", "ref": engine_ref }, "card": v["card"] });
            crate::library::write_atomic(&target, serde_json::to_string_pretty(&payload).unwrap().as_bytes()).map_err(e)?;
            remember_picked(&target);
            Ok(json!({ "path": target }))
        }
        "open-card" => {
            let mut d = app.dialog().file().add_filter("Card files", &["sfcard", "json", "cardconjurer"]);
            if let Some(w) = &window {
                d = d.set_parent(w);
            }
            let Some(file) = d.blocking_pick_file().and_then(|f| f.into_path().ok()) else { return Ok(Value::Null) };
            if file.extension().map(|x| x.eq_ignore_ascii_case("sfcard")).unwrap_or(false) {
                remember_picked(&file);
            }
            let data: Value = serde_json::from_str(&fs::read_to_string(&file).map_err(e)?).map_err(|x| x.to_string())?;
            let card = if data["format"] == "spellforge-card" {
                data["card"].clone()
            } else if data.is_array() {
                data[0]["data"].clone()
            } else {
                data
            };
            Ok(json!({ "path": file, "card": card }))
        }
        "save-png" => {
            let name = query_param(query, "name").unwrap_or_else(|| "card".into());
            let jpeg = query_param(query, "type").as_deref() == Some("image/jpeg");
            let cfg = crate::read_config(p);
            let dir = cfg.get("lastExportDir").and_then(|v| v.as_str()).map(PathBuf::from).filter(|d| d.is_dir()).unwrap_or_else(|| crate::exports_dir(p));
            let ext = if jpeg { "jpg" } else { "png" };
            let mut d = app.dialog().file().set_directory(dir).set_file_name(format!("{}.{ext}", crate::safe_name(&name)));
            d = if jpeg { d.add_filter("JPEG image", &["jpg", "jpeg"]) } else { d.add_filter("PNG image", &["png"]) };
            if let Some(w) = &window {
                d = d.set_parent(w);
            }
            let Some(target) = d.blocking_save_file().and_then(|f| f.into_path().ok()) else { return Ok(Value::Null) };
            fs::write(&target, body).map_err(e)?;
            if let Some(parent) = target.parent() {
                crate::write_config(p, json!({ "lastExportDir": parent }));
            }
            Ok(json!({ "path": target }))
        }
        "tts-save-object" => {
            let v = b();
            let sheets = v["sheets"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .iter()
                .map(|sh| crate::tts::SheetBytes { bytes: b64(&sh["b64"]).unwrap_or_default(), cols: sh["cols"].as_u64().unwrap_or(10), rows: sh["rows"].as_u64().unwrap_or(7) })
                .collect();
            let cards = v["cards"].as_array().cloned().unwrap_or_default();
            crate::tts::write_saved_object(&p.documents, &s(&v, "name"), sheets, b64(&v["back"]).unwrap_or_default(), b64(&v["thumb"]), &cards, v.get("object")).map_err(e)
        }
        "show-item" => {
            let _ = tauri_plugin_opener::reveal_item_in_dir(s(&b(), "path"));
            Ok(Value::Null)
        }
        "open-url" => {
            let u = s(&b(), "url");
            if u.starts_with("https://") || u.starts_with("http://") {
                let _ = tauri_plugin_opener::open_url(u, None::<&str>);
            }
            Ok(Value::Null)
        }
        "info" => {
            let dir = cc_dir(p);
            Ok(json!({
                "version": app.package_info().version.to_string(),
                "ccDir": dir, "libraryDir": state.library_dir,
                "source": dir.as_deref().and_then(crate::ccmanager::read_source_info),
                "shell": "tauri",
            }))
        }
        "menu" => {
            let v = b();
            if let Some(w) = &window {
                let zoom = *state.zoom.lock().unwrap_or_else(|e| e.into_inner());
                let pos = tauri::LogicalPosition::new(v["x"].as_f64().unwrap_or(0.0) * zoom, v["y"].as_f64().unwrap_or(0.0) * zoom);
                w.popup_menu_at(&state.menu, pos).map_err(|x| x.to_string())?;
            }
            Ok(Value::Null)
        }
        // keyboard shortcuts for the View menu (see host.js)
        "menu-action" => {
            let id = s(&b(), "id");
            if ["zoom-in", "zoom-out", "zoom-reset", "fullscreen", "reload", "devtools"].contains(&id.as_str()) {
                let app = app.clone();
                let _ = app.clone().run_on_main_thread(move || crate::on_menu(&app, &id));
            }
            Ok(Value::Null)
        }
        // ---- our own title bar (host.js): window buttons and dragging
        "window" => {
            let Some(w) = &window else { return Ok(Value::Null) };
            match s(&b(), "action").as_str() {
                // The page's own title bar is up again (after a crash the system one was shown).
                "state" if w.is_decorated().unwrap_or(false) && !state.automation => {
                    let _ = w.set_decorations(false);
                }
                // Answer at once: the page is blocked until this call returns.
                "drag" => return w.start_dragging().map(|_| Value::Null).map_err(|x| x.to_string()),
                "minimize" => w.minimize().map_err(|x| x.to_string())?,
                "toggle-maximize" => {
                    if w.is_maximized().unwrap_or(false) {
                        w.unmaximize().map_err(|x| x.to_string())?
                    } else {
                        w.maximize().map_err(|x| x.to_string())?
                    }
                }
                "close" => {
                    let app = app.clone();
                    std::thread::spawn(move || crate::request_close(&app));
                }
                _ => {}
            }
            Ok(json!({ "maximized": w.is_maximized().unwrap_or(false), "fullscreen": w.is_fullscreen().unwrap_or(false) }))
        }
        "console" if std::env::var_os("SPELLFORGE_DEBUG").is_some() => {
            use std::io::Write;
            let _ = writeln!(std::io::stdout(), "[page] {}", s(&b(), "message")); // never panics on a closed pipe
            Ok(Value::Null)
        }
        // ---- results of --render / --selftest / --bench / --screenshot (automation.rs)
        "automation-result" if state.automation => {
            crate::automation::deliver(b());
            Ok(Value::Null)
        }
        "close-ready" => {
            crate::close_now(app);
            Ok(Value::Null)
        }
        "reload-ready" => {
            crate::native::reload_now(app);
            Ok(Value::Null)
        }

        // ---- setup page
        "setup-download" => {
            crate::run_download(app, crate::ccmanager::PINNED_REF)?;
            crate::go_to(app, &crate::editor_url());
            Ok(json!(true))
        }
        "setup-choose-folder" => {
            if crate::choose_folder(app) {
                crate::go_to(app, &crate::editor_url());
                Ok(json!(true))
            } else {
                Ok(json!(false))
            }
        }
        "test-report" if cfg!(debug_assertions) => {
            let v = b();
            let f = p.user_data.join("test-report.jsonl");
            use std::io::Write;
            let mut out = fs::OpenOptions::new().create(true).append(true).open(&f).map_err(e)?;
            writeln!(out, "{v}").map_err(e)?;
            if v["exit"] == true {
                crate::close_now(app);
            } else if v["requestClose"] == true {
                let app = app.clone();
                std::thread::spawn(move || crate::request_close(&app));
            }
            Ok(json!(true))
        }
        _ => Err(format!("unknown host call {name}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_body_that_does_not_parse_is_an_error_not_null() {
        assert_eq!(body_json(b"").unwrap(), Value::Null);
        assert_eq!(body_json(b"{\"key\":\"a\"}").unwrap()["key"], "a");
        // What JSON.stringify writes for an unpaired surrogate: serde_json refuses it.
        assert!(body_json(br#"{"key":"x","value":"Half \ud83d"}"#).is_err());
    }

    #[test]
    fn injects_bridge_scripts() {
        let out = inject_into_html("<html><head><title>x</title></head><body>hi</body></html>");
        assert!(out.starts_with(&format!("<html><head>{INJECT_HEAD}")));
        assert!(out.ends_with(&format!("hi{INJECT_BODY}</body></html>")));
    }

    #[test]
    fn new_editor_page_with_bridge_last() {
        let d = std::env::temp_dir().join(format!("sf-new-page-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("css")).unwrap();
        fs::write(d.join("css/style-9.css"), "").unwrap();
        let page = inject_into_html(&new_editor_page(&d));
        let _ = fs::remove_dir_all(&d);
        assert!(!page.contains("/js/main-1.js") && !page.contains("creator-23.js"));
        let at = |s: &str| page.find(s).unwrap_or_else(|| panic!("missing {s}"));
        assert!(at("bridge-early.js") < at("window.__SF_EDITOR__"));
        assert!(at("\"fontCssPath\":\"/css/style-9.css\"") < at("</head>"));
        assert!(at("/__spellforge/editor/main.js") < at("/__spellforge/studio-core.js"));
        assert!(at("/__spellforge/home-desktop.js") < at("/__spellforge/bridge.js"));
        assert_eq!(page.matches("/__spellforge/bridge.js").count(), 1);
    }

    #[test]
    fn creator_paths() {
        assert!(is_creator_path("/creator/"));
        assert!(is_creator_path("/creator/index.html"));
        assert!(!is_creator_path("/gallery/"));
    }

    #[test]
    fn extras_urls_match_the_js_version() {
        assert_eq!(urls_for("keyrune/svg/khm.svg")[0], "https://cdn.jsdelivr.net/npm/keyrune@3.19.0/svg/khm.svg");
        assert!(urls_for("vectors/svg/optimized/watermark/d&d.svg")[0].ends_with("/svg/optimized/watermark/d%26d.svg"));
        assert!(urls_for("vectors/../x").is_empty());
        assert!(urls_for("vectors/..\\x.svg").is_empty());
        assert!(urls_for("vectors/C:/x.svg").is_empty());
        assert_eq!(urls_for("back/magic.png").len(), 2);
        assert!(urls_for("nope/x.png").is_empty());
    }

    #[test]
    fn host_calls_only_from_our_pages() {
        assert!(own_origin(crate::origin()));
        assert!(!own_origin("https://example.com"));
        assert!(!own_origin("http://cc.localhost.example.com"));
    }

    #[test]
    fn jszip_cdn_goes_offline() {
        let html = r#"<script src="https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js"></script>"#;
        assert!(offline_cdn(html).contains("/__spellforge/vendor/jszip.min.js"));
    }
}

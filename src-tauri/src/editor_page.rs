//! The new card editor (editor/ on engine/) in place of Card Conjurer's creator script.
//!
//!   /__spellforge/editor/<file>   the editor's page parts, scripts and styles (built into the app)
//!   /__spellforge/engine/<file>   the drawing engine and its WebAssembly core (built into the app)
//!   /__spellforge/cc-creator.html Card Conjurer's own creator page, unchanged: the engine reads its
//!                                 frame-group list and creator script name from it
//!   /creator/                     shell-head (without Card Conjurer's main-1.js), the editor's
//!                                 page, shell-tail's scripts, then bridge.js last
//!
//! Card Conjurer's data (/img, /fonts, /css, /js/frames) still comes from the local copy.
//! SPELLFORGE_LEGACY_EDITOR=1 or "legacyEditor": true in config.json brings back Card Conjurer's
//! own editor (hidden fallback, off by default).

use include_dir::{include_dir, Dir};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

static EDITOR: Dir = include_dir!("$OUT_DIR/sf-web/editor");
static ENGINE: Dir = include_dir!("$OUT_DIR/sf-web/engine");

/// Where the engine reads Card Conjurer's creator page (it asks for '/creator/index.html', which
/// is this app's own editor page here).
pub const CC_CREATOR_PAGE: &str = "cc-creator.html";
const MAIN_SCRIPT: &str = r#"<script defer src="/js/main-1.js"></script>"#;

/// A file of the editor or engine by its path under /__spellforge/ ("editor/main.js",
/// "engine/wasm/spellforge_wasm_bg.wasm"), with its content type.
pub fn bundled(name: &str) -> Option<(&'static [u8], String)> {
    let (dir, rel) = if let Some(r) = name.strip_prefix("editor/") {
        (&EDITOR, r)
    } else if let Some(r) = name.strip_prefix("engine/") {
        (&ENGINE, r)
    } else {
        return None;
    };
    if rel.is_empty() || rel.split('/').any(|p| p.is_empty() || p == "." || p == "..") {
        return None;
    }
    let f = dir.get_file(rel)?;
    Some((f.contents(), content_type(rel)))
}

fn content_type(rel: &str) -> String {
    let ext = rel.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        // WebAssembly.instantiateStreaming needs exactly this type.
        "wasm" => "application/wasm".into(),
        "js" | "mjs" => "text/javascript; charset=utf-8".into(),
        "css" => "text/css; charset=utf-8".into(),
        "html" => "text/html; charset=utf-8".into(),
        "json" => "application/json; charset=utf-8".into(),
        "svg" => "image/svg+xml".into(),
        "png" => "image/png".into(),
        _ => "application/octet-stream".into(),
    }
}

/// The Card Conjurer revision of the local copy (frame catalog cache key): the ref it was
/// downloaded at, or for a folder picked by hand, a stamp of its creator page and frame packs.
pub fn cc_ref(root: &Path, source_info: Option<&Value>) -> Option<String> {
    if let Some(r) = source_info.and_then(|i| i["ref"].as_str()).filter(|r| !r.is_empty()) {
        return Some(r.to_string());
    }
    let stamp = |p: &Path| {
        fs::metadata(p).ok().map(|m| {
            let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
            format!("{}-{t}", m.len())
        })
    };
    let page = stamp(&root.join("creator").join("index.html"))?;
    let packs = stamp(&root.join("js").join("frames")).unwrap_or_default();
    Some(format!("local-{page}-{packs}"))
}

/// Card Conjurer's site stylesheet with the @font-face rules (css/style-<n>.css, newest n).
pub fn font_css_path(root: &Path) -> String {
    let newest = fs::read_dir(root.join("css"))
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let n = e.file_name().to_string_lossy().into_owned();
            let v = n.strip_prefix("style-")?.strip_suffix(".css")?.parse::<u64>().ok()?;
            Some((v, n))
        })
        .max();
    match newest {
        Some((_, n)) => format!("/css/{n}"),
        None => "/css/style-9.css".into(),
    }
}

/// The inline script that sets window.__SF_EDITOR__ before the editor's modules run.
pub fn config_script(cc_ref: Option<&str>, font_css_path: &str) -> String {
    let data = json!({ "ccRef": cc_ref, "fontCssPath": font_css_path, "settingsPrefix": "sfn:" });
    // Safe inside <script>: no "</script>" or "<!--" can come out of the JSON.
    let data = serde_json::to_string(&data).unwrap().replace('<', "\\u003c");
    format!(
        concat!(
            "<script>(() => {{\n",
            "  const cfg = {data};\n",
            "  // '/img/..', '/fonts/..', '/css/..', '/js/frames/..' are Card Conjurer's files at this origin;\n",
            "  // its creator page itself is at /__spellforge/{page} (/creator/ is this editor).\n",
            "  cfg.resolveAsset = (p) => (/^\\/creator\\/(index\\.html)?$/.test(p) ? '/__spellforge/{page}' : p);\n",
            "  window.__SF_EDITOR__ = cfg;\n",
            "}})();</script>"
        ),
        data = data,
        page = CC_CREATOR_PAGE
    )
}

/// The editor's page: shell-head without Card Conjurer's main-1.js, with the editor's
/// configuration and styles, then editor/creator.html, then shell-tail's deferred scripts.
/// (protocol.rs then adds bridge-early.js first in <head> and bridge.js last in <body>.)
pub fn build_page(shell_head: &str, shell_tail: &str, config: &str) -> String {
    let fragment = EDITOR.get_file("creator.html").and_then(|f| f.contents_utf8()).unwrap_or("");
    page_from(shell_head, fragment, shell_tail, config)
}

fn page_from(shell_head: &str, fragment: &str, shell_tail: &str, config: &str) -> String {
    let mut head = shell_head.replace(MAIN_SCRIPT, "");
    let extra = format!("{config}\n\t<link rel=\"stylesheet\" href=\"/__spellforge/editor/editor.css\">\n");
    match head.find("</head>") {
        Some(i) => head.insert_str(i, &extra),
        None => head.push_str(&extra),
    }
    format!("{head}{fragment}{shell_tail}")
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEAD: &str = "<!DOCTYPE html>\n<html>\n<head>\n\t<link rel=\"stylesheet\" href=\"/__spellforge/ui.css\">\n\t<script defer src=\"/js/main-1.js\"></script>\n</head>\n<body>\n";
    const TAIL: &str = "\t<script defer src=\"/__spellforge/ui.js\"></script>\n</body>\n</html>\n";

    #[test]
    fn page_drops_main_script_and_orders_parts() {
        let cfg = config_script(Some("abc"), "/css/style-9.css");
        let page = page_from(HEAD, "<div id=\"x\"></div><script type=\"module\" src=\"/__spellforge/editor/main.js\"></script>", TAIL, &cfg);
        assert!(!page.contains("main-1.js"));
        let at = |s: &str| page.find(s).unwrap_or_else(|| panic!("missing {s}"));
        assert!(at("window.__SF_EDITOR__") < at("</head>"));
        assert!(at("/__spellforge/editor/editor.css") < at("</head>"));
        assert!(at("</head>") < at("editor/main.js"));
        assert!(at("editor/main.js") < at("/__spellforge/ui.js"));
        assert!(page.trim_end().ends_with("</html>"));
    }

    #[test]
    fn built_page_has_the_editor() {
        let page = build_page(HEAD, TAIL, "");
        assert!(page.contains("/__spellforge/editor/main.js"));
        assert!(page.contains("creator-menu-sections"));
    }

    #[test]
    fn config_is_safe_and_complete() {
        let s = config_script(Some("</script><b>"), "/css/style-12.css");
        assert!(!s.contains("</script><b>"));
        assert!(s.contains("\"settingsPrefix\":\"sfn:\""));
        assert!(s.contains("\"fontCssPath\":\"/css/style-12.css\""));
        assert!(s.contains("cfg.resolveAsset"));
        assert!(config_script(None, "/css/style-9.css").contains("\"ccRef\":null"));
    }

    #[test]
    fn bundled_files() {
        let (wasm, t) = bundled("engine/wasm/spellforge_wasm_bg.wasm").unwrap();
        assert_eq!(t, "application/wasm");
        assert_eq!(&wasm[..4], b"\0asm");
        assert!(bundled("engine/index.js").unwrap().1.starts_with("text/javascript"));
        assert!(bundled("engine/catalog/worker.js").is_some());
        assert!(bundled("editor/main.js").is_some());
        assert!(bundled("editor/editor.css").unwrap().1.starts_with("text/css"));
        // Tests, dev pages and tools stay out of the app.
        assert!(EDITOR.get_dir("test").is_none());
        assert!(ENGINE.get_dir("test").is_none() && ENGINE.get_dir("dev").is_none() && ENGINE.get_dir("tools").is_none());
        assert!(bundled("engine/../editor/main.js").is_none());
        assert!(bundled("engine/").is_none());
        assert!(bundled("other/x.js").is_none());
    }

    #[test]
    fn local_copy_ref_and_fonts() {
        let d = std::env::temp_dir().join(format!("sf-editor-page-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("css")).unwrap();
        fs::create_dir_all(d.join("creator")).unwrap();
        fs::write(d.join("css/style-9.css"), "").unwrap();
        fs::write(d.join("css/style-12.css"), "").unwrap();
        fs::write(d.join("css/reset.css"), "").unwrap();
        fs::write(d.join("creator/index.html"), "x").unwrap();
        assert_eq!(font_css_path(&d), "/css/style-12.css");
        assert_eq!(cc_ref(&d, Some(&json!({ "ref": "50961f62" }))).as_deref(), Some("50961f62"));
        assert!(cc_ref(&d, None).unwrap().starts_with("local-1-"));
        assert_eq!(font_css_path(&d.join("nope")), "/css/style-9.css");
        assert!(cc_ref(&d.join("nope"), None).is_none());
        let _ = fs::remove_dir_all(&d);
    }
}

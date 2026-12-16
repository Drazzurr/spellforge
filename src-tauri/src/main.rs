//! Spellforge desktop shell, Tauri (Rust) edition. Replaces the Electron main process
//! (src/main/main.js): it serves Card Conjurer and Spellforge's own scripts over a private
//! cc:// protocol, keeps the card library on disk, and answers the page's host calls.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod automation;
mod backup;
mod ccmanager;
mod editor_page;
mod idb;
mod guard;
mod ldb;
mod library;
mod migrate;
mod native;
mod protocol;
mod tts;
mod updater;

use library::{write_atomic, Library};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

pub const MAIN: &str = "main";
const HOST_JS: &str = include_str!("host.js");

/// The page origin for the cc:// protocol (WebView2 serves custom protocols as http://<name>.localhost).
pub fn origin() -> &'static str {
    if cfg!(windows) {
        "http://cc.localhost"
    } else {
        "cc://localhost"
    }
}
pub fn editor_url() -> String {
    format!("{}/creator/", origin())
}
pub fn setup_url() -> String {
    format!("{}/__setup/setup.html", origin())
}

#[derive(Clone)]
pub struct Paths {
    /// The app's settings, auto-save, logs, extras: %APPDATA%\Spellforge App
    pub user_data: PathBuf,
    /// The Electron app's folder (%APPDATA%\Spellforge): only ever read.
    pub old_user_data: PathBuf,
    pub documents: PathBuf,
    pub pictures: PathBuf,
}

pub struct AppState {
    pub paths: Paths,
    pub library: Mutex<Library>,
    pub library_dir: PathBuf,
    pub old_library_dir: PathBuf,
    pub startup_recovery: Mutex<Option<Value>>,
    pub previous_clean_exit: Option<String>,
    pub zoom: Mutex<f64>,
    pub closing: AtomicBool,
    pub menu: Menu<tauri::Wry>,
    /// Running --render / --selftest / --bench / --screenshot.
    pub automation: bool,
}

// ------------------------------------------------------------------ config.json
fn config_path(p: &Paths) -> PathBuf {
    p.user_data.join("config.json")
}
pub fn read_json(path: &Path) -> Map<String, Value> {
    std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default()
}
/// The separate test version's library (Spellforge Test): its own setting, else its default
/// folder. Only ever read.
fn test_library_dir(p: &Paths) -> PathBuf {
    let test_user_data = p.old_user_data.parent().map(|r| r.join("Spellforge Test")).unwrap_or_default();
    read_json(&test_user_data.join("config.json"))
        .get("libraryDir")
        .and_then(|v| v.as_str())
        .filter(|d| !d.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| p.documents.join("Spellforge Test").join("Library"))
}

/// The separate test version's web storage (Spellforge Test, app.spellforge.test): WebView2's
/// profile folder in its data folder under %LOCALAPPDATA%. Only ever read.
pub fn test_webview_profile() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    Some(PathBuf::from(local).join("app.spellforge.test").join("EBWebView").join("Default"))
}

/// Once the copy from the old app is done: add what was made only in the test version.
fn copy_from_test_version(p: &Paths, library_dir: &Path) {
    if !p.user_data.join("imported-from-electron.json").exists() {
        return; // the copy from the old app comes first; this runs on the start that finishes it
    }
    let test_dir = test_library_dir(p);
    if test_dir == library_dir {
        return;
    }
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| migrate::copy_test_library_once(&test_dir, library_dir, &p.user_data.join("imported-from-test-version.json"))));
    match r {
        Ok(Some(r)) => log(p, &format!("test version import: {r}")),
        Ok(None) => {}
        Err(_) => log(p, "test version import stopped by an internal error; it will be tried again on the next start"),
    }
}

/// config.json, read once and then kept in memory (only this app writes it).
static CONFIG: Mutex<Option<(PathBuf, Map<String, Value>)>> = Mutex::new(None);
pub fn read_config(p: &Paths) -> Map<String, Value> {
    let path = config_path(p);
    let mut c = CONFIG.lock().unwrap_or_else(|e| e.into_inner());
    match &*c {
        Some((cached, cfg)) if *cached == path => cfg.clone(),
        _ => {
            let cfg = read_json(&path);
            *c = Some((path, cfg.clone()));
            cfg
        }
    }
}
pub fn write_config(p: &Paths, patch: Value) {
    // One writer at a time, so two settings changed together both stick.
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut cfg = read_config(p);
    if let Some(obj) = patch.as_object() {
        for (k, v) in obj {
            cfg.insert(k.clone(), v.clone());
        }
    }
    let _ = write_atomic(&config_path(p), serde_json::to_string_pretty(&Value::Object(cfg.clone())).unwrap().as_bytes());
    *CONFIG.lock().unwrap_or_else(|e| e.into_inner()) = Some((config_path(p), cfg));
    if patch.get("ccDir").is_some() {
        CC_DIR.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
}

/// Card Conjurer folder: SPELLFORGE_CC_DIR, this app's setting, the old app's setting or
/// download (reused read-only, so the 4.5 GB download isn't needed again), then our own.
/// Looked up once (it is asked on every request) and again when the setting changes.
static CC_DIR: Mutex<Option<Option<PathBuf>>> = Mutex::new(None);
pub fn cc_dir(p: &Paths) -> Option<PathBuf> {
    let mut c = CC_DIR.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(Some(d)) = &*c {
        if d.join("creator").is_dir() {
            return Some(d.clone());
        }
    }
    let found = find_cc_dir(p);
    *c = Some(found.clone());
    found
}
fn find_cc_dir(p: &Paths) -> Option<PathBuf> {
    let str_of = |m: &Map<String, Value>| m.get("ccDir").and_then(|v| v.as_str()).map(PathBuf::from);
    let candidates = [
        std::env::var("SPELLFORGE_CC_DIR").ok().map(PathBuf::from),
        str_of(&read_config(p)),
        str_of(&read_json(&p.old_user_data.join("config.json"))),
        Some(p.user_data.join("cardconjurer")),
        Some(p.old_user_data.join("cardconjurer")),
    ];
    candidates.into_iter().flatten().find(|d| ccmanager::is_card_conjurer_dir(d))
}

pub fn exports_dir(p: &Paths) -> PathBuf {
    let d = p.pictures.join("Spellforge");
    let _ = std::fs::create_dir_all(&d);
    d
}

pub fn safe_name(s: &str) -> String {
    let n = tts::safe_name(s, 100);
    if n.is_empty() {
        "card".into()
    } else if library::reserved_on_windows(&n) {
        format!("card-{n}")
    } else {
        n
    }
}

pub fn log(p: &Paths, msg: &str) {
    let file = p.user_data.join("logs").join("main.log");
    let _ = std::fs::create_dir_all(file.parent().unwrap());
    if std::fs::metadata(&file).map(|m| m.len() > 1_000_000).unwrap_or(false) {
        let _ = std::fs::rename(&file, file.with_extension("log.old"));
    }
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&file) {
        let _ = writeln!(f, "{} {}", library::now_iso(), msg);
    }
}

pub fn autosave_file(p: &Paths) -> PathBuf {
    p.user_data.join("autosave").join("current.json")
}

pub fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(MAIN)
}

/// Runs a snippet in the main window's page (menu commands, progress).
pub fn eval(app: &AppHandle, js: &str) {
    if let Some(w) = main_window(app) {
        let _ = w.eval(js);
    }
}
pub fn send_command(app: &AppHandle, name: &str) {
    eval(app, &format!("window.__sfHostCommand && window.__sfHostCommand({})", json!(name)));
}
/// Leaves the page; the page saves first, while it still can (during the page's own unload
/// a big card can't be sent any more).
pub fn go_to(app: &AppHandle, url: &str) {
    eval(app, &format!("window.__sfBeforeLeave && __sfBeforeLeave(null); location.replace({})", json!(url)));
}

/// Shows a message; returns true when the first button was chosen.
pub fn message(app: &AppHandle, kind: MessageDialogKind, msg: &str, detail: &str, buttons: Option<(&str, &str)>) -> bool {
    let text = if detail.is_empty() { msg.to_string() } else { format!("{msg}\n\n{detail}") };
    let mut b = app.dialog().message(text).title("Spellforge").kind(kind);
    if let Some(w) = main_window(app) {
        b = b.parent(&w);
    }
    if let Some((ok, cancel)) = buttons {
        b = b.buttons(MessageDialogButtons::OkCancelCustom(ok.into(), cancel.into()));
    }
    b.blocking_show()
}

// ------------------------------------------------------------------ menu
fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, label: &str| MenuItemBuilder::with_id(id, label).build(app);
    let file = SubmenuBuilder::new(app, "File")
        .item(&item("cmd:new-from-preset", "New Card from Type…\tCtrl+N")?)
        .separator()
        .item(&item("cmd:save", "Save to Library\tCtrl+S")?)
        .item(&item("cmd:save-file-as", "Save Card File…\tCtrl+Shift+S")?)
        .item(&item("cmd:open-file", "Open Card File…\tCtrl+O")?)
        .separator()
        .item(&item("cmd:export-png", "Export PNG…\tCtrl+E")?)
        .item(&item("cmd:export-jpeg", "Export JPEG…\tCtrl+Shift+E")?)
        .item(&item("cmd:tts-deck", "Tabletop Simulator Deck…\tCtrl+T")?)
        .item(&item("cmd:print-sheets", "Print Sheets (PDF)…\tCtrl+P")?)
        .item(&item("cmd:import-deck", "Import Deck List…\tCtrl+D")?)
        .item(&item("library", "Library…\tCtrl+L")?)
        .separator()
        .item(&item("open-library-folder", "Open Library Folder")?)
        .item(&item("open-exports-folder", "Open Exports Folder")?)
        .item(&item("import-old-cards", "Copy New Cards from the Old Spellforge")?)
        .item(&item("import-old-browser-data", "Copy Frames, Fonts and Settings from the Old Spellforge…")?)
        .separator()
        .item(&item("quit", "Quit")?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&item("cmd:undo", "Undo Card Change\tCtrl+Z")?)
        .item(&item("cmd:redo", "Redo Card Change\tCtrl+Y")?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .build()?;
    let cc = SubmenuBuilder::new(app, "Card Conjurer")
        .item(&item("cc-open-folder", "Open Card Conjurer Folder")?)
        .item(&item("cc-check-updates", "Check for Frame Updates…")?)
        .item(&item("cc-choose-folder", "Use a Different Folder…")?)
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&item("reload", "Reload")?)
        .item(&item("devtools", "Toggle Developer Tools")?)
        .separator()
        .item(&item("zoom-reset", "Actual Size")?)
        .item(&item("zoom-in", "Zoom In")?)
        .item(&item("zoom-out", "Zoom Out")?)
        .item(&item("fullscreen", "Toggle Full Screen")?)
        .build()?;
    let version = app.package_info().version.to_string();
    let help = SubmenuBuilder::new(app, "Help")
        .item(&item("help", "Help and Tutorials\tF1")?)
        .separator()
        .item(&item("updates", "Check for Spellforge Updates…")?)
        .item(&item("open-logs", "Open Log Folder")?)
        .item(&MenuItemBuilder::new(format!("Version {version}")).enabled(false).build(app)?)
        .build()?;
    MenuBuilder::new(app).items(&[&file, &edit, &cc, &view, &help]).build()
}

pub fn on_menu(app: &AppHandle, id: &str) {
    let state = app.state::<AppState>();
    let p = &state.paths;
    if let Some(cmd) = id.strip_prefix("cmd:") {
        return send_command(app, cmd);
    }
    match id {
        "library" => eval(app, "window.spellforgeUI && spellforgeUI.openLibrary()"),
        "help" => eval(app, "window.SpellforgeHelp && SpellforgeHelp.openGuide()"),
        "open-library-folder" => {
            let _ = tauri_plugin_opener::open_path(&state.library_dir, None::<&str>);
        }
        "open-exports-folder" => {
            let _ = tauri_plugin_opener::open_path(exports_dir(p), None::<&str>);
        }
        "open-logs" => {
            let d = p.user_data.join("logs");
            let _ = std::fs::create_dir_all(&d);
            let _ = tauri_plugin_opener::open_path(d, None::<&str>);
        }
        "cc-open-folder" => {
            if let Some(d) = cc_dir(p) {
                let _ = tauri_plugin_opener::open_path(d, None::<&str>);
            }
        }
        "quit" => request_close(app),
        "reload" => native::reload_saving_first(app),
        "devtools" => {
            if let Some(w) = main_window(app) {
                if w.is_devtools_open() {
                    w.close_devtools()
                } else {
                    w.open_devtools()
                }
            }
        }
        "zoom-reset" | "zoom-in" | "zoom-out" => {
            let mut z = state.zoom.lock().unwrap_or_else(|e| e.into_inner());
            *z = match id {
                "zoom-in" => (*z * 1.1).min(3.0),
                "zoom-out" => (*z / 1.1).max(0.3),
                _ => 1.0,
            };
            if let Some(w) = main_window(app) {
                let _ = w.set_zoom(*z);
            }
            write_config(p, json!({ "zoom": *z }));
        }
        "fullscreen" => {
            if let Some(w) = main_window(app) {
                let _ = w.set_fullscreen(!w.is_fullscreen().unwrap_or(false));
            }
        }
        _ => {
            // The rest show dialogs: run them off the UI thread.
            let app = app.clone();
            let id = id.to_string();
            std::thread::spawn(move || match id.as_str() {
                "import-old-cards" => import_old_cards(&app),
                "import-old-browser-data" => {
                    let go = message(
                        &app,
                        MessageDialogKind::Info,
                        "Copy frames, fonts, templates, decks and settings from the old Spellforge?",
                        "Close the old Spellforge first, so its newest changes are included. Things already here are kept; only missing ones are added. The old app isn't changed.",
                        Some(("Copy now", "Cancel")),
                    );
                    if go {
                        let next = editor_url();
                        go_to(&app, &format!("{}/__spellforge/import.html?again=1&next={}", origin(), percent_encoding::utf8_percent_encode(&next, percent_encoding::NON_ALPHANUMERIC)));
                    }
                }
                "cc-check-updates" => check_cc_updates(&app),
                "cc-choose-folder" => {
                    if choose_folder(&app) {
                        go_to(&app, &editor_url());
                    }
                }
                "updates" => updater::check_now(&app),
                _ => {}
            });
        }
    }
}

fn import_old_cards(app: &AppHandle) {
    let state = app.state::<AppState>();
    // Old files are read first; the library is locked only while each card is added.
    let added = migrate::add_new_cards(&state.old_library_dir, &state.library);
    let aside = |h: u64| if h == 0 { String::new() } else { format!(" {h} card{} didn't pass the safety check, so {} kept aside (not loaded) in the library's quarantine folder.", if h == 1 { "" } else { "s" }, if h == 1 { "it is" } else { "they are" }) };
    match added {
        Ok((0, h)) => {
            message(app, MessageDialogKind::Info, "No new cards in the old Spellforge.", &format!("Every card in its library is already here. Cards with the same name are never replaced.{}", aside(h)), None);
        }
        Ok((n, h)) => {
            message(app, MessageDialogKind::Info, &format!("Copied {n} new card{} from the old Spellforge.", if n == 1 { "" } else { "s" }), &format!("The old app's library was only read, not changed.{}", aside(h)), None);
        }
        Err(e) => {
            message(app, MessageDialogKind::Error, "Couldn't copy the cards.", &e.to_string(), None);
        }
    }
}

pub fn choose_folder(app: &AppHandle) -> bool {
    let mut b = app.dialog().file().set_title("Choose your Card Conjurer folder");
    if let Some(w) = main_window(app) {
        b = b.set_parent(&w);
    }
    let Some(dir) = b.blocking_pick_folder().and_then(|f| f.into_path().ok()) else { return false };
    if !ccmanager::is_card_conjurer_dir(&dir) {
        message(app, MessageDialogKind::Error, "That folder does not look like Card Conjurer.", "It should contain creator/index.html and js/creator-*.js.", None);
        return false;
    }
    write_config(&app.state::<AppState>().paths, json!({ "ccDir": dir }));
    true
}

pub fn run_download(app: &AppHandle, git_ref: &str) -> Result<(), String> {
    let state = app.state::<AppState>();
    let dest = state.paths.user_data.join("cardconjurer");
    let handle = app.clone();
    let result = tauri::async_runtime::block_on(ccmanager::download(&dest, git_ref, move |phase, done, total| {
        let p = json!({ "phase": phase, "done": done, "total": total });
        eval(&handle, &format!("window.__sfSetupProgress && window.__sfSetupProgress({p})"));
        if let Some(w) = main_window(&handle) {
            let pct = if total > 0 { Some(done * 100 / total) } else { None };
            let _ = w.set_progress_bar(tauri::window::ProgressBarState { status: Some(tauri::window::ProgressBarStatus::Normal), progress: pct });
        }
    }));
    if let Some(w) = main_window(app) {
        let _ = w.set_progress_bar(tauri::window::ProgressBarState { status: Some(tauri::window::ProgressBarStatus::None), progress: None });
    }
    let dest = result?;
    write_config(&state.paths, json!({ "ccDir": dest }));
    Ok(())
}

fn check_cc_updates(app: &AppHandle) {
    let state = app.state::<AppState>();
    let current = cc_dir(&state.paths).and_then(|d| ccmanager::read_source_info(&d));
    let latest = match tauri::async_runtime::block_on(ccmanager::latest_upstream_ref()) {
        Ok(l) => l,
        Err(e) => {
            message(app, MessageDialogKind::Warning, "Could not reach GitHub.", &e, None);
            return;
        }
    };
    let Some(current) = current else {
        message(app, MessageDialogKind::Info, "Your Card Conjurer folder was not downloaded by Spellforge.", "Update it yourself (for example with git pull), or use Card Conjurer > Use a Different Folder.", None);
        return;
    };
    if current["ref"].as_str() == Some(latest.sha.as_str()) {
        message(app, MessageDialogKind::Info, "Card Conjurer is up to date.", "", None);
        return;
    }
    let go = message(
        app,
        MessageDialogKind::Info,
        "A newer Card Conjurer is available.",
        &format!("Latest: {} ({}).\nThe download is about 4.5 GB. Your cards are stored separately and are not affected.", latest.message, latest.date),
        Some(("Download update", "Cancel")),
    );
    if !go {
        return;
    }
    match run_download(app, &latest.sha) {
        Ok(()) => go_to(app, &editor_url()),
        Err(e) => {
            message(app, MessageDialogKind::Error, "The download didn't finish.", &e, None);
        }
    }
}

/// Closing: let the page save the latest card first (it saves on pagehide), then close.
pub fn request_close(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.closing.load(Ordering::SeqCst) {
        return;
    }
    eval(app, "window.__sfBeforeLeave ? __sfBeforeLeave('close-ready') : fetch('/__host/close-ready', { method: 'POST' })");
    // If the page doesn't answer (stuck drawing a huge card), close anyway after a while.
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(8));
        close_now(&app);
    });
}

pub fn close_now(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.closing.swap(true, Ordering::SeqCst) {
        return;
    }
    write_config(&state.paths, json!({ "lastCleanExit": library::now_iso() }));
    updater::on_exit();
    app.exit(0);
}

/// True while the first-run card copy runs (copying.html waits for it).
pub static COPYING: AtomicBool = AtomicBool::new(false);

/// Pages of this app (the editor, its setup and import pages) and what they load inline.
fn is_own_page(url: &url::Url) -> bool {
    match url.scheme() {
        "cc" | "about" | "data" | "blob" => true,
        "http" => url.host_str() == Some("cc.localhost"),
        _ => false,
    }
}

/// After the window is up: finish the first-run card copy, then bring over earlier versions.
/// Clears COPYING when dropped, so the progress page never waits forever, even if the copy panics.
struct CopyingDone;
impl Drop for CopyingDone {
    fn drop(&mut self) {
        COPYING.store(false, Ordering::SeqCst);
    }
}

fn after_start(app: &AppHandle, copy_pending: bool) {
    let state = app.state::<AppState>();
    let p = &state.paths;
    if copy_pending {
        let copying = CopyingDone;
        // A panic in the copy must not leave the editor on the placeholder library: the library
        // is always reopened from disk below, whatever the copy did. No report is written, so the
        // next start finishes the copy.
        let report = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| migrate::copy_library_once(&state.old_library_dir, &state.library_dir, &p.user_data.join("imported-from-electron.json"))))
            .unwrap_or_else(|_| {
                log(p, "library import stopped by an internal error; it will be finished on the next start");
                None
            });
        copy_from_test_version(p, &state.library_dir);
        match Library::open(&state.library_dir) {
            Ok(lib) => *state.library.lock().unwrap_or_else(|e| e.into_inner()) = lib,
            Err(e) => log(p, &format!("library open after import failed: {e}")),
        }
        drop(copying);
        if let Some(r) = &report {
            log(p, &format!("library import: {r}"));
            if r["found"] == true && r["ok"] != true {
                let detail = format!("Spellforge couldn't copy every card from {}. Nothing was changed there, and it will try again next time. Details are in Help > Open Log Folder.", state.old_library_dir.display());
                std::thread::sleep(std::time::Duration::from_secs(2));
                message(app, MessageDialogKind::Warning, "Some cards weren't copied from the old Spellforge.", &detail, None);
            }
        }
    }
    // Once: say which cards the safety check kept out of the library (the first copy from the old
    // app, a later merge, or the one-time check of a library an earlier test version copied).
    let told = migrate::take_to_tell(&state.library_dir);
    if !told.is_empty() {
        let name = |t: &Value| {
            let k = t["key"].as_str().unwrap_or("");
            match t["kind"].as_str() {
                Some("card") => format!("- {k}"),
                Some("deleted") => format!("- a deleted card ({k})"),
                Some("version") => format!("- an earlier version ({k})"),
                _ => format!("- {k}"),
            }
        };
        let mut list: Vec<String> = told.iter().take(12).map(name).collect();
        if told.len() > 12 {
            list.push(format!("- and {} more", told.len() - 12));
        }
        let n = told.len();
        let detail = format!(
            "{} didn't pass the new safety check (for example a script in its text, or a picture that isn't really a picture), so {} kept out of your library, unchanged, and won't be loaded:

{}

Nothing was deleted. {} in:
{}",
            if n == 1 { "This item" } else { "These items" },
            if n == 1 { "it was" } else { "they were" },
            list.join("\n"),
            if n == 1 { "It is" } else { "They are" },
            migrate::quarantine_dir(&state.library_dir).display()
        );
        log(p, &format!("told: {n} kept aside by the one-time safety check"));
        std::thread::sleep(std::time::Duration::from_secs(2));
        message(app, MessageDialogKind::Info, &format!("Spellforge kept {n} item{} aside", if n == 1 { "" } else { "s" }), &detail, None);
    }
    if read_config(p).get("importedHistory").is_none() && state.old_library_dir.join("history").exists() && state.library_dir != state.old_library_dir {
        let paths = p.clone();
        migrate::copy_history_later(state.old_library_dir.clone(), state.library_dir.clone(), move |r| {
            log(&paths, &format!("history import: {r:?}"));
            if let Ok(n) = r {
                write_config(&paths, json!({ "importedHistory": { "at": library::now_iso(), "files": n } }));
            }
        });
    }
}

/// Debug builds only: SPELLFORGE_TEST_SCRIPT=<file> runs a test script in every page; it reports
/// with POST /__host/test-report (see protocol.rs). Release builds never read it.
fn test_script() -> String {
    if cfg!(debug_assertions) {
        if let Ok(f) = std::env::var("SPELLFORGE_TEST_SCRIPT") {
            return std::fs::read_to_string(f).unwrap_or_default();
        }
    }
    String::new()
}

fn main() {
    let args = automation::Args::parse(std::env::args().skip(1));
    let cli = args.cli();
    if args.automated() || std::env::var_os("SPELLFORGE_DEBUG").is_some() {
        native::attach_console();
    }
    if cli {
        // Scratch folders of earlier command-line runs (the web view may hold one until exit).
        if let Ok(rd) = std::fs::read_dir(std::env::temp_dir()) {
            for e in rd.flatten() {
                let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|d| d.as_secs() > 3600);
                if old && e.file_name().to_string_lossy().starts_with("spellforge-cli-") {
                    let _ = std::fs::remove_dir_all(e.path());
                }
            }
        }
    }
    if let Some(d) = &args.cc_dir {
        // cc_dir() looks here first, as the old app's --cc-dir did.
        std::env::set_var("SPELLFORGE_CC_DIR", std::path::absolute(d).unwrap_or_else(|_| d.into()));
    }
    let mut builder = tauri::Builder::default();
    // One copy of the editor at a time, so two windows never write the same library files
    // (the command-line modes may run beside it, as before).
    if !cli {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = main_window(app) {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }));
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_asynchronous_uri_scheme_protocol("cc", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            // Reused worker threads; a request that panics answers 500 instead of leaving the
            // page waiting (a synchronous call would freeze the editor).
            tauri::async_runtime::spawn_blocking(move || {
                let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| protocol::handle(&app, request))).unwrap_or_else(|_| protocol::failed());
                responder.respond(res);
            });
        })
        .setup(move |app| {
            let started = std::time::Instant::now();
            let handle = app.handle().clone();
            let path = app.path();
            let roaming = path.config_dir()?; // %APPDATA% on Windows
            let documents = path.document_dir().unwrap_or_else(|_| path.home_dir().unwrap_or_default().join("Documents"));
            let pictures = path.picture_dir().unwrap_or_else(|_| documents.clone());
            let user_data = args.user_data.as_ref().map(|d| std::path::absolute(d).unwrap_or_else(|_| d.into())).unwrap_or_else(|| roaming.join("Spellforge App"));
            let paths = Paths { user_data, old_user_data: roaming.join("Spellforge"), documents, pictures };
            std::fs::create_dir_all(&paths.user_data)?;
            {
                let p = paths.clone();
                let default_hook = std::panic::take_hook();
                std::panic::set_hook(Box::new(move |info| {
                    log(&p, &format!("panic: {info}"));
                    default_hook(info);
                }));
            }

            let old_cfg = read_json(&paths.old_user_data.join("config.json"));
            // The old app's library: its own setting first, then paths.json (written by newer old-app
            // builds, read only), then the default folder.
            let old_paths_json: Value = std::fs::read_to_string(paths.old_user_data.join("paths.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
            let old_library_dir = old_cfg
                .get("libraryDir")
                .and_then(|v| v.as_str())
                // paths.json can come from a run with --library-dir, so trust it only if that folder holds a library.
                .or_else(|| old_paths_json.get("library").and_then(|v| v.as_str()).filter(|d| std::path::Path::new(d).join("library.json").is_file()))
                .filter(|d| !d.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| paths.documents.join("Spellforge").join("Library"));
            // The self test and the benchmark save and delete cards: by default they use a library
            // of their own in the temp folder, never the real one.
            let scratch = std::env::temp_dir().join(format!("spellforge-cli-{}", std::process::id()));
            let library_dir = match &args.library_dir {
                Some(d) => std::path::absolute(d).unwrap_or_else(|_| d.into()),
                None if args.selftest || args.bench => scratch.join("Library"),
                None => read_config(&paths).get("libraryDir").and_then(|v| v.as_str()).map(PathBuf::from).unwrap_or_else(|| paths.documents.join("Spellforge App").join("Library")),
            };

            let mut start_url = if cc_dir(&paths).is_some() { editor_url() } else { setup_url() };
            let mut previous_clean_exit = None;
            let mut startup_recovery = None;
            let report_file = paths.user_data.join("imported-from-electron.json");
            // First run: the old app's cards are copied in the background behind a progress page
            // (a big library takes a while); the old folders are only read.
            let copy_pending = !cli && library_dir != old_library_dir && migrate::library_copy_pending(&old_library_dir, &report_file);
            if !cli {
                if !copy_pending {
                    if let Some(r) = migrate::copy_library_once(&old_library_dir, &library_dir, &report_file) {
                        log(&paths, &format!("library import: {r}"));
                    }
                    copy_from_test_version(&paths, &library_dir);
                }
                let new_autosave = autosave_file(&paths);
                let old_autosave = paths.old_user_data.join("autosave").join("current.json");
                // The old app's unsaved card is brought over only if it passes the same check.
                let old_bytes = std::fs::symlink_metadata(&old_autosave).ok().filter(|m| m.is_file() && m.len() <= migrate::MAX_FILE).and_then(|_| std::fs::read(&old_autosave).ok());
                let old_ok = match &old_bytes {
                    Some(b) if !new_autosave.exists() => {
                        let reasons = guard::check_card_bytes(b, "unsaved card");
                        // One that fails is kept aside (whole) like any card.
                        if !reasons.is_empty() {
                            migrate::hold(&library_dir, "unsaved", "unsaved card", "current.json", b, &reasons);
                        }
                        reasons.is_empty()
                    }
                    _ => false,
                };
                if !new_autosave.exists() && old_ok {
                    let _ = std::fs::create_dir_all(new_autosave.parent().unwrap());
                    let _ = std::fs::copy(&old_autosave, &new_autosave);
                }
                // Once: check what an earlier test version copied before this check existed.
                if !copy_pending {
                    if let Some(n) = migrate::check_existing_library_once(&library_dir) {
                        log(&paths, &format!("library safety check: {n} kept aside"));
                    }
                }
                if !config_path(&paths).exists() {
                    if let Some(d) = old_cfg.get("lastExportDir") {
                        write_config(&paths, json!({ "lastExportDir": d }));
                    }
                }
            }

            let library = if copy_pending && !library_dir.join("library.json").exists() { Library::empty(&library_dir) } else { Library::open(&library_dir)? };
            if !cli {
                let cfg = read_config(&paths);
                // Never started before (no entry at all): the auto-save came from the old app, not a crash here.
                previous_clean_exit = match cfg.get("lastCleanExit") {
                    None => Some("9999".into()),
                    Some(v) => v.as_str().map(String::from),
                };
                startup_recovery = std::fs::read_to_string(autosave_file(&paths)).ok().and_then(|t| serde_json::from_str(&t).ok());
                write_config(&paths, json!({ "lastCleanExit": null }));
                // First run: bring over the old app's frames, fonts, templates, decks and settings.
                let old_browser_data = paths.old_user_data.join("Local Storage").exists() || paths.old_user_data.join("IndexedDB").exists();
                let from_old = old_browser_data && read_config(&paths).get("importedBrowserData").is_none();
                // Also, once: My frames, My fonts and templates made only in the test version.
                let from_test = test_webview_profile().is_some_and(|d| d.join("IndexedDB").exists()) && read_config(&paths).get("importedTestBrowserData").is_none();
                if from_old || from_test {
                    start_url = format!(
                        "{}/__spellforge/import.html?old={}&test={}&next={}",
                        origin(),
                        u8::from(from_old),
                        u8::from(from_test),
                        percent_encoding::utf8_percent_encode(&start_url, percent_encoding::NON_ALPHANUMERIC)
                    );
                }
                if copy_pending {
                    COPYING.store(true, Ordering::SeqCst);
                    start_url = format!("{}/__spellforge/copying.html?next={}", origin(), percent_encoding::utf8_percent_encode(&start_url, percent_encoding::NON_ALPHANUMERIC));
                }
            } else if start_url == editor_url() {
                start_url = format!("{}?automation", editor_url());
            }
            let has_cc = cc_dir(&paths).is_some();
            let zoom = if cli { 1.0 } else { read_config(&paths).get("zoom").and_then(|v| v.as_f64()).filter(|z| (0.3..=3.0).contains(z)).unwrap_or(1.0) };
            let menu = build_menu(&handle)?;
            app.on_menu_event(|app, e| on_menu(app, e.id().as_ref()));
            app.manage(AppState {
                paths,
                library: Mutex::new(library),
                library_dir: library_dir.clone(),
                old_library_dir,
                startup_recovery: Mutex::new(startup_recovery),
                previous_clean_exit,
                zoom: Mutex::new(zoom),
                closing: AtomicBool::new(false),
                menu,
                automation: args.automated(),
            });

            let mut wb = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(start_url.parse().unwrap()))
                .title("Spellforge")
                .theme(Some(tauri::Theme::Dark))
                .background_color(tauri::window::Color(0x14, 0x14, 0x19, 0xff))
                .initialization_script(if std::env::var_os("SPELLFORGE_DEBUG").is_some() { "window.__sfDebugConsole = true;" } else { "" })
                .initialization_script(HOST_JS)
                .initialization_script(&test_script())
                // F5, Ctrl+R and Ctrl+Shift+R reload through our own handler, which saves first.
                .browser_accelerator_keys(false)
                .on_navigation(|url| {
                    if is_own_page(url) {
                        return true;
                    }
                    // Anything else opens in the real browser; the editor stays where it is.
                    if matches!(url.scheme(), "http" | "https") {
                        let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
                    }
                    false
                })
                .disable_drag_drop_handler(); // let Card Conjurer's own image drop work
            // Web storage (frames, fonts, settings) follows --user-data; the command-line modes
            // otherwise use a scratch one, so they never write into the app's real storage.
            if let Some(d) = &args.user_data {
                wb = wb.data_directory(std::path::absolute(d).unwrap_or_else(|_| d.into()).join("WebView"));
            } else if cli {
                wb = wb.data_directory(scratch.join("WebView"));
            }
            wb = if cli {
                // Drawn but out of sight, so the page keeps running at full speed (a hidden web
                // view may pause drawing, which the renderer needs).
                wb.inner_size(1400.0, 1000.0).position(-12000.0, -12000.0).skip_taskbar(true).focused(false).decorations(false)
            } else {
                // No system title bar: the page's top bar is the title bar, with our own window
                // buttons (host.js), as in the old app.
                // The shadow draws a white line round the window on Windows 10, so only on 11.
                wb.inner_size(1500.0, 950.0).min_inner_size(900.0, 600.0).decorations(false).shadow(native::windows_11_or_later())
            };
            let window = wb.build()?;
            if zoom != 1.0 {
                let _ = window.set_zoom(zoom);
            }
            let h = handle.clone();
            window.on_window_event(move |e| {
                if let WindowEvent::CloseRequested { api, .. } = e {
                    if !h.state::<AppState>().closing.load(Ordering::SeqCst) {
                        api.prevent_close();
                        request_close(&h);
                    }
                }
            });
            if args.automated() {
                let h = handle.clone();
                let args = args.clone();
                std::thread::spawn(move || {
                    let w = main_window(&h).expect("window");
                    let code = if args.selftest {
                        automation::run_selftest(&w, has_cc, &library_dir)
                    } else if args.bench {
                        automation::run_bench(&w, has_cc, started)
                    } else if args.render.is_some() {
                        automation::run_render(&w, &args, has_cc)
                    } else if args.click_test {
                        automation::run_click_test(&w)
                    } else {
                        automation::run_screenshot(&w, args.screenshot.as_deref().unwrap_or("screenshot.png"))
                    };
                    if !cli {
                        let st = h.state::<AppState>();
                        write_config(&st.paths, json!({ "lastCleanExit": library::now_iso() }));
                    }
                    h.state::<AppState>().closing.store(true, Ordering::SeqCst);
                    h.exit(code);
                    // The scratch folder goes once the web view has let go of it.
                    let _ = std::fs::remove_dir_all(std::env::temp_dir().join(format!("spellforge-cli-{}", std::process::id())));
                });
            } else {
                native::install_watchdog(&handle, &window);
                updater::init(&handle);
                let h = handle.clone();
                std::thread::spawn(move || after_start(&h, copy_pending));
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Spellforge");
}

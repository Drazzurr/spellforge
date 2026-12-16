//! In-app updates for Spellforge, on its own channel. It only looks at GitHub releases
//! tagged app-v* (what build-app.yml publishes). Those are never marked "latest", so the old
//! Electron app's updater (which reads /releases/latest) never sees them, and this one never
//! sees the Electron releases (v0.2.*) or the test builds (test-v*).
//!
//! Like the Electron app: check on launch and every 6 hours, download in the background,
//! offer "Restart now"; otherwise the update installs when the app is closed. The download
//! is checked against the SHA-256 published with it before it is ever run.
use serde_json::Value;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::MessageDialogKind;

const RELEASES: &str = "https://api.github.com/repos/Drazzurr/spellforge/releases?per_page=40";
const TAG_PREFIX: &str = "app-v";

struct Pending {
    version: String,
    installer: PathBuf,
}
static PENDING: Mutex<Option<Pending>> = Mutex::new(None);
static RESTART_AFTER: AtomicBool = AtomicBool::new(false);
static CHECKING: AtomicBool = AtomicBool::new(false);

/// Only the installed app updates itself (not the portable exe, not a build from source).
pub fn enabled() -> bool {
    if cfg!(debug_assertions) || !cfg!(windows) {
        return false;
    }
    std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.join("uninstall.exe").exists())).unwrap_or(false)
}

pub fn parse_version(s: &str) -> Option<(u64, u64, u64)> {
    let mut it = s.trim().trim_start_matches('v').split('.').map(|p| p.parse::<u64>().ok());
    let v = (it.next()??, it.next()??, it.next()??);
    if it.next().is_some() {
        return None;
    }
    Some(v)
}

#[derive(Debug, PartialEq)]
pub struct Release {
    pub version: String,
    pub installer_url: String,
    pub sha_url: Option<String>,
}

/// The newest app build in a GitHub releases list that is newer than `current`.
pub fn newest(releases: &Value, current: &str) -> Option<Release> {
    let cur = parse_version(current)?;
    let mut best: Option<((u64, u64, u64), Release)> = None;
    for r in releases.as_array()? {
        if r["draft"] == true {
            continue;
        }
        let Some(tag) = r["tag_name"].as_str() else { continue };
        let Some(ver) = tag.strip_prefix(TAG_PREFIX) else { continue };
        let Some(v) = parse_version(ver) else { continue };
        if v <= cur || best.as_ref().is_some_and(|(b, _)| *b >= v) {
            continue;
        }
        let name = format!("Spellforge-App-Setup-{ver}.exe");
        let asset = |n: &str| r["assets"].as_array().and_then(|a| a.iter().find(|x| x["name"] == n)).and_then(|x| x["browser_download_url"].as_str()).map(String::from);
        let Some(installer_url) = asset(&name) else { continue };
        best = Some((v, Release { version: ver.to_string(), installer_url, sha_url: asset(&format!("{name}.sha256")) }));
    }
    best.map(|(_, r)| r)
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::Digest;
    sha2::Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

async fn fetch(url: &str) -> Result<reqwest::Response, String> {
    let res = crate::protocol::http().get(url).header("accept", "application/vnd.github+json").send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("GitHub answered {}", res.status()));
    }
    Ok(res)
}

/// Downloads and checks the installer; returns where it was saved.
async fn download(app: &AppHandle, rel: &Release) -> Result<PathBuf, String> {
    let dir = app.state::<crate::AppState>().paths.user_data.join("updates");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join(format!("Spellforge-App-Setup-{}.exe", rel.version));
    let sha_url = rel.sha_url.as_deref().ok_or("this build was published without a checksum, so it isn't installed automatically")?;
    let want = fetch(sha_url).await?.text().await.map_err(|e| e.to_string())?;
    let want = want.split_whitespace().next().unwrap_or_default().to_ascii_lowercase();
    let bytes = fetch(&rel.installer_url).await?.bytes().await.map_err(|e| e.to_string())?;
    if want.len() != 64 || sha256_hex(&bytes) != want {
        return Err("the download didn't match its checksum, so it was thrown away".into());
    }
    let part = file.with_extension("exe.part");
    std::fs::write(&part, &bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&part, &file).map_err(|e| e.to_string())?;
    Ok(file)
}

fn check(app: &AppHandle, manual: bool) {
    if CHECKING.swap(true, Ordering::SeqCst) {
        return;
    }
    let result = (|| -> Result<Option<String>, String> {
        let current = app.package_info().version.to_string();
        let releases: Value = tauri::async_runtime::block_on(async { fetch(RELEASES).await?.json().await.map_err(|e| e.to_string()) })?;
        let Some(rel) = newest(&releases, &current) else { return Ok(None) };
        if PENDING.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|p| p.version == rel.version) {
            return Ok(Some(rel.version));
        }
        let file = tauri::async_runtime::block_on(download(app, &rel))?;
        *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = Some(Pending { version: rel.version.clone(), installer: file });
        Ok(Some(rel.version))
    })();
    CHECKING.store(false, Ordering::SeqCst);
    let paths = &app.state::<crate::AppState>().paths;
    match result {
        Ok(Some(version)) => {
            crate::log(paths, &format!("update {version} ready"));
            let restart = crate::message(
                app,
                MessageDialogKind::Info,
                &format!("Spellforge {version} is ready"),
                "Save your card first if you changed it, then restart to finish updating. If you choose Later, the update installs when you close Spellforge.",
                Some(("Restart now", "Later")),
            );
            if restart {
                RESTART_AFTER.store(true, Ordering::SeqCst);
                crate::request_close(app);
            }
        }
        Ok(None) => {
            if manual {
                crate::message(app, MessageDialogKind::Info, &format!("You have the latest Spellforge ({}).", app.package_info().version), "", None);
            }
        }
        Err(e) => {
            crate::log(paths, &format!("update check failed: {e}"));
            if manual {
                crate::message(app, MessageDialogKind::Warning, "Couldn't check for updates.", &e, None);
            }
        }
    }
}

/// Start-up: clear old downloads, then check after 5 seconds and every 6 hours.
pub fn init(app: &AppHandle) {
    if !enabled() {
        return;
    }
    let dir = app.state::<crate::AppState>().paths.user_data.join("updates");
    let _ = std::fs::remove_dir_all(&dir);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        loop {
            check(&app, false);
            std::thread::sleep(Duration::from_secs(6 * 60 * 60));
        }
    });
}

/// Help > Check for Spellforge Updates…
pub fn check_now(app: &AppHandle) {
    if !enabled() {
        let detail = if cfg!(debug_assertions) {
            "Updates are off when running from source."
        } else {
            "Only the installed app (Spellforge-App-Setup) updates itself. The portable version has to be downloaded again."
        };
        crate::message(app, MessageDialogKind::Info, "Automatic updates aren't available in this copy.", detail, None);
        return;
    }
    check(app, true);
}

/// The app is closing: run a downloaded update (and reopen the app if "Restart now" was chosen).
pub fn on_exit() {
    let Some(p) = PENDING.lock().unwrap_or_else(|e| e.into_inner()).take() else { return };
    let args: &[&str] = if RESTART_AFTER.load(Ordering::SeqCst) { &["/P", "/UPDATE", "/R"] } else { &["/S", "/UPDATE"] };
    let _ = std::process::Command::new(&p.installer).args(args).spawn();
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn versions() {
        assert_eq!(parse_version("0.3.12"), Some((0, 3, 12)));
        assert_eq!(parse_version("v1.2.3"), Some((1, 2, 3)));
        assert_eq!(parse_version("0.3"), None);
        assert_eq!(parse_version("0.3.1.4"), None);
        assert!(parse_version("0.3.10") > parse_version("0.3.9"));
    }

    #[test]
    fn picks_only_newer_app_builds() {
        let asset = |v: &str| json!([{ "name": format!("Spellforge-App-Setup-{v}.exe"), "browser_download_url": format!("https://x/{v}.exe") }, { "name": format!("Spellforge-App-Setup-{v}.exe.sha256"), "browser_download_url": format!("https://x/{v}.sha") }]);
        let test = |v: &str| json!([{ "name": format!("Spellforge-Test-Setup-{v}.exe"), "browser_download_url": "https://x/test.exe" }]);
        let list = json!([
            { "tag_name": "v0.2.140", "prerelease": false, "assets": [{ "name": "Spellforge-Setup-0.2.140.exe", "browser_download_url": "https://x/main.exe" }] },
            { "tag_name": "test-v1.0.99", "assets": test("1.0.99") },
            { "tag_name": "app-v1.0.9", "assets": asset("1.0.9") },
            { "tag_name": "app-v1.0.11", "draft": true, "assets": asset("1.0.11") },
            { "tag_name": "app-v1.0.10", "assets": asset("1.0.10") },
            { "tag_name": "app-v1.0.2", "assets": asset("1.0.2") },
        ]);
        let r = newest(&list, "1.0.3").unwrap();
        assert_eq!(r, Release { version: "1.0.10".into(), installer_url: "https://x/1.0.10.exe".into(), sha_url: Some("https://x/1.0.10.sha".into()) });
        assert_eq!(newest(&list, "1.0.10"), None);
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}

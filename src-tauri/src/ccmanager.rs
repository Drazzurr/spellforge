//! Finds, downloads and updates the local Card Conjurer copy (port of src/main/cc-manager.js).
//! Card Conjurer is never shipped with the app; it is downloaded onto the user's own PC.

use futures_util::StreamExt;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const OWNER: &str = "joshbirnholz";
pub const REPO: &str = "cardconjurer";
/// Known-good upstream commit Spellforge is tested against (same as cc-manager.js).
pub const PINNED_REF: &str = "50961f62af7f3bb5a0f1980e241dfe8254962f35";
const UA: &str = "spellforge-desktop";

/// Only the card creator's files are kept: its page, scripts, card fonts and images.
pub fn is_needed(rel: &str) -> bool {
    let keep = ["creator/", "js/", "css/", "fonts/", "img/"].iter().any(|p| rel.starts_with(p));
    let skip = ["img/samples/", "img/tutorial/"].iter().any(|p| rel.starts_with(p));
    keep && !skip
}

/// A usable Card Conjurer copy has the creator page and engine script.
pub fn is_card_conjurer_dir(dir: &Path) -> bool {
    if !dir.join("creator").join("index.html").exists() {
        return false;
    }
    let re = regex::Regex::new(r"^creator-\d+\.js$").unwrap();
    match fs::read_dir(dir.join("js")) {
        Ok(rd) => rd.filter_map(|e| e.ok()).any(|e| re.is_match(&e.file_name().to_string_lossy())),
        Err(_) => false,
    }
}

pub fn read_source_info(dir: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(dir.join(".spellforge-source.json")).ok()?).ok()
}

pub struct Latest {
    pub sha: String,
    pub date: String,
    pub message: String,
}

pub async fn latest_upstream_ref() -> Result<Latest, String> {
    let url = format!("https://api.github.com/repos/{OWNER}/{REPO}/commits/HEAD");
    let res = reqwest::Client::new()
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", UA)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("GitHub answered {}", res.status().as_u16()));
    }
    let body: Value = res.json().await.map_err(|e| e.to_string())?;
    Ok(Latest {
        sha: body["sha"].as_str().unwrap_or_default().to_string(),
        date: body["commit"]["committer"]["date"].as_str().unwrap_or_default().to_string(),
        message: body["commit"]["message"].as_str().unwrap_or_default().lines().next().unwrap_or_default().to_string(),
    })
}

/// Downloads upstream at `git_ref` and extracts it into `dest`. The download is about
/// 4.5 GB, so it streams to disk. progress(phase, done, total) reports as it goes.
pub async fn download(dest: &Path, git_ref: &str, progress: impl Fn(&str, u64, u64) + Send + Sync + 'static) -> Result<PathBuf, String> {
    let parent = dest.parent().ok_or("bad destination")?.to_path_buf();
    fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    let zip_path = parent.join(format!("cardconjurer-{}.zip", &git_ref[..12.min(git_ref.len())]));
    let tmp_dir = PathBuf::from(format!("{}.partial", dest.display()));

    let url = format!("https://codeload.github.com/{OWNER}/{REPO}/zip/{git_ref}");
    let res = reqwest::Client::new().get(url).header("User-Agent", UA).send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("Download failed: HTTP {}", res.status().as_u16()));
    }
    let total = res.content_length().unwrap_or(0);
    let mut out = std::io::BufWriter::new(fs::File::create(&zip_path).map_err(|e| e.to_string())?);
    let mut done = 0u64;
    let mut last = 0u64;
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        out.write_all(&chunk).map_err(|e| e.to_string())?;
        done += chunk.len() as u64;
        if done - last > 4 * 1024 * 1024 {
            last = done;
            progress("download", done, total);
        }
    }
    out.flush().map_err(|e| e.to_string())?;
    drop(out);
    progress("download", done, total);

    let zp = zip_path.clone();
    let td = tmp_dir.clone();
    let progress = std::sync::Arc::new(progress);
    let p2 = progress.clone();
    tauri::async_runtime::spawn_blocking(move || extract(&zp, &td, |d, t| p2("extract", d, t)))
        .await
        .map_err(|e| e.to_string())??;
    if !is_card_conjurer_dir(&tmp_dir) {
        return Err("The download did not contain a Card Conjurer copy.".into());
    }
    let info = json!({ "owner": OWNER, "repo": REPO, "ref": git_ref, "downloadedAt": crate::library::now_iso() });
    fs::write(tmp_dir.join(".spellforge-source.json"), serde_json::to_string_pretty(&info).unwrap()).map_err(|e| e.to_string())?;
    let old = PathBuf::from(format!("{}.old", dest.display()));
    let _ = fs::remove_dir_all(&old);
    if dest.exists() {
        fs::rename(dest, &old).map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp_dir, dest).map_err(|e| e.to_string())?;
    let _ = fs::remove_dir_all(&old);
    let _ = fs::remove_file(&zip_path);
    Ok(dest.to_path_buf())
}

/// Extracts a GitHub zipball, dropping its single top-level folder and unneeded files.
fn extract(zip_path: &Path, out_dir: &Path, progress: impl Fn(u64, u64)) -> Result<(), String> {
    let _ = fs::remove_dir_all(out_dir);
    let file = fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(std::io::BufReader::new(file)).map_err(|e| e.to_string())?;
    let total = zip.len() as u64;
    for i in 0..zip.len() {
        if i % 200 == 0 {
            progress(i as u64, total);
        }
        let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();
        let rel = name.splitn(2, '/').nth(1).unwrap_or_default().to_string();
        // Only plain relative paths: no "..", backslashes, drive letters or absolute paths.
        if rel.is_empty() || entry.enclosed_name().is_none() || rel.contains('\\') || rel.contains(':') || rel.split('/').any(|p| p == ".." || p == ".") || !is_needed(&rel) {
            continue;
        }
        let target = out_dir.join(&rel);
        if name.ends_with('/') {
            fs::create_dir_all(&target).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(p) = target.parent() {
            fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        let mut f = std::io::BufWriter::new(fs::File::create(&target).map_err(|e| e.to_string())?);
        std::io::copy(&mut entry, &mut f).map_err(|e| e.to_string())?;
    }
    progress(total, total);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_only_creator_files() {
        assert!(is_needed("creator/index.html"));
        assert!(is_needed("img/frames/m15/a.png"));
        assert!(!is_needed("img/samples/x.png"));
        assert!(!is_needed("gallery/index.html"));
    }
}

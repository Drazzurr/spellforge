//! Tauri's build step, plus the new editor's files: editor/ and engine/ (the drawing engine and
//! its WebAssembly core) are copied into OUT_DIR without their tests, dev pages and tools, and
//! editor_page.rs builds them into the app with include_dir!.
use std::fs;
use std::path::{Path, PathBuf};

/// Folders and files that stay out of the app (tests, dev pages, tools, notes).
fn skipped(rel: &Path) -> bool {
    let first = rel.components().next().map(|c| c.as_os_str().to_string_lossy().into_owned()).unwrap_or_default();
    if ["test", "dev", "tools", "node_modules"].contains(&first.as_str()) {
        return true;
    }
    let name = rel.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    name.ends_with(".md") || name == "package.json" || name.starts_with('.')
}

fn copy_tree(from: &Path, to: &Path, base: &Path) {
    let rd = fs::read_dir(from).unwrap_or_else(|e| panic!("build.rs: reading {}: {e}", from.display()));
    for entry in rd.flatten() {
        let path = entry.path();
        let rel = path.strip_prefix(base).unwrap();
        if skipped(rel) {
            continue;
        }
        let target = to.join(entry.file_name());
        if path.is_dir() {
            fs::create_dir_all(&target).unwrap();
            copy_tree(&path, &target, base);
        } else {
            fs::copy(&path, &target).unwrap_or_else(|e| panic!("build.rs: copying {}: {e}", path.display()));
        }
    }
}

fn main() {
    let root = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("..");
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("sf-web");
    let _ = fs::remove_dir_all(&out);
    for dir in ["editor", "engine"] {
        let src = root.join(dir);
        println!("cargo:rerun-if-changed={}", src.display());
        let dst = out.join(dir);
        fs::create_dir_all(&dst).unwrap();
        copy_tree(&src, &dst, &src);
    }
    let wasm = out.join("engine").join("wasm").join("spellforge_wasm_bg.wasm");
    assert!(wasm.is_file(), "build.rs: engine/wasm/spellforge_wasm_bg.wasm is missing (build it with rust/build-wasm.sh)");
    tauri_build::build()
}

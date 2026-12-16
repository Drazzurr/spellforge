//! spellforge: command-line tools on the Spellforge core (used by the desktop app).
//!
//!   spellforge validate [--json] [--assets DIR] FILE...
//!   spellforge import FILE --out DIR [--json]
//!   spellforge render-prep FILE [--index N] [--style STYLE] [--assets DIR] [--out FILE]
//!   spellforge tts PAYLOAD.json --documents DIR
//!   spellforge invoke NAME [ARGS_JSON]
//!
//! Input files are only read, never written.

use serde_json::{json, Map, Value};
use spellforge_core::envelope::{self, Entry, WriteOptions};
use spellforge_core::validate::{self, Severity, ValidateOptions};
use spellforge_core::{api, autoframe, js, layout_data, textcodes, tts};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

const USAGE: &str = "spellforge — Spellforge card tools

  spellforge validate [--json] [--assets DIR] FILE...
      Reads every card in each file (.sfcard, .cardconjurer, card JSON, library exports) and
      reports problems: missing frames, broken data URLs, remote art links, missing images.
      --assets DIR also reports /img/ paths that are not in DIR. Exit code 1 when any card has errors.

  spellforge import FILE --out DIR [--json]
      Writes each card of FILE as its own .sfcard (version 2) in DIR. FILE is not changed;
      existing files in DIR are never overwritten (a number is added to the name).

  spellforge render-prep FILE [--index N] [--style STYLE] [--assets DIR] [--out FILE]
      One card made ready to draw: defaults filled in, layout data settled, auto-frame applied
      (the card's own style, or --style), plus its image list, problems and text tokens, as JSON.

  spellforge tts PAYLOAD.json --documents DIR
      Writes a Tabletop Simulator saved object. PAYLOAD: { name, sheets: [{ file, cols, rows }],
      back: FILE, thumb?: FILE, cards: [{ name, id, back?: { name, id } }] } (paths relative to PAYLOAD).

  spellforge invoke NAME [ARGS_JSON]
      Calls a core function by its JS name with a JSON array of arguments; prints JSON.
";

struct Opts {
    flags: HashSet<String>,
    values: Map<String, Value>,
    rest: Vec<String>,
}

fn parse(args: &[String], with_value: &[&str]) -> Result<Opts, String> {
    let mut o = Opts { flags: HashSet::new(), values: Map::new(), rest: vec![] };
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if let Some(name) = a.strip_prefix("--") {
            if with_value.contains(&name) {
                let v = args.get(i + 1).ok_or_else(|| format!("--{name} needs a value"))?;
                o.values.insert(name.into(), Value::String(v.clone()));
                i += 1;
            } else {
                o.flags.insert(name.into());
            }
        } else {
            o.rest.push(a.clone());
        }
        i += 1;
    }
    Ok(o)
}

fn read_cards(path: &Path) -> Result<Vec<Entry>, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    envelope::read_envelope_str(&text).map_err(|e| format!("{}: {e}", path.display()))
}

/// Every file under DIR as an asset path ("/img/frames/x.png" for DIR/img/frames/x.png).
fn asset_list(dir: &Path) -> Result<HashSet<String>, String> {
    fn walk(base: &Path, d: &Path, out: &mut HashSet<String>) -> std::io::Result<()> {
        for e in fs::read_dir(d)? {
            let p = e?.path();
            if p.is_dir() {
                walk(base, &p, out)?;
            } else if let Ok(rel) = p.strip_prefix(base) {
                let s: Vec<String> = rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
                out.insert(format!("/{}", s.join("/")));
            }
        }
        Ok(())
    }
    let mut out = HashSet::new();
    walk(dir, dir, &mut out).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(out)
}

fn validate_options(o: &Opts) -> Result<ValidateOptions, String> {
    let available = match o.values.get("assets").and_then(Value::as_str) {
        Some(d) => Some(asset_list(Path::new(d))?),
        None => None,
    };
    Ok(ValidateOptions { own_hosts: vec![], available })
}

fn card_title(card: &Value) -> Option<String> {
    let t = card.get("text")?.get("title")?.get("text")?.as_str()?;
    if js::trim(t).is_empty() {
        return None;
    }
    let plain = textcodes::inline_card_name(&json!({ "text": { "title": { "text": t } } }));
    let s = js::trim(&plain).to_string();
    (!s.is_empty()).then_some(s)
}

fn cmd_validate(args: &[String]) -> Result<ExitCode, String> {
    let o = parse(args, &["assets"])?;
    if o.rest.is_empty() {
        return Err("validate: give one or more files".into());
    }
    let vo = validate_options(&o)?;
    let json_out = o.flags.contains("json");
    let mut any_error = false;
    let mut report = vec![];
    for f in &o.rest {
        match read_cards(Path::new(f)) {
            Err(e) => {
                any_error = true;
                if json_out {
                    report.push(json!({ "file": f, "error": e }));
                } else {
                    eprintln!("{e}");
                }
            }
            Ok(entries) => {
                for (i, e) in entries.iter().enumerate() {
                    let problems = validate::validate(&e.card, &vo);
                    any_error |= problems.iter().any(|p| p.severity == Severity::Error);
                    let name = e.key.clone().or_else(|| card_title(&e.card)).unwrap_or_else(|| format!("card {}", i + 1));
                    if json_out {
                        report.push(json!({ "file": f, "index": i, "key": e.key, "name": name, "source": e.source, "problems": problems.iter().map(|p| p.to_value()).collect::<Vec<_>>() }));
                    } else if problems.is_empty() {
                        println!("{f} [{name}]: ok");
                    } else {
                        for p in &problems {
                            let at = if p.path.is_empty() { "(card)" } else { &p.path };
                            println!("{f} [{name}]: {} {} at {at}: {}", p.severity.as_str(), p.code, p.message);
                        }
                    }
                }
            }
        }
    }
    if json_out {
        println!("{}", envelope::to_json_text(&Value::Array(report), "  "));
    }
    Ok(if any_error { ExitCode::from(1) } else { ExitCode::SUCCESS })
}

/// A file name from a card's key or title: no path or control characters, no device names.
fn file_stem(entry: &Entry, i: usize) -> String {
    let raw = entry.key.clone().or_else(|| card_title(&entry.card)).unwrap_or_else(|| format!("card {}", i + 1));
    let name = tts::safe_name(Some(&Value::String(raw)));
    // Windows also refuses names that end in a dot or a space, and a few device names.
    let name = name.trim_end_matches(['.', ' ']).to_string();
    let upper = name.to_uppercase();
    let base = upper.split('.').next().unwrap_or("");
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&base) || ((base.starts_with("COM") || base.starts_with("LPT")) && base.len() == 4 && base.as_bytes()[3].is_ascii_digit());
    if name.is_empty() || reserved {
        format!("card {}", i + 1)
    } else {
        name
    }
}

/// A path in DIR for STEM.EXT that is not taken yet ("name (2).ext", ...).
fn free_path(dir: &Path, stem: &str, ext: &str, taken: &mut HashSet<PathBuf>) -> PathBuf {
    let mut n = 1;
    loop {
        let name = if n == 1 { format!("{stem}.{ext}") } else { format!("{stem} ({n}).{ext}") };
        let p = dir.join(name);
        if !p.exists() && !taken.contains(&p) {
            taken.insert(p.clone());
            return p;
        }
        n += 1;
    }
}

/// Writes a new file; fails if it exists (never replaces a file).
fn write_new(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut f = fs::OpenOptions::new().write(true).create_new(true).open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    f.write_all(bytes).map_err(|e| format!("{}: {e}", path.display()))
}

fn cmd_import(args: &[String]) -> Result<ExitCode, String> {
    let o = parse(args, &["out"])?;
    let [file] = o.rest.as_slice() else { return Err("import: give exactly one file".into()) };
    let out = PathBuf::from(o.values.get("out").and_then(Value::as_str).ok_or("import: --out DIR is needed")?);
    let entries = read_cards(Path::new(file))?;
    fs::create_dir_all(&out).map_err(|e| format!("{}: {e}", out.display()))?;
    let mut taken = HashSet::new();
    let mut written = vec![];
    let saved_at = api::iso_from_ms(api::now_ms());
    for (i, e) in entries.iter().enumerate() {
        // New files only (create_new), so the input can never be replaced, even inside DIR.
        let path = free_path(&out, &file_stem(e, i), "sfcard", &mut taken);
        // Keep what the old file said about its engine; the envelope itself is new.
        let mut engine = Map::new();
        if let Some(Value::Object(old)) = &e.engine {
            for (k, v) in old {
                if k != "name" && k != "version" {
                    engine.insert(k.clone(), v.clone());
                }
            }
        }
        engine.insert("importedFrom".into(), json!(e.source));
        let wo = WriteOptions { saved_at: saved_at.clone(), engine_version: None, engine: Some(engine) };
        let text = envelope::envelope_to_json(&e.card, &wo, "");
        // The card must read back exactly as it was read (run-time image objects aside).
        let mut want = e.card.clone();
        envelope::drop_runtime_images(&mut want);
        let back = envelope::read_envelope_str(&text)?;
        if back.len() != 1 || back[0].card != want {
            return Err(format!("{file}: card {} did not read back the same; stopped before writing it", i + 1));
        }
        write_new(&path, text.as_bytes())?;
        written.push(json!({ "file": path.to_string_lossy(), "key": e.key, "source": e.source }));
        if !o.flags.contains("json") {
            println!("{}", path.display());
        }
    }
    if o.flags.contains("json") {
        println!("{}", envelope::to_json_text(&Value::Array(written), "  "));
    }
    Ok(ExitCode::SUCCESS)
}

fn cmd_render_prep(args: &[String]) -> Result<ExitCode, String> {
    let o = parse(args, &["index", "style", "assets", "out"])?;
    let [file] = o.rest.as_slice() else { return Err("render-prep: give exactly one file".into()) };
    let entries = read_cards(Path::new(file))?;
    let index = match o.values.get("index").and_then(Value::as_str) {
        Some(s) => s.parse::<usize>().map_err(|_| "--index must be a whole number")?,
        None => 0,
    };
    let entry = entries.get(index).ok_or_else(|| format!("{file} has {} cards; there is no card {index}", entries.len()))?;
    let mut card = spellforge_core::card::normalize(&entry.card);
    if let Value::Object(m) = &mut card {
        layout_data::settle_layout_data(m, &[]);
    }
    let style = o.values.get("style").and_then(Value::as_str);
    if let Some(next) = autoframe::auto_frame_card(&card, style, Default::default()) {
        card = next;
    }
    let vo = validate_options(&o)?;
    let problems: Vec<Value> = validate::validate(&card, &vo).iter().map(|p| p.to_value()).collect();
    let images: Vec<Value> = validate::image_refs(&card, &[]).iter().map(|r| r.to_value()).collect();
    let mut text = Map::new();
    if let Some(Value::Object(boxes)) = card.get("text") {
        for k in js::keys(boxes) {
            let b = &boxes[&k];
            if !b.is_object() {
                continue;
            }
            let raw = textcodes::prepare_raw_text(b, &card, &Default::default());
            let check = textcodes::check_text(&raw, js::truthy(b.get("manaCost")), &HashSet::new());
            text.insert(k, json!({ "raw": raw, "tokens": check["tokens"], "problems": check["problems"] }));
        }
    }
    let out = json!({ "key": entry.key, "source": entry.source, "card": card, "images": images, "problems": problems, "text": text });
    let s = envelope::to_json_text(&out, "  ");
    match o.values.get("out").and_then(Value::as_str) {
        Some(p) => {
            let same = matches!((fs::canonicalize(p), fs::canonicalize(file)), (Ok(a), Ok(b)) if a == b);
            if same {
                return Err("render-prep: --out may not be the input file".into());
            }
            fs::write(p, s).map_err(|e| format!("{p}: {e}"))?;
        }
        None => println!("{s}"),
    }
    Ok(ExitCode::SUCCESS)
}

fn cmd_tts(args: &[String]) -> Result<ExitCode, String> {
    let o = parse(args, &["documents"])?;
    let [file] = o.rest.as_slice() else { return Err("tts: give the payload file".into()) };
    let docs = PathBuf::from(o.values.get("documents").and_then(Value::as_str).ok_or("tts: --documents DIR is needed")?);
    let base = Path::new(file).parent().unwrap_or(Path::new("."));
    let text = fs::read_to_string(file).map_err(|e| format!("{file}: {e}"))?;
    let payload: Value = serde_json::from_str(&text).map_err(|e| format!("{file}: {e}"))?;
    let read = |v: Option<&Value>| -> Result<Vec<u8>, String> {
        let p = v.and_then(Value::as_str).ok_or("tts: a picture path is missing in the payload")?;
        let path = base.join(p);
        fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))
    };
    let mut sheets = vec![];
    for s in payload.get("sheets").and_then(Value::as_array).ok_or("tts: the payload needs sheets")? {
        sheets.push(tts::write::Sheet { bytes: read(s.get("file"))?, cols: s.get("cols").cloned().unwrap_or(Value::Null), rows: s.get("rows").cloned().unwrap_or(Value::Null) });
    }
    let thumb = match payload.get("thumb") {
        Some(Value::String(_)) => Some(read(payload.get("thumb"))?),
        _ => None,
    };
    let p = tts::write::Payload { name: payload.get("name").cloned(), sheets, back: read(payload.get("back"))?, thumb, cards: payload.get("cards").cloned().unwrap_or(json!([])) };
    let now = api::now_ms() as u64;
    let r = tts::write::write_saved_object(&docs, &p, now, &mut tts::Guids::new(now ^ std::process::id() as u64)).map_err(|e| e.to_string())?;
    println!("{}", envelope::to_json_text(&json!({ "jsonPath": r.json_path.to_string_lossy(), "imgDir": r.img_dir.to_string_lossy(), "ttsFound": r.tts_found }), "  "));
    Ok(ExitCode::SUCCESS)
}

fn cmd_invoke(args: &[String]) -> Result<ExitCode, String> {
    let name = args.first().ok_or("invoke: give a function name")?;
    let a = args.get(1).map(String::as_str).unwrap_or("[]");
    println!("{}", api::invoke(name, a)?);
    Ok(ExitCode::SUCCESS)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(cmd) = args.first() else {
        print!("{USAGE}");
        return ExitCode::from(2);
    };
    let rest = &args[1..];
    let r = match cmd.as_str() {
        "validate" => cmd_validate(rest),
        "import" => cmd_import(rest),
        "render-prep" => cmd_render_prep(rest),
        "tts" => cmd_tts(rest),
        "invoke" => cmd_invoke(rest),
        "help" | "--help" | "-h" => {
            print!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        "--version" | "version" => {
            println!("spellforge {}", env!("CARGO_PKG_VERSION"));
            return ExitCode::SUCCESS;
        }
        other => Err(format!("unknown command {other}\n\n{USAGE}")),
    };
    match r {
        Ok(code) => code,
        Err(e) => {
            eprintln!("spellforge: {e}");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_names() {
        let e = |key: Option<&str>, title: &str| Entry { key: key.map(String::from), card: json!({ "text": { "title": { "text": title } } }), source: "card", saved_at: None, engine: None, version: None };
        assert_eq!(file_stem(&e(Some("a/b:c"), ""), 0), "abc");
        assert_eq!(file_stem(&e(None, "{i}Bolt{/i}"), 0), "Bolt");
        assert_eq!(file_stem(&e(None, ""), 4), "card 5");
        assert_eq!(file_stem(&e(Some("CON"), ""), 1), "card 2");
        assert_eq!(file_stem(&e(Some("name. "), ""), 1), "name");
    }
}

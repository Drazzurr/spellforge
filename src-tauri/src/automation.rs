//! Command-line modes, ported from the Electron app (src/main/render-cli.js, bench.js and the
//! --screenshot smoke test in main.js). They drive the real editor in a window and run code
//! in its page; the page posts each answer back to /__host/automation-result.
//!
//!   spellforge-test --render cards.json --out out/ [--frame M15Regular-1] [--cards-out dir] [--jpeg]
//!   spellforge-test --selftest [--cc-dir dir] [--library-dir dir]
//!   spellforge-test --bench [--cc-dir dir]
//!   spellforge-test --screenshot shot.png     (SPELLFORGE_SHOT_JS, SPELLFORGE_SHOT_SIZE=WxH)
use base64::Engine;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::WebviewWindow;

/// Command-line flags (same names as the Electron app's src/main/args.js).
#[derive(Default, Debug, Clone)]
pub struct Args {
    pub render: Option<String>,
    pub out: Option<String>,
    pub frame: Option<String>,
    pub cc_dir: Option<String>,
    pub user_data: Option<String>,
    pub cards_out: Option<String>,
    pub jpeg: bool,
    pub screenshot: Option<String>,
    /// --click-test: clicks the window buttons with the real mouse (Windows).
    pub click_test: bool,
    pub selftest: bool,
    pub bench: bool,
    pub library_dir: Option<String>,
}

impl Args {
    pub fn parse<I: IntoIterator<Item = String>>(argv: I) -> Args {
        let mut a = Args::default();
        let mut it = argv.into_iter();
        while let Some(x) = it.next() {
            match x.as_str() {
                "--render" => a.render = it.next(),
                "--out" | "-o" => a.out = it.next(),
                "--frame" => a.frame = it.next(),
                "--cc-dir" => a.cc_dir = it.next(),
                "--user-data" => a.user_data = it.next(),
                "--cards-out" => a.cards_out = it.next(),
                "--jpeg" => a.jpeg = true,
                "--screenshot" => a.screenshot = it.next(),
                "--click-test" => a.click_test = true,
                "--selftest" => a.selftest = true,
                "--bench" => a.bench = true,
                "--library-dir" => a.library_dir = it.next(),
                _ => {}
            }
        }
        a
    }
    /// Runs without the editor's normal start-up (no window for the user, no import, no updates).
    pub fn cli(&self) -> bool {
        self.render.is_some() || self.selftest || self.bench
    }
    pub fn automated(&self) -> bool {
        if self.click_test {
            return true;
        }
        self.cli() || self.screenshot.is_some()
    }
}

// ------------------------------------------------------------------ talking to the page
static SEQ: AtomicU64 = AtomicU64::new(1);
fn waiters() -> &'static Mutex<HashMap<u64, Sender<Value>>> {
    static W: std::sync::OnceLock<Mutex<HashMap<u64, Sender<Value>>>> = std::sync::OnceLock::new();
    W.get_or_init(|| Mutex::new(HashMap::new()))
}

/// An answer from the page (POST /__host/automation-result).
pub fn deliver(v: Value) {
    let Some(id) = v["id"].as_u64() else { return };
    if let Some(tx) = waiters().lock().unwrap_or_else(|e| e.into_inner()).remove(&id) {
        let _ = tx.send(v);
    }
}

/// Runs `code` in the page like Electron's executeJavaScript: the value of its last statement,
/// awaited if it is a promise.
pub fn js(w: &WebviewWindow, code: &str, timeout: Duration) -> Result<Value, String> {
    let id = SEQ.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = channel();
    waiters().lock().unwrap_or_else(|e| e.into_inner()).insert(id, tx);
    let wrapper = format!(
        "(async () => {{ let r; try {{ r = {{ ok: true, value: await (0, eval)({code}) }}; }} catch (e) {{ r = {{ ok: false, error: String((e && e.message) || e) }}; }} \
         let body; try {{ body = JSON.stringify({{ id: {id}, ...r }}); }} catch (e) {{ body = JSON.stringify({{ id: {id}, ok: false, error: 'result is not JSON: ' + e.message }}); }} \
         fetch('/__host/automation-result', {{ method: 'POST', headers: {{ 'content-type': 'application/json' }}, body }}); }})()",
        code = serde_json::to_string(code).unwrap()
    );
    if let Err(e) = w.eval(&wrapper) {
        waiters().lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        return Err(e.to_string());
    }
    let res = rx.recv_timeout(timeout);
    waiters().lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    let v = res.map_err(|_| format!("no answer from the page within {} s", timeout.as_secs()))?;
    if v["ok"] == true {
        Ok(v.get("value").cloned().unwrap_or(Value::Null))
    } else {
        Err(v["error"].as_str().unwrap_or("error").to_string())
    }
}

/// Waits until `expr` is truthy in the page (the page may still be loading).
pub fn wait_for(w: &WebviewWindow, expr: &str, timeout: Duration) -> Result<(), String> {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if let Ok(v) = js(w, &format!("Boolean({expr})"), Duration::from_secs(3)) {
            if v == true {
                return Ok(());
            }
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    Err(format!("Timed out waiting for: {expr}"))
}

fn out(line: &str) {
    use std::io::Write;
    let mut o = std::io::stdout().lock();
    let _ = writeln!(o, "{line}");
    let _ = o.flush();
}

fn safe_name(s: &str) -> String {
    let n: String = s.chars().filter(|c| !"<>:\"/\\|?*{}".contains(*c) && (*c as u32) >= 0x20).collect();
    let n: String = n.trim().chars().take(100).collect();
    if n.is_empty() {
        "card".into()
    } else {
        n
    }
}

fn data_url_bytes(u: &str) -> Result<Vec<u8>, String> {
    let i = u.find(',').ok_or("not a data URL")?;
    base64::engine::general_purpose::STANDARD.decode(&u[i + 1..]).map_err(|e| e.to_string())
}

/// Local art paths become data: URLs so the page can load them.
fn resolve_art(src: &str, base: &Path) -> Result<String, String> {
    if src.is_empty() || src.starts_with("data:") || src.starts_with("http:") || src.starts_with("https:") {
        return Ok(src.to_string());
    }
    let file = base.join(src);
    let mime = mime_guess::from_path(&file).first_raw().unwrap_or("application/octet-stream");
    let bytes = std::fs::read(&file).map_err(|e| format!("{}: {e}", file.display()))?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

const LONG: Duration = Duration::from_secs(180);

// ------------------------------------------------------------------ --render
pub fn run_render(w: &WebviewWindow, args: &Args, has_cc: bool) -> i32 {
    if !has_cc {
        out("error: Card Conjurer folder not found. Pass --cc-dir <folder> or set it up in the app first.");
        return 2;
    }
    let input = std::path::absolute(args.render.as_deref().unwrap_or_default()).unwrap_or_default();
    let raw: Value = match std::fs::read_to_string(&input).map_err(|e| e.to_string()).and_then(|t| serde_json::from_str(&t).map_err(|e| e.to_string())) {
        Ok(v) => v,
        Err(e) => {
            out(&format!("error: {}: {e}", input.display()));
            return 2;
        }
    };
    let items: Vec<Value> = match raw {
        Value::Array(a) => a,
        v => vec![v],
    };
    let many = items.len() > 1;
    let first_name = items.first().and_then(|i| i["name"].as_str()).unwrap_or("card").to_string();
    let out_base = std::path::absolute(args.out.clone().unwrap_or_else(|| if many { "rendered".into() } else { format!("{}.png", safe_name(&first_name)) })).unwrap_or_default();
    if many {
        let _ = std::fs::create_dir_all(&out_base);
    }
    let cards_out = args.cards_out.as_ref().map(|d| std::path::absolute(d).unwrap_or_default());
    if let Some(d) = &cards_out {
        let _ = std::fs::create_dir_all(d);
    }
    if let Err(e) = wait_for(w, "window.__spellforgeReady === true", Duration::from_secs(60)) {
        out(&format!("error: {e}"));
        return 2;
    }
    let jpeg_opt = if args.jpeg { "{type:'image/jpeg',quality:0.92}" } else { "" };
    let base_dir = input.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut failures = 0;
    let mut sfcard_used: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();
    for (i, item) in items.iter().enumerate() {
        let is_cc_card = item["frames"].is_array() && !item["text"].is_null() && item["text"] != false;
        let name = if is_cc_card { item["text"]["title"]["text"].as_str() } else { item["name"].as_str() }.unwrap_or("").to_string();
        let result = (|| -> Result<Value, String> {
            if is_cc_card {
                let code = format!(
                    "spellforge.loadCard({}).then(() => spellforge.exportPNG({jpeg_opt})).then(png => ({{ png, card: spellforge.getCard() }}))",
                    serde_json::to_string(&item.to_string()).unwrap()
                );
                js(w, &code, LONG)
            } else {
                let mut spec = item.clone();
                let art_src = item["art"]["src"].as_str().or(item["art"].as_str()).unwrap_or("");
                let art = resolve_art(art_src, &base_dir)?;
                if let Some(o) = spec.as_object_mut() {
                    if art.is_empty() {
                        o.remove("art");
                    } else {
                        o.insert("art".into(), json!(art));
                    }
                }
                let frame = item["frame"].as_str().or(args.frame.as_deref()).unwrap_or("M15Regular-1");
                let code = format!(
                    "spellforge.importSpec({spec}, {{ frame: {} }}).then(card => spellforge.exportPNG({jpeg_opt}).then(png => ({{ png, card }})))",
                    json!(frame)
                );
                js(w, &code, LONG)
            }
        })();
        let written = result.and_then(|r| {
            let ext = if args.jpeg { "jpg" } else { "png" };
            let file: PathBuf = if many { out_base.join(format!("{:03}-{}.{ext}", i + 1, safe_name(&name))) } else { out_base.clone() };
            std::fs::write(&file, data_url_bytes(r["png"].as_str().unwrap_or_default())?).map_err(|e| e.to_string())?;
            if let Some(d) = &cards_out {
                let payload = json!({ "format": "spellforge-card", "version": 1, "savedAt": crate::library::now_iso(), "engine": { "name": "cardconjurer" }, "card": r["card"] });
                // Two cards with the same name in one run get name.sfcard, name-2.sfcard, ...
                let base = safe_name(&name);
                let mut target = d.join(format!("{base}.sfcard"));
                let mut k = 2;
                while sfcard_used.contains(&target) {
                    target = d.join(format!("{base}-{k}.sfcard"));
                    k += 1;
                }
                sfcard_used.insert(target.clone());
                std::fs::write(&target, serde_json::to_string_pretty(&payload).unwrap()).map_err(|e| e.to_string())?;
            }
            Ok(file)
        });
        match written {
            Ok(f) => out(&format!("ok  {}", f.display())),
            Err(e) => {
                failures += 1;
                out(&format!("err {}: {e}", if name.is_empty() { format!("#{}", i + 1) } else { name }));
            }
        }
    }
    i32::from(failures > 0)
}

// ------------------------------------------------------------------ --selftest
pub fn run_selftest(w: &WebviewWindow, has_cc: bool, library_dir: &Path) -> i32 {
    if !has_cc {
        out("FAIL Card Conjurer folder not found (pass --cc-dir)");
        return 2;
    }
    if let Err(e) = wait_for(w, "window.__spellforgeReady === true", Duration::from_secs(60)) {
        out(&format!("FAIL {e}"));
        return 1;
    }
    let mut all_ok = true;
    let mut check = |name: &str, ok: bool, detail: &str| {
        all_ok &= ok;
        out(&format!("{} {name}{}", if ok { "PASS" } else { "FAIL" }, if detail.is_empty() { String::new() } else { format!(" ({detail})") }));
    };
    let j = |code: &str| js(w, code, LONG).unwrap_or_else(|e| json!({ "__error": e }));
    let is = |code: &str, want: Value| j(code) == want;

    check("bridge loaded", is(r#"typeof spellforge === "object" && spellforge.version === 1"#, json!(true)), "");
    // The new editor (editor/ on engine/) unless the hidden fallback to Card Conjurer's is on.
    if std::env::var("SPELLFORGE_LEGACY_EDITOR").map(|v| !v.is_empty() && v != "0" && !v.eq_ignore_ascii_case("false")).unwrap_or(false) {
        out("SKIP new editor checks (SPELLFORGE_LEGACY_EDITOR is set)");
    } else {
        check("new editor runs", is("typeof spellforgeEditor === 'object' && !document.querySelector('script[src*=\"main-1.js\"],script[src*=\"creator-\"]')", json!(true)), "");
        let cat = j("Promise.resolve(spellforgeEditor.store.catalog).then((c) => !!c && typeof c === 'object')");
        check("frame catalog loads", cat == json!(true), &if cat == json!(true) { String::new() } else { cat.to_string() });
        let core = j("import('/__spellforge/engine/core-wasm.js').then((m) => m.loadCore()).then((c) => c.wasm === true ? 'wasm' : 'js: ' + String(c.loadError && c.loadError.message || c.loadError))");
        check("engine WebAssembly core loads", core == json!("wasm"), &core.to_string());
    }
    j(r#"spellforge.importSpec({ name: 'Selftest Golem', manaCost: '{3}', typeLine: 'Artifact Creature — Golem', rules: 'Vigilance', power: '3', toughness: '3' }, { frame: 'M15Regular-1' })"#);
    check("import spec sets title", is("card.text.title.text", json!("Selftest Golem")), "");
    check("auto frame added frames", j("card.frames.length").as_f64().unwrap_or(0.0) > 0.0, "");

    j("saveCard({ key: 'Selftest Golem', data: spellforge.getCard() })");
    let file = library_dir.join("cards").join("Selftest-Golem.json");
    check("saveCard writes a library file", file.exists(), &file.display().to_string());
    check("cardKeys lists the card", is("JSON.parse(localStorage.getItem('cardKeys')).includes('Selftest Golem')", json!(true)), "");
    check("settings stay in real localStorage", is("localStorage.setItem('sf-test-setting','1'); localStorage.getItem('sf-test-setting') === '1'", json!(true)), "");

    j("card.text.title.text = 'Changed Name'; textEdited && textEdited();");
    j("spellforge.loadCard(localStorage.getItem('Selftest Golem'))");
    check("reload from library restores card", is("card.text.title.text", json!("Selftest Golem")), "");

    let presets = j("spellforge.presets().then(p => p.map(x => x.id))");
    let n = presets.as_array().map(|a| a.len()).unwrap_or(0);
    check("card-type presets load", n >= 25, &format!("{n} types"));
    j("spellforge.applyPreset('planeswalker')");
    check("planeswalker preset applies", is("card.version", json!("planeswalkerRegular")) && is("card.text.title.text", json!("Kaela, Storm Herald")), "");
    j("spellforge.loadCard(localStorage.getItem('Selftest Golem'))");

    let png = j("spellforge.exportPNG()");
    let png = png.as_str().unwrap_or_default();
    check("export PNG", png.starts_with("data:image/png") && png.len() > 100_000, &format!("{} KB", png.len() / 1024));

    j("spellforge.thumbnail().then((t) => spellforgeHost.librarySetThumb('Selftest Golem', t))");
    check("library picture saved", library_dir.join("thumbs").join("Selftest-Golem.jpg").exists(), "");
    check("library list has the picture", is("spellforge.libraryList().then((r) => r.some((x) => x.key === 'Selftest Golem' && String(x.thumb).startsWith('data:image/jpeg')))", json!(true)), "");
    check("Tabletop Simulator exporter loaded", is("typeof spellforgeTTS === 'object' && JSON.stringify(spellforgeTTS.grid(69))", json!(r#"{"cols":10,"rows":7}"#)), "");
    check("sets loaded", is("typeof spellforgeSets === 'object' && spellforgeSets.numberText({ showTotal: true }, 7, 120)", json!("007/120")), "");
    check("print PDF writer", is("new TextDecoder().decode(spellforgeTTS.buildPdf([], [], [215.9, 279.4], true).slice(0, 8))", json!("%PDF-1.4")), "");
    check("deck list parser", is(r#"typeof spellforgeDecks === 'object' && JSON.stringify(spellforgeDecks.parse('4 Lightning Bolt\n1 Sol Ring (CMR) 263').map((e) => [e.count, e.set]))"#, json!(r#"[[4,""],[1,"cmr"]]"#)), "");
    check("TTS saved objects available", is("typeof spellforgeHost.ttsSaveObject === 'function'", json!(true)), "");
    j("spellforge.importScryfall([{ object: 'card', layout: 'normal', lang: 'en', name: 'Selftest Bolt', mana_cost: '{R}', type_line: 'Instant', oracle_text: 'Selftest Bolt deals 3 damage to any target.', colors: ['R'], color_identity: ['R'], set: 'm11', rarity: 'common', collector_number: '149', artist: 'Nobody' }])");
    check("real card import builds a card", is("[card.text.title.text, card.text.type.text, card.frames.some((f) => /Red/.test(f.name))].join('|')", json!("Selftest Bolt|Instant|true")), "");
    j("spellforge.applyPreset('battle')");
    check("battle preview is landscape", is("previewCanvas.width > previewCanvas.height && cardCanvas.width > cardCanvas.height", json!(true)), "");
    j("spellforge.loadCard(localStorage.getItem('Selftest Golem'))");

    j("localStorage.setItem('Selftest Golem', JSON.stringify(spellforge.getCard()))");
    let hist = std::fs::read_dir(library_dir.join("history").join("Selftest-Golem")).map(|d| d.count()).unwrap_or(0);
    check("re-save keeps a history copy", hist >= 1, "");
    // Settings > Backup: export everything to a zip (written, read back and checked by the app),
    // delete the card, import the zip, and the card is back.
    let bk = j(BACKUP_ROUND_TRIP);
    let zip = bk["path"].as_str().map(PathBuf::from);
    let saved = zip.as_ref().and_then(|z| std::fs::metadata(z).ok()).map(|m| m.len());
    let parts = zip.as_ref().and_then(|z| z.parent()).and_then(|d| std::fs::read_dir(d).ok()).map(|d| d.flatten().filter(|e| e.file_name().to_string_lossy().contains(".part-")).count()).unwrap_or(0);
    check(
        "backup zip exports and reads back",
        bk["exported"].as_f64().unwrap_or(0.0) >= 1.0 && saved.is_some() && saved == bk["size"].as_u64() && parts == 0,
        &bk.to_string(),
    );
    check("backup import brings a deleted card back", bk["back"] == json!(true) && bk["cards"].as_f64().unwrap_or(0.0) >= 1.0, "");
    check("importing the same backup again adds nothing", bk["again"] == json!(0), "");
    // Half of a split emoji (an unpaired surrogate) in a card's text is saved as U+FFFD, not
    // dropped: the page sends well-formed JSON and the app refuses a body it can't read.
    let half = j(r#"(() => { const k = 'Selftest Half'; const ok = spellforgeHost.librarySet(k, '{"t":"Half \ud83d"}'); const got = spellforgeHost.libraryGet(k); spellforgeHost.libraryRemove(k); return { ok: ok !== false, got }; })()"#);
    check("text with half an emoji is saved, not lost", half["ok"] == json!(true) && half["got"] == json!("{\"t\":\"Half \u{fffd}\"}"), &half.to_string());
    j("localStorage.removeItem('Selftest Golem')");
    let trash = std::fs::read_dir(library_dir.join("trash")).map(|d| d.count()).unwrap_or(0);
    check("delete moves card to trash", !file.exists() && trash >= 1, "");
    i32::from(!all_ok)
}

/// Settings > Backup in the page: export (no dialog under --selftest), delete the card, import.
const BACKUP_ROUND_TRIP: &str = r#"(async () => {
  for (const f of ['sfm-codec.js', 'sfm-legacy-web.js', 'sfm-zip.js', 'sfm-backup.js', 'backup-zip.js'])
    if (!window.SpellforgeBackupZip) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = '/__spellforge/' + f; s.onload = ok; s.onerror = () => no(new Error(f)); document.head.append(s); });
  const said = [];
  const ctx = {
    A: { platform: 'desktop', autoSave() {} },
    ask: async (title, buttons, detail) => (said.push(`${title}: ${detail || ''}`), 'go'),
    h: (tag, attrs, ...kids) => { const e = document.createElement(tag); if (attrs && attrs.text) e.textContent = attrs.text; for (const k of kids) e.append(k); return e; },
    overlay: () => ({ close() {} }),
    refresh() {},
    toast: (m) => said.push(m),
  };
  const host = window.spellforgeHost;
  const chunks = [];
  const write = host.backupSaveChunk, end = host.backupSaveEnd;
  let path = null;
  host.backupSaveChunk = (id, bytes) => (chunks.push(bytes.slice()), write(id, bytes));
  host.backupSaveEnd = (id) => end(id).then((r) => ((path = r && r.path), r));
  let summary;
  try { summary = await window.SpellforgeBackupZip.exportBackup(ctx); } finally { host.backupSaveChunk = write; host.backupSaveEnd = end; }
  const file = new File(chunks, 'Spellforge backup.zip', { type: 'application/zip' });
  localStorage.removeItem('Selftest Golem');
  const gone = !host.libraryHas('Selftest Golem');
  const counts = await window.SpellforgeBackupZip.importBackup(ctx, file);
  const back = gone && host.libraryHas('Selftest Golem') && JSON.parse(host.libraryGet('Selftest Golem')).text.title.text === 'Selftest Golem';
  const again = await window.SpellforgeBackupZip.importBackup(ctx, file);
  return { exported: summary ? summary.cards : 0, path, size: file.size, back, cards: counts && counts.cards, again: again ? again.cards + again.versions + again.deleted : -1, said: said.slice(-3) };
})()"#;

// ------------------------------------------------------------------ --bench
// Installed in the page: counters for real drawing work and main-thread stalls (as bench.js).
const PROBE: &str = r#"(() => {
  const c = { frames: 0, card: 0, text: 0, longTasks: 0, longMs: 0 };
  const wrap = (ctx, key) => { const f = ctx.clearRect.bind(ctx); ctx.clearRect = (...a) => { if (a[0] === 0 && a[1] === 0) c[key]++; return f(...a); }; };
  wrap(frameContext, 'frames');
  wrap(cardContext, 'card');
  wrap(textContext, 'text');
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) { c.longTasks++; c.longMs += e.duration; } }).observe({ type: 'longtask', buffered: false });
  } catch {}
  window.__bench = {
    reset() { for (const k in c) c[k] = 0; },
    read() { return { ...c, heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null }; },
  };
})()"#;

/// A noisy (incompressible, like a real art scan) 1600x1200 PNG, made in the page.
const NOISE_ART: &str = r#"(() => {
  const w = 1600, h = 1200, cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const cx = cv.getContext('2d'), img = cx.createImageData(w, h); let seed = 12345;
  for (let i = 0; i < img.data.length; i += 4) { for (let k = 0; k < 3; k++) { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; img.data[i + k] = (seed >>> 16) & 255; } img.data[i + 3] = 255; }
  cx.putImageData(img, 0, 0); window.__benchArt = cv.toDataURL('image/png'); return window.__benchArt.length;
})()"#;

pub fn run_bench(w: &WebviewWindow, has_cc: bool, started: Instant) -> i32 {
    if !has_cc {
        out("Card Conjurer folder not found (pass --cc-dir)");
        return 2;
    }
    let deadline = Instant::now() + Duration::from_secs(90);
    loop {
        if js(w, "window.__spellforgeReady === true", Duration::from_secs(3)).map(|v| v == true).unwrap_or(false) {
            break;
        }
        if Instant::now() > deadline {
            out("creator did not become ready");
            return 1;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let mut rows: Vec<(String, u128, Option<Value>)> = vec![("startup (load to ready)".into(), started.elapsed().as_millis(), None)];
    if let Err(e) = js(w, PROBE, LONG) {
        out(&format!("probe failed: {e}"));
        return 1;
    }
    let mut step = |label: &str, code: &str| -> Result<(), String> {
        js(w, "__bench.reset()", LONG)?;
        let t = Instant::now();
        js(w, code, LONG)?;
        js(w, "spellforge.whenIdle()", LONG)?;
        let ms = t.elapsed().as_millis();
        rows.push((label.into(), ms, Some(js(w, "__bench.read()", LONG)?)));
        Ok(())
    };
    let res = (|| -> Result<(), String> {
        step("apply preset: creature", "spellforge.applyPreset('creature')")?;
        step("apply preset: planeswalker", "spellforge.applyPreset('planeswalker')")?;
        step("apply preset: saga", "spellforge.applyPreset('saga')")?;
        step("apply preset: creature again", "spellforge.applyPreset('creature')")?;
        step(
            "type 12 characters into rules text",
            "(async () => { const ta = document.querySelector('#text-editor'); for (const ch of 'Flying, haste') { ta.value += ch; ta.dispatchEvent(new Event('input', { bubbles: true })); textEdited(); await new Promise(r => setTimeout(r, 60)); } })()",
        )?;
        js(w, NOISE_ART, LONG)?;
        step("upload 1600x1200 art", "new Promise(r => { uploadArt(window.__benchArt, 'autoFit'); art.addEventListener('load', () => setTimeout(r, 50), { once: true }); })")?;
        step(
            "25 art nudges + undo snapshots",
            "(async () => { for (let i = 0; i < 25; i++) { const x = document.querySelector('#art-x'); x.value = Number(x.value) + 3; x.dispatchEvent(new Event('input', { bubbles: true })); artEdited(); await new Promise(r => setTimeout(r, 750)); } })()",
        )?;
        step("load saved card from library", "spellforge.loadCard(spellforge.getCard())")?;
        step("export PNG", "spellforge.exportPNG().then(u => u.length)")?;
        Ok(())
    })();
    out("");
    out("action                                   ms   frame-redraws  card-redraws  text-redraws  long-tasks(ms)  heap MB");
    for (label, ms, c) in &rows {
        let col = |k: &str, w: usize| c.as_ref().map(|c| format!("{:>w$}", c[k].as_f64().unwrap_or(0.0) as i64)).unwrap_or_else(|| " ".repeat(w));
        let long = c.as_ref().map(|c| format!("{:>14}", format!("{} ({})", c["longTasks"].as_f64().unwrap_or(0.0) as i64, c["longMs"].as_f64().unwrap_or(0.0).round() as i64))).unwrap_or_else(|| " ".repeat(14));
        let heap = c.as_ref().and_then(|c| c["heapMB"].as_f64()).map(|h| (h as i64).to_string()).unwrap_or_default();
        out(&format!("{label:<38} {ms:>6}   {}  {}  {}  {long}  {heap}", col("frames", 13), col("card", 12), col("text", 12)));
    }
    match res {
        Ok(()) => 0,
        Err(e) => {
            out(&format!("bench stopped: {e}"));
            1
        }
    }
}

// ------------------------------------------------------------------ --screenshot
pub fn run_screenshot(w: &WebviewWindow, file: &str) -> i32 {
    if let Err(e) = wait_for(w, r##"window.__spellforgeReady === true || !!document.querySelector("#download")"##, Duration::from_secs(60)) {
        out(&format!("the editor didn't finish loading: {e}"));
        return 1;
    }
    if let Ok(code) = std::env::var("SPELLFORGE_SHOT_JS") {
        if let Err(e) = js(w, &code, LONG) {
            out(&format!("shot js failed {e}"));
        }
        std::thread::sleep(Duration::from_millis(1500));
    }
    if let Ok(size) = std::env::var("SPELLFORGE_SHOT_SIZE") {
        if let Some((a, b)) = size.split_once('x') {
            if let (Ok(a), Ok(b)) = (a.trim().parse::<f64>(), b.trim().parse::<f64>()) {
                let _ = w.set_min_size(Some(tauri::LogicalSize::new(200.0, 200.0)));
                let _ = w.set_size(tauri::LogicalSize::new(a, b));
                std::thread::sleep(Duration::from_millis(800));
            }
        }
    }
    match crate::native::capture_png(w) {
        Ok(png) => match std::fs::write(std::path::absolute(file).unwrap_or_else(|_| file.into()), png) {
            Ok(()) => 0,
            Err(e) => {
                out(&format!("couldn't write {file}: {e}"));
                1
            }
        },
        Err(e) => {
            out(&format!("screenshot failed: {e}"));
            1
        }
    }
}

/// Clicks Maximize, Restore and Minimize on our own title bar with the real mouse, and checks
/// each did its job (and that the press didn't start a window drag instead).
pub fn run_click_test(w: &WebviewWindow) -> i32 {
    if !cfg!(windows) {
        out("click test: Windows only, skipped");
        return 0;
    }
    if let Err(e) = wait_for(w, r##"window.__spellforgeReady === true || !!document.querySelector("#download")"##, Duration::from_secs(60)) {
        out(&format!("FAIL the editor didn't finish loading: {e}"));
        return 1;
    }
    let _ = w.set_size(tauri::LogicalSize::new(900.0, 650.0));
    let _ = w.set_position(tauri::LogicalPosition::new(40.0, 40.0));
    let _ = w.set_focus();
    std::thread::sleep(Duration::from_millis(800));
    let buttons = |w: &WebviewWindow| -> Option<Vec<(i32, i32)>> {
        let v = js(w, "[...document.querySelectorAll('#sf-winctl button')].map((b) => { const r = b.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })", LONG).ok()?;
        let pos = w.inner_position().ok()?;
        let scale = w.scale_factor().ok()?;
        v.as_array()?.iter().map(|p| Some((pos.x + (p[0].as_f64()? * scale) as i32, pos.y + (p[1].as_f64()? * scale) as i32))).collect()
    };
    let mut fails = 0;
    let mut check = |name: &str, ok: bool| {
        out(&format!("{} {name}", if ok { "PASS" } else { "FAIL" }));
        if !ok {
            fails += 1;
        }
    };
    let Some(b) = buttons(w).filter(|b| b.len() == 3) else {
        out("FAIL window buttons not found");
        return 1;
    };
    let before = w.outer_position().ok();
    crate::native::click_at(b[1].0, b[1].1);
    std::thread::sleep(Duration::from_millis(1200));
    check("maximize button maximizes", w.is_maximized().unwrap_or(false));
    if let Some(b) = buttons(w).filter(|b| b.len() == 3) {
        crate::native::click_at(b[1].0, b[1].1);
        std::thread::sleep(Duration::from_millis(1200));
        check("restore button restores", !w.is_maximized().unwrap_or(true));
        check("the window wasn't dragged", w.outer_position().ok() == before);
    }
    if let Some(b) = buttons(w).filter(|b| b.len() == 3) {
        crate::native::click_at(b[0].0, b[0].1);
        std::thread::sleep(Duration::from_millis(1200));
        check("minimize button minimizes", w.is_minimized().unwrap_or(false));
        let _ = w.unminimize();
    }
    if fails == 0 {
        0
    } else {
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_old_flags() {
        let a = Args::parse(["--render", "c.json", "-o", "out", "--frame", "F", "--cc-dir", "cc", "--jpeg", "--cards-out", "co", "--library-dir", "lib", "--user-data", "ud"].map(String::from));
        assert_eq!(a.render.as_deref(), Some("c.json"));
        assert_eq!(a.out.as_deref(), Some("out"));
        assert_eq!(a.frame.as_deref(), Some("F"));
        assert_eq!(a.cc_dir.as_deref(), Some("cc"));
        assert!(a.jpeg && a.cli());
        assert_eq!(a.cards_out.as_deref(), Some("co"));
        assert_eq!(a.library_dir.as_deref(), Some("lib"));
        assert_eq!(a.user_data.as_deref(), Some("ud"));
        assert!(!Args::parse(["--screenshot", "s.png"].map(String::from)).cli());
        assert!(Args::parse(["--selftest".to_string()]).cli());
    }

    #[test]
    fn names_and_art() {
        assert_eq!(safe_name("A/B: {C}?"), "AB C");
        assert_eq!(safe_name("  "), "card");
        assert_eq!(resolve_art("data:image/png;base64,AA", Path::new(".")).unwrap(), "data:image/png;base64,AA");
        let d = std::env::temp_dir().join(format!("sf-art-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("a.png"), [1u8, 2, 3]).unwrap();
        assert_eq!(resolve_art("a.png", &d).unwrap(), "data:image/png;base64,AQID");
        let _ = std::fs::remove_dir_all(&d);
    }
}

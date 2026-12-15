//! The platform pieces Tauri doesn't wrap: the editor watchdog (reload after a crash, offer to
//! reload when it hangs, as the Electron app's watchRenderer did), page screenshots for
//! --screenshot, and a console for the command-line modes on Windows.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::MessageDialogKind;

/// Windows apps built for the desktop have no console: print to the one we were started from.
pub fn attach_console() {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
        let _ = AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

/// Windows 11 (build 22000) or later. Windows 10 draws a white edge round a window that has
/// no title bar but a shadow.
pub fn windows_11_or_later() -> bool {
    #[cfg(windows)]
    unsafe {
        use windows::Wdk::System::SystemServices::RtlGetVersion;
        use windows::Win32::System::SystemInformation::OSVERSIONINFOW;
        let mut v = OSVERSIONINFOW { dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32, ..Default::default() };
        return RtlGetVersion(&mut v).is_ok() && (v.dwMajorVersion > 10 || (v.dwMajorVersion == 10 && v.dwBuildNumber >= 22000));
    }
    #[allow(unreachable_code)]
    true
}

/// A real left click at a screen point (physical pixels), for --click-test.
pub fn click_at(x: i32, y: i32) {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEINPUT};
        use windows::Win32::UI::WindowsAndMessaging::SetCursorPos;
        let _ = SetCursorPos(x, y);
        std::thread::sleep(Duration::from_millis(150));
        let ev = |flags| INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dwFlags: flags, ..Default::default() } } };
        SendInput(&[ev(MOUSEEVENTF_LEFTDOWN)], std::mem::size_of::<INPUT>() as i32);
        std::thread::sleep(Duration::from_millis(60));
        SendInput(&[ev(MOUSEEVENTF_LEFTUP)], std::mem::size_of::<INPUT>() as i32);
    }
    let _ = (x, y);
}

pub enum Failure {
    /// The page's process ended (crash, out of memory, killed).
    Crashed(String),
    /// The browser itself ended: the window can't come back without a restart.
    #[cfg_attr(not(windows), allow(dead_code))]
    BrowserGone(String),
    Unresponsive,
}

static LAST_CRASH: Mutex<Option<Instant>> = Mutex::new(None);
static ASKING: AtomicBool = AtomicBool::new(false);
/// The next editor load follows a crash or a hang (its reopened card is "recovered").
pub static CRASH_RELOAD: AtomicBool = AtomicBool::new(false);
/// A reload the app asked the page for, done once when the page has saved (or after a wait).
static RELOAD_PENDING: AtomicBool = AtomicBool::new(false);

/// Reloads the editor once the page has saved: asks the page first, and reloads anyway after
/// 3 seconds if the page doesn't answer (a hung page can't save).
pub fn reload_saving_first(app: &AppHandle) {
    RELOAD_PENDING.store(true, Ordering::SeqCst);
    crate::eval(app, "window.__sfBeforeLeave ? __sfBeforeLeave('reload-ready') : fetch('/__host/reload-ready', { method: 'POST' })");
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        reload_now(&app);
    });
}
pub fn reload_now(app: &AppHandle) {
    if RELOAD_PENDING.swap(false, Ordering::SeqCst) {
        if let Some(w) = crate::main_window(app) {
            let _ = w.reload();
        }
    }
}

/// With no system title bar, a page that is gone or stuck leaves the window without buttons:
/// show the system ones until the page is back.
fn system_title_bar(app: &AppHandle) {
    if let Some(w) = crate::main_window(app) {
        let _ = w.set_decorations(true);
    }
}

/// What the watchdog does, the same as the Electron app.
pub fn on_failure(app: &AppHandle, f: Failure) {
    let state = app.state::<crate::AppState>();
    if state.closing.load(Ordering::SeqCst) {
        return;
    }
    match f {
        Failure::Crashed(reason) => {
            crate::log(&state.paths, &format!("renderer gone: {reason}"));
            system_title_bar(app);
            let mut last = LAST_CRASH.lock().unwrap_or_else(|e| e.into_inner());
            // Two crashes within a minute: stop reloading in a loop and tell the user.
            if last.is_some_and(|t| t.elapsed() < Duration::from_secs(60)) {
                let app = app.clone();
                std::thread::spawn(move || {
                    crate::message(&app, MessageDialogKind::Error, "Spellforge's editor keeps closing unexpectedly.", &format!("Reason: {reason}. Your last card is kept in auto-save. Use View > Reload to try again."), None);
                });
                return;
            }
            *last = Some(Instant::now());
            CRASH_RELOAD.store(true, Ordering::SeqCst);
            if let Some(w) = crate::main_window(app) {
                let _ = w.reload();
            }
        }
        Failure::BrowserGone(reason) => {
            crate::log(&state.paths, &format!("browser process gone: {reason}"));
            system_title_bar(app);
            let app = app.clone();
            std::thread::spawn(move || {
                crate::message(&app, MessageDialogKind::Error, "Spellforge Test's web view closed unexpectedly.", "Your last card is kept in auto-save. Close and reopen Spellforge Test to continue.", None);
            });
        }
        Failure::Unresponsive => {
            crate::log(&state.paths, "window unresponsive");
            if ASKING.swap(true, Ordering::SeqCst) {
                return;
            }
            system_title_bar(app);
            let app = app.clone();
            std::thread::spawn(move || {
                let reload = !crate::message(
                    &app,
                    MessageDialogKind::Warning,
                    "Spellforge is taking a long time to respond.",
                    "A very large image or frame may still be drawing. Reloading keeps your card (it is auto-saved).",
                    Some(("Keep waiting", "Reload editor")),
                );
                if reload {
                    CRASH_RELOAD.store(true, Ordering::SeqCst);
                    reload_saving_first(&app);
                }
                ASKING.store(false, Ordering::SeqCst);
            });
        }
    }
}

#[cfg(windows)]
pub fn install_watchdog(app: &AppHandle, w: &WebviewWindow) {
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler};
    use windows::core::Interface;
    let app = app.clone();
    let _ = w.with_webview(move |pv| unsafe {
        let Ok(core) = pv.controller().CoreWebView2() else { return };
        let app2 = app.clone();
        let mut token: i64 = 0;
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            args.ProcessFailedKind(&mut kind)?;
            let mut detail = format!("kind {}", kind.0);
            if let Ok(a2) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                let mut code = 0i32;
                let _ = a2.Reason(&mut reason);
                let _ = a2.ExitCode(&mut code);
                detail = format!("{detail}, reason {}, exit {code}", reason.0);
            }
            let failure = match kind {
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => Some(Failure::Crashed(detail)),
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => Some(Failure::Unresponsive),
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => Some(Failure::BrowserGone(detail)),
                _ => {
                    // GPU and helper processes restart by themselves; just note it.
                    crate::log(&app.state::<crate::AppState>().paths, &format!("web view helper process ended: {detail}"));
                    None
                }
            };
            if let Some(f) = failure {
                on_failure(&app, f);
            }
            Ok(())
        }));
        if let Err(e) = core.add_ProcessFailed(&handler, &mut token) {
            crate::log(&app2.state::<crate::AppState>().paths, &format!("crash watchdog not installed: {e}"));
        }
    });
}

#[cfg(target_os = "linux")]
pub fn install_watchdog(app: &AppHandle, w: &WebviewWindow) {
    use webkit2gtk::{WebViewExt, WebProcessTerminationReason};
    let app = app.clone();
    let _ = w.with_webview(move |pv| {
        let wv = pv.inner();
        let a = app.clone();
        wv.connect_web_process_terminated(move |_, reason| {
            let why = match reason {
                WebProcessTerminationReason::Crashed => "crashed".to_string(),
                WebProcessTerminationReason::ExceededMemoryLimit => "out of memory".to_string(),
                other => format!("{other:?}"),
            };
            on_failure(&a, Failure::Crashed(why));
        });
        let a = app.clone();
        wv.connect_is_web_process_responsive_notify(move |wv| {
            if !wv.is_web_process_responsive() {
                on_failure(&a, Failure::Unresponsive);
            }
        });
    });
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn install_watchdog(_app: &AppHandle, _w: &WebviewWindow) {}

/// A PNG of what the window's page shows now.
#[cfg(windows)]
pub fn capture_png(w: &WebviewWindow) -> Result<Vec<u8>, String> {
    use webview2_com::{CapturePreviewCompletedHandler, Microsoft::Web::WebView2::Win32::*};
    use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};
    use windows::Win32::UI::Shell::SHCreateMemStream;
    let (tx, rx) = std::sync::mpsc::channel::<Result<Vec<u8>, String>>();
    w.with_webview(move |pv| unsafe {
        let tx2 = tx.clone();
        let run = || -> windows::core::Result<()> {
            let core = pv.controller().CoreWebView2()?;
            let stream: IStream = SHCreateMemStream(None).ok_or_else(|| windows::core::Error::from_hresult(windows::Win32::Foundation::E_OUTOFMEMORY))?;
            let s2 = stream.clone();
            let done = CapturePreviewCompletedHandler::create(Box::new(move |hr| {
                let read = || -> windows::core::Result<Vec<u8>> {
                    hr?;
                    s2.Seek(0, STREAM_SEEK_SET, None)?;
                    let mut out = Vec::new();
                    let mut buf = vec![0u8; 1 << 16];
                    loop {
                        let mut n = 0u32;
                        s2.Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut n)).ok()?;
                        if n == 0 {
                            break;
                        }
                        out.extend_from_slice(&buf[..n as usize]);
                    }
                    Ok(out)
                };
                let _ = tx2.send(read().map_err(|e| e.to_string()));
                Ok(())
            }));
            core.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &done)
        };
        if let Err(e) = run() {
            let _ = tx.send(Err(e.to_string()));
        }
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(30)).map_err(|_| "the web view didn't return a picture".to_string())?
}

#[cfg(target_os = "linux")]
pub fn capture_png(w: &WebviewWindow) -> Result<Vec<u8>, String> {
    use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};
    let (tx, rx) = std::sync::mpsc::channel::<Result<Vec<u8>, String>>();
    w.with_webview(move |pv| {
        let tx2 = tx.clone();
        pv.inner().snapshot(SnapshotRegion::Visible, SnapshotOptions::NONE, None::<&webkit2gtk::gio::Cancellable>, move |r| {
            let png = r.map_err(|e| e.to_string()).and_then(|surface| {
                let img = cairo::ImageSurface::try_from(surface).map_err(|_| "not an image surface".to_string())?;
                let mut out = Vec::new();
                img.write_to_png(&mut out).map_err(|e| e.to_string())?;
                Ok(out)
            });
            let _ = tx2.send(png);
        });
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(30)).map_err(|_| "the web view didn't return a picture".to_string())?
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn capture_png(_w: &WebviewWindow) -> Result<Vec<u8>, String> {
    Err("screenshots aren't supported on this system".into())
}

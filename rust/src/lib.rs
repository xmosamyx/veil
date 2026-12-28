//! Veil: a private browser that forgets. Rust around the Chromium engine (CEF).
//! `bootstrap.exe` from CEF, renamed Veil.exe, sets up the sandbox and calls `RunWinMain`.
mod update;
mod app;
mod commands;
#[cfg(feature = "testing")]
mod driver;
mod engine;
mod handlers;
mod render;
mod win;

use cef::*;
use std::path::PathBuf;

/// Exit code for a refused start.
const REFUSED: i32 = 3;
/// Exit code that tells the starter to open the other version.
const SWITCH: i32 = 77;

#[unsafe(no_mangle)]
unsafe extern "C" fn RunWinMain(instance: sys::HINSTANCE, _command: *const u8, _show: i32, sandbox: *mut u8) -> i32 {
    let _ = api_hash(sys::CEF_API_VERSION_LAST, 0);
    let main_args = MainArgs { instance };
    let mut engine_app = engine::VeilApp::new();
    if std::env::args_os().skip(1).any(|a| a.to_string_lossy().starts_with("--type=")) {
        // One of the engine's own sandboxed helpers. Never continues into the browser itself.
        let code = execute_process(Some(&main_args), Some(&mut engine_app), sandbox);
        return if code < 0 { REFUSED } else { code };
    }

    // ---- AI and bot lock ----
    // Command-line switches are how automation tools and AI agents take over a browser. Veil has none.
    if std::env::args_os().len() > 1 { return REFUSED; }
    // These would make the engine write out encryption keys or logs, or change how it runs.
    for (k, _) in std::env::vars_os() {
        let n = k.to_string_lossy().to_ascii_uppercase();
        if n == "SSLKEYLOGFILE" || n.starts_with("CHROME") || n.starts_with("CHROMIUM") || n.starts_with("CEF_") {
            unsafe { std::env::remove_var(&k) };
        }
    }

    win::know_scaling();
    let data = data_folder();
    #[cfg(feature = "testing")]
    driver::trace_crashes();
    let Some(_only) = win::single_instance(&data) else { return 0 };
    let engine_dir = data.join("engine-rust");
    veil_core::store::clear(&engine_dir);
    if std::fs::create_dir_all(&engine_dir).is_err() {
        win::alert("Veil could not start", "Its data folder cannot be written to.");
        return 1;
    }
    let leftovers = match app::start(&data) {
        Ok(clean) => !clean,
        Err(e) => { win::alert("Veil could not start", &e.to_string()); return 1; }
    };
    app::with(|a| a.leftovers = leftovers);

    let version = sys::CHROME_VERSION_MAJOR;
    let settings = Settings {
        no_sandbox: 0,
        command_line_args_disabled: 1,
        remote_debugging_port: 0,
        // An empty cache path keeps cookies, cache and site data in memory.
        cache_path: "".into(),
        root_cache_path: engine_dir.to_string_lossy().as_ref().into(),
        persist_session_cookies: 0,
        user_agent: format!("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{version}.0.0.0 Safari/537.36").as_str().into(),
        accept_language_list: "en-US,en".into(),
        locale: "en-US".into(),
        log_severity: LogSeverity::DISABLE,
        log_file: "NUL".into(), // no log at all
        ..Default::default()
    };
    if initialize(Some(&main_args), Some(&settings), Some(&mut engine_app), sandbox) != 1 {
        win::alert("Veil could not start", "The web engine did not start.");
        return 1;
    }
    run_message_loop();
    stage("loop ended");
    let clean = app::stop();
    stage("let go");
    shutdown();
    stage("shut down");
    let clean = clean || app::sweep_after_exit(&data);
    if !clean {
        win::alert("Veil", &format!("{} Close that app, then start Veil again to delete the copy.", app::STILL_OPEN));
    }
    // The engine's helper processes may take a moment to let go of their files.
    // Its empty log file stays locked until Veil has ended, so that one waits for the next start.
    let end = std::time::Instant::now() + std::time::Duration::from_secs(3);
    while std::time::Instant::now() < end {
        let mut left = 0;
        for e in std::fs::read_dir(&engine_dir).into_iter().flatten().flatten() {
            let p = e.path();
            if e.file_name() == "chrome_debug.log" { continue; }
            let gone = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
            if gone.is_err() { left += 1; }
        }
        if left == 0 { break; }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    if commands::SWITCHING.load(std::sync::atomic::Ordering::Relaxed) { SWITCH } else { 0 }
}

fn stage(_name: &str) {
    #[cfg(feature = "testing")]
    driver::event("stage", serde_json::json!(_name));
}

fn data_folder() -> PathBuf {
    #[cfg(feature = "testing")]
    if let Some(d) = std::env::var_os("VEIL_DATA") { return d.into(); }
    let exe = std::env::current_exe().unwrap_or_default();
    exe.parent().and_then(|p| p.parent()).unwrap_or(std::path::Path::new(".")).join("data")
}

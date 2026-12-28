//! What Veil's own window may ask for. Web pages cannot reach any of this.
use crate::{app::{self, with}, engine::{self, SHARED, later}, win};
use cef::*;
use serde_json::{Value as Json, json};
use std::{path::PathBuf, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}};
use veil_core::{address, store::risky};

/// The user asked for the other version. Only the starter can open it.
pub static SWITCHING: AtomicBool = AtomicBool::new(false);
pub fn can_switch() -> bool { std::env::var_os("VEIL_STARTER").is_some() }

/// Where the answer goes.
#[derive(Clone, Copy)]
pub enum Reply { Window(i32), #[cfg(feature = "testing")] Test(i64) }
impl Reply {
    pub fn send(self, ok: bool, v: Json) {
        match self {
            Reply::Window(id) => app::run_ui(if ok { "ok" } else { "no" }, json!(id), v),
            #[cfg(feature = "testing")]
            Reply::Test(id) => crate::driver::answer(id, ok, v),
        }
    }
    pub fn ok(self) { self.send(true, Json::Null) }
}

pub fn run(name: &str, arg: Json, reply: Reply) {
    let id = with(|a| a.active);
    let page = with(|a| a.current().browser.clone());
    let text = || arg.as_str().unwrap_or("");
    let number = || arg.as_i64().unwrap_or(0) as i32;
    match name {
        "ready" => {
            reply.send(true, with(|a| app::snapshot(a)));
            if with(|a| std::mem::take(&mut a.leftovers)) { later(500, || app::signal("message", json!(format!("{} Close it, then erase again.", app::STILL_OPEN)))); }
            return;
        }
        "bounds" => {
            let n = |k: &str| arg[k].as_f64().unwrap_or(0.0).round().clamp(0.0, 30000.0) as i32;
            app::set_bounds([n("x"), n("y"), n("width"), n("height")]);
        }
        "newTab" => { app::new_tab("", false); app::focus_ui("focus-address"); }
        "selectTab" => app::select(number()),
        "closeTab" => app::close_tab(number()),
        "go" => app::go(id, text()),
        "home" => app::home(id),
        "back" => if let Some(b) = page { b.go_back() },
        "forward" => if let Some(b) = page { b.go_forward() },
        "reload" => app::reload(id),
        "stop" => if let Some(b) = page { b.stop_load() },
        "bookmark" => app::bookmark(id),
        "removeBookmark" => { with(|a| { a.vault.data.bookmarks.retain(|b| b.url != text()); let _ = a.vault.save(); }); app::push(); }
        "useHttp" => {
            if let Some((host, url)) = with(|a| { let t = a.current(); t.error.as_ref().filter(|e| e.can_use_http).map(|e| (e.host.clone(), t.url.clone())) }) {
                SHARED.write().unwrap().insecure.insert(host);
                app::navigate(id, &url.replacen("https:", "http:", 1));
            }
        }
        "setting" => setting(arg["name"].as_str().unwrap_or(""), &arg["value"]),
        "answer" => {
            let q = with(|a| { let t = a.current(); (!t.asks.is_empty()).then(|| t.asks.remove(0)) });
            if let Some((_, q)) = q { app::answer(q, arg == json!(true)); }
            app::push();
        }
        "find" => if let Some(h) = page.and_then(|b| b.host()) {
            match arg["text"].as_str().unwrap_or("") { "" => h.stop_finding(1), t => h.find(Some(&t.into()), 1, 0, (arg["next"] == json!(true)) as i32) }
        },
        "openFile" => return open_file(text(), reply),
        "keepFile" => return keep_file(text(), reply),
        "removeFile" => {
            let d = with(|a| a.downloads.iter().position(|d| d.id == text()).map(|i| a.downloads.remove(i)));
            if let Some(d) = d { app::cancel(&d); d.locker.discard(&d.id); }
            app::push();
        }
        "suggest" => return suggest(text(), reply),
        "erase" => return app::erase(move |m| reply.send(true, json!(m))),
        "minimize" => win::minimize(with(|a| a.hwnd)),
        "maximize" => win::toggle_maximize(with(|a| a.hwnd)),
        "drag" => win::drag(with(|a| a.hwnd), text() == "top"),
        "openUpdate" => { app::new_tab(crate::update::PAGE, false); }
        "switchEngine" if can_switch() => { SWITCHING.store(true, Ordering::Relaxed); reply.ok(); return app::close_all(); }
        "close" => { reply.ok(); return app::close_all(); }
        _ => return reply.send(false, json!("Refused")),
    }
    reply.ok();
}

fn setting(name: &str, value: &Json) {
    let known = with(|a| {
        let s = &mut a.vault.data.settings;
        let flag = match name {
            "blockTrackers" => &mut s.block_trackers, "httpsOnly" => &mut s.https_only, "reduceFingerprint" => &mut s.reduce_fingerprint,
            "encryptedDns" => &mut s.encrypted_dns, "blockDevices" => &mut s.block_devices, "blockScreenshots" => &mut s.block_screenshots, "suggest" => &mut s.suggest, "updates" => &mut s.updates,
            "search" => {
                let Some((n, _)) = address::ENGINES.iter().find(|(n, _)| value == n) else { return false };
                s.search = n.to_string();
                let _ = a.vault.save();
                return true;
            }
            _ => return false,
        };
        let Some(v) = value.as_bool() else { return false };
        *flag = v;
        let _ = a.vault.save();
        true
    });
    if !known { return; }
    let (choices, hwnd) = with(|a| (a.vault.data.settings.clone(), a.hwnd));
    SHARED.write().unwrap().choices = choices.clone();
    if name == "suggest" { app::renew_asker(); }
    if name == "updates" { crate::update::restart(false); }
    if name == "encryptedDns" { engine::apply_dns(); }
    if name == "blockScreenshots" { win::hide_from_capture(hwnd, choices.block_screenshots); }
    app::push();
}

// ---- Search suggestions ---------------------------------------------------------
fn suggest(typed: &str, reply: Reply) {
    let (old, n, s) = with(|a| { a.asked += 1; (a.asking.take(), a.asked, a.vault.data.settings.clone()) });
    if let Some(r) = old { r.cancel(); }
    let Some(url) = s.suggest.then(|| address::suggest_url(&s.search, typed)).flatten() else { return reply.send(true, json!([])) };
    #[cfg(feature = "testing")]
    let url = match std::env::var("VEIL_TEST_SUGGEST") { Ok(to) => format!("{to}{}", url.split_once("q=").unwrap().1), Err(_) => url };
    ask(Question { n, url, typed: typed.into(), reply }, true);
    later(4000, move || {
        if !app::running() { return; }
        if let Some(r) = with(|a| if a.asked == n { a.asking.take() } else { None }) { r.cancel(); } // no effect once finished
    });
}
#[derive(Clone)]
struct Question { n: u32, url: String, typed: String, reply: Reply }
fn ask(q: Question, again: bool) {
    let none = || q.reply.send(true, json!([]));
    // Something newer was typed, or suggestions were switched off or erased meanwhile.
    let Some(mut asker) = with(|a| if a.asked == q.n { a.asker.clone() } else { None }) else { return none() };
    let Some(mut r) = request_create() else { return none() };
    r.set_url(Some(&q.url.as_str().into()));
    use sys::cef_urlrequest_flags_t as F;
    r.set_flags((F::UR_FLAG_DISABLE_CACHE.0 | F::UR_FLAG_STOP_ON_REDIRECT.0 | F::UR_FLAG_NO_RETRY_ON_5XX.0) as _);
    let made = urlrequest_create(Some(&mut r), Some(&mut Answer::new(q.clone(), again, Arc::default())), Some(&mut asker));
    if made.is_none() { return none(); }
    with(|a| a.asking = made);
}
wrap_urlrequest_client! {
    struct Answer { q: Question, again: bool, body: Arc<Mutex<Vec<u8>>> }
    impl UrlrequestClient {
        fn on_download_data(&self, r: Option<&mut Urlrequest>, data: *const u8, n: usize) {
            let mut b = self.body.lock().unwrap();
            if b.len() + n > 65536 { b.clear(); drop(b); if let Some(r) = r { r.cancel(); } return; }
            if n > 0 { b.extend_from_slice(unsafe { std::slice::from_raw_parts(data, n) }); }
        }
        fn on_request_complete(&self, r: Option<&mut Urlrequest>) {
            if !app::running() { return; }
            let Some(r) = r else { return self.q.reply.send(true, json!([])) };
            let status = r.request_status();
            // An encrypted DNS lookup now and then fails on a new connection, so try once more.
            if self.again && status == UrlrequestStatus::FAILED {
                let q = self.q.clone();
                return later(250, move || if app::running() { ask(q, false) });
            }
            let ok = status == UrlrequestStatus::SUCCESS && r.response().is_some_and(|a| a.status() == 200);
            self.q.reply.send(true, json!(if ok { address::suggestions(&self.body.lock().unwrap(), &self.q.typed) } else { vec![] }));
        }
    }
}

fn sealed(id: &str) -> Option<(veil_core::store::Locker, String)> { with(|a| a.downloads.iter().find(|d| d.id == id && d.state == "encrypted").map(|d| (d.locker.clone(), d.name.clone()))) }

fn open_file(id: &str, reply: Reply) {
    let Some((locker, name)) = sealed(id).filter(|(_, n)| !risky(n)) else { return reply.send(true, json!("For safety, programs can only be kept, not opened from here.")) };
    let id = id.to_owned();
    std::thread::spawn(move || {
        let ok = locker.open_copy(&id, &name).is_ok_and(|p| win::open_file(&p));
        engine::ui(move || reply.send(true, json!(if ok { "Opened a decrypted copy. Close the other app before you erase or close Veil, so the copy can be deleted." } else { "Windows could not open this file. You can keep it instead." })));
    });
}
fn keep_file(id: &str, reply: Reply) {
    let Some((_, name)) = sealed(id) else { return reply.ok() };
    let start = win::downloads_folder().join(&name);
    let Some(h) = with(|a| a.ui.clone()).and_then(|u| u.host()) else { return reply.ok() };
    h.run_file_dialog(sys::cef_file_dialog_mode_t::FILE_DIALOG_SAVE.into(), None, Some(&start.to_string_lossy().as_ref().into()), None, Some(&mut Chosen::new(id.into(), reply)));
}
wrap_run_file_dialog_callback! {
    struct Chosen { id: String, reply: Reply }
    impl RunFileDialogCallback {
        fn on_file_dialog_dismissed(&self, paths: Option<&mut CefStringList>) {
            let to = paths.map(std::mem::take).and_then(|p| p.into_iter().next());
            match to { Some(p) => keep_as(&self.id, p.into(), self.reply), None => self.reply.ok() }
        }
    }
}
pub fn keep_as(id: &str, to: PathBuf, reply: Reply) {
    let Some((locker, _)) = sealed(id) else { return reply.ok() };
    let id = id.to_owned();
    std::thread::spawn(move || {
        let ok = locker.decrypt_to(&id, &to).is_ok();
        engine::ui(move || {
            if !ok { return reply.send(true, json!("The file could not be saved there. It is still in Veil.")); }
            locker.discard(&id);
            with(|a| a.downloads.retain(|d| d.id != id));
            app::push();
            reply.send(true, json!(format!("{} saved. Veil no longer encrypts or erases it.", to.file_name().unwrap_or_default().to_string_lossy())));
        });
    });
}

/// A message from a page process. Only Veil's own page, in its own window, is listened to.
pub fn received(b: Option<&mut Browser>, f: Option<&mut Frame>, m: Option<&mut ProcessMessage>) -> i32 {
    let (Some(b), Some(f), Some(m)) = (b, f, m) else { return 0 };
    if engine::text(&m.name()) == "socket" { // a page process stopped a tracker's socket
        let n = b.identifier();
        with(|a| if let Some(t) = a.tabs.iter_mut().find(|t| t.browser.as_ref().is_some_and(|b| b.identifier() == n)) { t.blocked += 1; });
        app::push();
        return 1;
    }
    let own = with(|a| a.ui.as_ref().is_some_and(|u| u.identifier() == b.identifier()));
    if !own || f.is_main() != 1 || !engine::text(&f.url()).starts_with("veil://ui/") || engine::text(&m.name()) != "cmd" { return 0; }
    let Some(l) = m.argument_list() else { return 0 };
    let arg = serde_json::from_str(&engine::text(&l.string(2))).unwrap_or(Json::Null);
    run(&engine::text(&l.string(1)), arg, Reply::Window(l.int(0)));
    1
}

/// Keyboard shortcuts, wherever the focus is. True if Veil used the key.
pub fn shortcut(e: &KeyEvent) -> bool {
    if e.type_ != KeyEventType::RAWKEYDOWN { return false; }
    let (shift, ctrl, alt) = (e.modifiers & 2 != 0, e.modifiers & 4 != 0 && e.modifiers & 8 == 0, e.modifiers & 8 != 0 && e.modifiers & 4 == 0);
    let (id, url, page) = with(|a| { let t = a.current(); (t.id, t.url.clone(), t.browser.clone()) });
    let host = || page.as_ref().and_then(|b| b.host());
    let zoom = |d: f64| if let Some(h) = host() { h.set_zoom_level(if d == 0.0 { 0.0 } else { (h.zoom_level() + d).clamp(-4.0, 6.0) }) };
    let key = e.windows_key_code;
    match key {
        0x2E if ctrl && shift => app::erase(|m| app::signal("message", json!(m))),
        0x09 if ctrl => {
            let next = with(|a| { let n = a.tabs.len(); let i = a.tabs.iter().position(|t| t.id == id).unwrap_or(0); a.tabs[(i + if shift { n - 1 } else { 1 }) % n].id });
            app::select(next);
        }
        0x1B if app::is_fullscreen() => app::exit_fullscreen(),
        0x74 => if !url.is_empty() { app::reload(id) },
        0x25 if alt => if let Some(b) = page { b.go_back() },
        0x27 if alt => if let Some(b) = page { b.go_forward() },
        0xBB | 0x6B if ctrl => zoom(0.5),
        0xBD | 0x6D if ctrl => zoom(-0.5),
        0x30 | 0x60 if ctrl => zoom(0.0),
        k if ctrl && (0x41..=0x5A).contains(&k) => match k as u8 {
            b'T' => { app::new_tab("", false); app::focus_ui("focus-address"); }
            b'W' => app::close_tab(id),
            b'L' => app::focus_ui("focus-address"),
            b'F' if !url.is_empty() => app::focus_ui("find"),
            b'D' if !url.is_empty() => app::bookmark(id),
            b'R' => if !url.is_empty() { app::reload(id) },
            _ => return false,
        },
        _ => return false,
    }
    true
}

pub fn menu(id: i32, p: &ContextMenuParams, m: &MenuModel) {
    m.clear();
    let add = |c: i32, t: &str| { m.add_item(c, Some(&t.into())); };
    let web = |u: String| u.starts_with("https://") || u.starts_with("http://");
    if id > 0 {
        if web(engine::text(&p.link_url())) { add(LINK_TAB, "Open link in new tab"); add(LINK_COPY, "Copy link"); add(LINK_SAVE, "Save link as temporary file"); m.add_separator(); }
        if p.media_type() == sys::cef_context_menu_media_type_t::CM_MEDIATYPE_IMAGE.into() && web(engine::text(&p.source_url())) { add(IMAGE_SAVE, "Save image as temporary file"); m.add_separator(); }
    }
    let selected = !engine::text(&p.selection_text()).is_empty();
    if p.is_editable() == 1 { add(110, "Undo"); add(112, "Cut"); add(113, "Copy"); add(114, "Paste"); add(117, "Select all"); }
    else if selected { add(113, "Copy"); if id > 0 { add(SEARCH, "Search for selection"); } }
    else if id > 0 && m.count() == 0 {
        add(100, "Back"); add(101, "Forward"); add(102, "Reload");
        let (back, forward) = with(|a| { let t = a.current(); (t.back, t.forward) });
        m.set_enabled(100, back as i32); m.set_enabled(101, forward as i32);
    }
}
const LINK_TAB: i32 = 26501; const LINK_COPY: i32 = 26502; const LINK_SAVE: i32 = 26503; const IMAGE_SAVE: i32 = 26504; const SEARCH: i32 = 26505;
pub fn menu_chosen(b: Option<&mut Browser>, p: &ContextMenuParams, command: i32) -> i32 {
    let link = engine::text(&p.link_url());
    let save = |u: &str| if let Some(h) = b.and_then(|b| b.host()) { h.start_download(Some(&u.into())) };
    match command {
        LINK_TAB => { app::new_tab(&link, true); }
        LINK_COPY => win::copy_text(with(|a| a.hwnd), &link),
        LINK_SAVE => save(&link),
        IMAGE_SAVE => save(&engine::text(&p.source_url())),
        SEARCH => {
            let t: String = engine::text(&p.selection_text()).chars().take(500).collect();
            let u = with(|a| address::search_url(&a.vault.data.settings.search, &t));
            app::new_tab(&u, false);
        }
        _ => return 0,
    }
    1
}

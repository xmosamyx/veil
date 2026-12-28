//! Veil's state and tabs. Everything here runs on the engine's main thread.
//! Rule: never call into the engine while `with` holds the state, because the engine may call straight back.
use crate::{engine::{self, SHARED, later}, handlers, win};
use cef::*;
use serde_json::{Value as Json, json};
use std::{cell::RefCell, collections::HashSet, path::Path, time::{SystemTime, UNIX_EPOCH}};
use veil_core::{address, store::{self, Bookmark, Locker, TempFiles, Vault}};
use windows_sys::Win32::Foundation::HWND;

pub const STILL_OPEN: &str = "A decrypted download is still open in another app, so Windows would not let Veil delete it.";

pub enum Ask { Media(MediaAccessCallback, u32), Prompt(PermissionPromptCallback) }
#[derive(Clone)]
pub struct Failure { pub code: i32, pub desc: String, pub host: String, pub can_use_http: bool }
pub struct Tab {
    pub id: i32, pub browser: Option<Browser>, pub hwnd: HWND, creating: bool, queued: Option<String>,
    pub url: String, pub title: String, pub loading: bool, pub blocked: u32, pub error: Option<Failure>, pub icon: String,
    pub back: bool, pub forward: bool, pub asks: Vec<(String, Ask)>, answered: Vec<String>,
}
pub struct Download { pub id: String, pub engine_id: u32, pub name: String, pub state: &'static str, pub got: i64, pub total: i64, pub cancel: Option<DownloadItemCallback>, pub locker: Locker }
pub struct Visit { url: String, title: String, at: u64 }
pub struct App {
    pub hwnd: HWND, pub ui: Option<Browser>, ui_hwnd: HWND, pub tabs: Vec<Tab>, pub active: i32, next: i32, bounds: [i32; 4],
    pub session: Option<RequestContext>, pub asker: Option<RequestContext>, pub asking: Option<Urlrequest>, pub asked: u32, session_ready: bool, pub epoch: u32, seed: String,
    pub vault: Vault, pub files: TempFiles, pub downloads: Vec<Download>, pub history: Vec<Visit>,
    fullscreen: i32, placement: Option<win::Placement>, pushing: bool, closing: bool, alive: HashSet<i32>, pub leftovers: bool, pub update: crate::update::Update,
}
thread_local! { static APP: RefCell<Option<App>> = const { RefCell::new(None) }; }
pub fn with<R>(f: impl FnOnce(&mut App) -> R) -> R { APP.with(|a| f(a.borrow_mut().as_mut().expect("started"))) }
pub fn running() -> bool { try_with(|_| ()).is_some() }
fn try_with<R>(f: impl FnOnce(&mut App) -> R) -> Option<R> { APP.with(|a| a.try_borrow_mut().ok().and_then(|mut a| a.as_mut().map(f))) }

impl App {
    pub fn tab(&mut self, id: i32) -> Option<&mut Tab> { self.tabs.iter_mut().find(|t| t.id == id) }
    pub fn current(&mut self) -> &mut Tab { let id = self.active; self.tab(id).expect("one tab is always active") }
}

// ---- Start and stop -----------------------------------------------------------
pub fn start(data: &Path) -> std::io::Result<bool> {
    let vault = Vault::open(data);
    let (files, clean) = TempFiles::new(data.join("temp-rust"))?;
    SHARED.write().unwrap().choices = vault.data.settings.clone();
    let hwnd = win::create(data);
    win::hide_from_capture(hwnd, vault.data.settings.block_screenshots);
    APP.with(|a| *a.borrow_mut() = Some(App {
        hwnd, ui: None, ui_hwnd: std::ptr::null_mut(), tabs: vec![], active: 0, next: 1, bounds: [0, 84, 800, 600], session: None, asker: None, asking: None, asked: 0, session_ready: false, epoch: 0,
        seed: String::new(), vault, files, downloads: vec![], history: vec![], fullscreen: 0, placement: None, pushing: false, closing: false, alive: HashSet::new(), leftovers: false, update: Default::default(),
    }));
    Ok(clean)
}
/// Called once by the engine when it is ready.
pub fn open_window() {
    new_session();
    new_tab("", false);
    let hwnd = with(|a| a.hwnd);
    let (w, h) = win::client_size(hwnd);
    let info = WindowInfo { runtime_style: RuntimeStyle::ALLOY, ..Default::default() }.set_as_child(sys::HWND(hwnd as _), &Rect { x: 0, y: 0, width: w, height: h });
    let extra = dictionary_value_create();
    if let Some(x) = &extra { x.set_bool(Some(&"own".into()), 1); }
    browser_host_create_browser(Some(&info), Some(&mut handlers::Window::new()), Some(&"veil://ui/".into()), Some(&page_settings()), extra.clone().as_mut(), None);
    win::show(hwnd);
    crate::update::restart(true);
    #[cfg(feature = "testing")]
    crate::driver::listen();
}
fn page_settings() -> BrowserSettings {
    BrowserSettings { background_color: if win::dark() { 0xff141917 } else { 0xfff6f9f7 }, chrome_status_bubble: sys::cef_state_t::STATE_DISABLED.into(), ..Default::default() }
}
pub fn ui_created(b: &Browser) {
    let h = b.host().map(|h| h.window_handle().0 as HWND).unwrap_or(std::ptr::null_mut());
    with(|a| { a.ui = Some(b.clone()); a.ui_hwnd = h; a.alive.insert(b.identifier()); });
    resized();
    b.host().inspect(|h| h.set_focus(1));
}
pub fn close_all() {
    let (first, all) = with(|a| {
        let first = !a.closing;
        a.closing = true;
        let mut v: Vec<Browser> = a.tabs.iter().filter_map(|t| t.browser.clone()).collect();
        v.extend(a.ui.clone());
        (first, v)
    });
    if !first { return; }
    with(|a| std::mem::take(&mut a.downloads)).iter().for_each(cancel);
    for b in all { if let Some(h) = b.host() { h.close_browser(1); } }
    // If the engine hangs, close anyway.
    later(4000, quit_message_loop);
}
pub fn browser_gone(id: i32) {
    #[cfg(feature = "testing")]
    crate::driver::event("stage", json!(format!("browser {id} gone")));
    let done = with(|a| { a.alive.remove(&id); if a.ui.as_ref().is_some_and(|u| u.identifier() == id) { a.ui = None; } a.closing && a.alive.is_empty() });
    if done { quit_message_loop(); }
}
/// Lets go of everything the engine owns and deletes temporary files.
pub fn stop() -> bool {
    if let Some(r) = try_with(|a| a.asking.take()).flatten() { r.cancel(); }
    let Some(mut a) = APP.with(|a| a.borrow_mut().take()) else { return true };
    #[cfg(feature = "testing")]
    crate::driver::let_go();
    let clean = a.files.wipe();
    a.tabs.clear(); a.ui = None; a.session = None; a.asker = None; a.update = Default::default();
    win::destroy(a.hwnd);
    clean
}
pub fn sweep_after_exit(data: &Path) -> bool { store::clear(&data.join("temp-rust")) }

// ---- Session ------------------------------------------------------------------
fn new_session() {
    let epoch = with(|a| { a.epoch += 1; a.session_ready = false; a.seed = veil_core::random_id(); a.history.clear(); a.epoch });
    { let mut s = SHARED.write().unwrap(); s.insecure.clear(); s.pages.clear(); }
    let c = engine::new_session(epoch);
    with(|a| a.session = c);
    renew_asker();
}
/// Suggestions are asked for apart from the pages, without cookies, and only while the user wants them.
pub fn renew_asker() {
    let (old, _, on) = with(|a| { a.asked += 1; (a.asking.take(), a.asker.take(), a.vault.data.settings.suggest) });
    if let Some(r) = old { r.cancel(); }
    if on { let c = engine::new_session(0); with(|a| a.asker = c); }
}
pub fn session_ready(epoch: u32) { if running() { with(|a| if a.epoch == epoch { a.session_ready = true; }); } }

pub fn erase(done: impl FnOnce(&'static str) + 'static) {
    let (old, tabs, downloads) = with(|a| (a.session.take(), std::mem::take(&mut a.tabs), std::mem::take(&mut a.downloads)));
    downloads.iter().for_each(cancel);
    exit_fullscreen();
    for t in tabs { close_page(t); }
    new_session();
    let _ = with(|a| a.files.reset());
    new_tab("", false);
    if let Some(c) = &old {
        if let Some(m) = c.cookie_manager(None) { m.delete_cookies(None, None, None); }
        c.clear_http_cache(Some(&mut engine::Done::new()));
        c.clear_http_auth_credentials(Some(&mut engine::Done::new()));
        c.close_all_connections(Some(&mut engine::Done::new()));
    }
    #[cfg(feature = "testing")]
    crate::driver::keep_old(old.clone());
    drop(old);
    // The engine needs a moment to let go of cancelled downloads before they can be deleted.
    later(400, || {
        if with(|a| a.files.sweep()) { return done("Tabs, cookies, history and downloads erased."); }
        later(1200, || done(if with(|a| a.files.sweep()) { "Tabs, cookies, history and downloads erased." }
            else { "Tabs, cookies and history erased. A decrypted download is still open in another app, so Windows would not let Veil delete it. Close it, then erase again." }));
    });
}

// ---- Tabs ---------------------------------------------------------------------
pub fn new_tab(url: &str, background: bool) -> i32 {
    let id = with(|a| {
        let id = a.next;
        a.next += 1;
        a.tabs.push(Tab { id, browser: None, hwnd: std::ptr::null_mut(), creating: false, queued: None, url: String::new(), title: String::new(), loading: false, blocked: 0, error: None, icon: String::new(), back: false, forward: false, asks: vec![], answered: vec![] });
        if !background { a.active = id; }
        id
    });
    if url.is_empty() { layout(); push(); } else { navigate(id, url); }
    id
}
/// Opens what the user typed: an address or a search.
pub fn go(id: i32, input: &str) {
    if let Some(u) = with(|a| address::to_url(input, &a.vault.data.settings.search)) { navigate(id, &u); }
}
pub fn navigate(id: i32, url: &str) {
    enum Next { Load(Browser), Create, Wait }
    SHARED.write().unwrap().pages.insert(id, engine::Page { top: url.into(), hops: 0 });
    let next = with(|a| {
        let t = a.tab(id)?;
        t.error = None; t.url = url.into(); t.title = url.into(); t.loading = true;
        Some(match (&t.browser, t.creating) {
            (Some(b), _) => Next::Load(b.clone()),
            (None, true) => { t.queued = Some(url.into()); Next::Wait }
            (None, false) => { t.creating = true; Next::Create }
        })
    });
    layout(); push();
    match next {
        Some(Next::Load(b)) => { if let Some(f) = b.main_frame() { f.load_url(Some(&url.into())); } focus_content(); }
        Some(Next::Create) => create_page(id, url.into()),
        _ => {}
    }
}
fn create_page(id: i32, url: String) {
    let ready = with(|a| a.tab(id).is_some().then_some((a.session_ready, a.session.clone(), a.hwnd, a.bounds, a.epoch, if a.vault.data.settings.reduce_fingerprint { a.seed.clone() } else { String::new() })));
    let Some((ready, session, hwnd, b, epoch, seed)) = ready else { return };
    if !ready { return later(10, move || create_page(id, url)); }
    let mut info = WindowInfo { runtime_style: RuntimeStyle::ALLOY, ..Default::default() }.set_as_child(sys::HWND(hwnd as _), &Rect { x: b[0], y: b[1], width: b[2], height: b[3] });
    info.style &= !windows_sys::Win32::UI::WindowsAndMessaging::WS_VISIBLE; // shown by layout() once it is the active tab
    let extra = dictionary_value_create();
    if let Some(x) = &extra { x.set_string(Some(&"seed".into()), Some(&seed.as_str().into())); x.set_bool(Some(&"block".into()), SHARED.read().unwrap().choices.block_trackers as i32); }
    let s = BrowserSettings { background_color: 0xffffffff, ..page_settings() };
    let ok = browser_host_create_browser(Some(&info), Some(&mut handlers::Page::new(id, epoch)), Some(&url.as_str().into()), Some(&s), extra.clone().as_mut(), session.clone().as_mut());
    if ok != 1 { failed(id, 0, "PAGE_CRASHED", &url); }
}
pub fn page_created(id: i32, epoch: u32, b: &Browser) {
    let h = b.host().map(|h| h.window_handle().0 as HWND).unwrap_or(std::ptr::null_mut());
    let known = with(|a| {
        a.alive.insert(b.identifier());
        if a.epoch != epoch || a.closing { return None; }
        let t = a.tab(id)?;
        t.browser = Some(b.clone()); t.hwnd = h; t.creating = false;
        Some(t.queued.take())
    });
    match known {
        None => { b.host().inspect(|h| h.close_browser(1)); } // closed while it was being made
        Some(q) => {
            if let (Some(u), Some(f)) = (q, b.main_frame()) { f.load_url(Some(&u.as_str().into())); }
            layout();
            focus_content();
        }
    }
}
fn close_page(t: Tab) {
    SHARED.write().unwrap().pages.remove(&t.id);
    for (_, ask) in t.asks { answer(ask, false); }
    win::place(t.hwnd, [0; 4], false);
    if let Some(h) = t.browser.and_then(|b| b.host()) { h.close_browser(1); }
}
pub fn close_tab(id: i32) {
    forget_answers(id);
    let gone = with(|a| {
        let i = a.tabs.iter().position(|t| t.id == id)?;
        let t = a.tabs.remove(i);
        if a.active == id && !a.tabs.is_empty() { a.active = a.tabs[i.min(a.tabs.len() - 1)].id; }
        Some((t, a.tabs.is_empty(), a.fullscreen == id))
    });
    let Some((t, empty, full)) = gone else { return };
    if full { exit_fullscreen(); }
    close_page(t);
    if empty { new_tab("", false); }
    layout(); push();
}
pub fn select(id: i32) { if with(|a| { let ok = a.tab(id).is_some(); if ok { a.active = id; } ok }) { layout(); push(); focus_content(); } }
pub fn home(id: i32) {
    // A blank page also stops whatever the old page was doing.
    let b = with(|a| a.tab(id).and_then(|t| {
        t.url.clear(); t.title.clear(); t.icon.clear(); t.error = None; t.blocked = 0; t.queued = None;
        t.browser.clone()
    }));
    if let Some(f) = b.and_then(|b| b.main_frame()) { f.load_url(Some(&"about:blank".into())); }
    layout(); push(); focus_ui("focus-address");
}
pub fn reload(id: i32) {
    let Some((b, bad, url)) = with(|a| a.tab(id).map(|t| (t.browser.clone(), t.error.is_some(), t.url.clone()))) else { return };
    if bad { navigate(id, &url) } else if let Some(b) = b { b.reload() }
}

pub fn page_failed(id: i32, code: i32, desc: &str, url: &str) { failed(id, code, desc, url) }
fn failed(id: i32, code: i32, desc: &str, url: &str) {
    let host = veil_core::rules::host_of(url);
    let choices = SHARED.read().unwrap();
    // A site that only bounces back to HTTP failed at its HTTPS address.
    let upgraded = url.starts_with("http:") && choices.choices.https_only && !veil_core::rules::is_local(&host) && !choices.insecure.contains(&host);
    let url = &if upgraded { url.replacen("http:", "https:", 1) } else { url.to_string() };
    drop(choices);
    with(|a| {
        if a.history.first().is_some_and(|h| h.url == *url) { a.history.remove(0); }
        let https_only = a.vault.data.settings.https_only;
        let Some(t) = a.tab(id) else { return };
        t.url = url.clone(); t.loading = false;
        // Certificate problems never get a way around: they can mean interception.
        let can_use_http = url.starts_with("https:") && https_only && !desc.contains("CERT") && !desc.contains("SSL_PINNED");
        t.error = Some(Failure { code, desc: desc.into(), host, can_use_http });
    });
    layout(); push();
}
/// The page in a tab is now this address.
pub fn visited(id: i32, url: &str) {
    if !url.starts_with("https://") && !url.starts_with("http://") { return; }
    if let Some(p) = SHARED.write().unwrap().pages.get_mut(&id) { p.top = url.into(); p.hops = 0; }
    with(|a| {
        let Some(t) = a.tab(id) else { return };
        if t.url != url { t.title = url.into(); }
        t.url = url.into();
        let title = t.title.clone();
        if a.history.first().is_none_or(|h| h.url != url) {
            let at = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
            a.history.insert(0, Visit { url: url.into(), title, at });
            a.history.truncate(1000);
        }
    });
    layout(); push();
}
pub fn titled(id: i32, title: &str) {
    with(|a| {
        let Some(t) = a.tab(id) else { return };
        if t.url.is_empty() { return; }
        t.title = title.into();
        let url = t.url.clone();
        if let Some(h) = a.history.first_mut() { if h.url == url { h.title = title.into(); } }
    });
    push();
}
pub fn bookmark(id: i32) {
    let saved = with(|a| {
        let Some((url, title)) = a.tab(id).filter(|t| !t.url.is_empty()).map(|t| (t.url.clone(), t.title.clone())) else { return Ok(()) };
        let list = &mut a.vault.data.bookmarks;
        match list.iter().position(|b| b.url == url) { Some(i) => { list.remove(i); } None => list.push(Bookmark { title: if title.is_empty() { url.clone() } else { title }, url }) }
        a.vault.save()
    });
    if saved.is_err() { signal("message", json!("Windows encryption is unavailable, so this bookmark lasts only until you close.")); }
    push();
}

// ---- Permission questions -----------------------------------------------------
pub fn ask(id: i32, text: String, ask: Ask) {
    let mut ask = Some(ask);
    with(|a| if let Some(t) = a.tab(id) { t.asks.push((text, ask.take().unwrap())); });
    if let Some(a) = ask { answer(a, false); }
    push();
}
pub fn answer(ask: Ask, yes: bool) {
    match ask {
        Ask::Media(c, bits) => if yes { c.cont(bits) } else { c.cancel() },
        Ask::Prompt(c) => c.cont(if yes { sys::cef_permission_request_result_t::CEF_PERMISSION_RESULT_ACCEPT } else { sys::cef_permission_request_result_t::CEF_PERMISSION_RESULT_DENY }.into()),
    }
}
pub fn drop_asks(id: i32) {
    let old = with(|a| a.tab(id).map(|t| std::mem::take(&mut t.asks)).unwrap_or_default());
    for (_, a) in old { answer(a, false); }
}

/// The engine remembers answers per site. "Allow once" must not, so they are cleared when the page changes.
pub fn remember_answer(id: i32, origin: &str) { with(|a| if let Some(t) = a.tab(id) { t.answered.push(origin.into()); }); }
pub fn forget_answers(id: i32) {
    let (c, list) = with(|a| (a.session.clone(), a.tab(id).map(|t| std::mem::take(&mut t.answered)).unwrap_or_default()));
    if let Some(c) = c { for o in list { c.set_content_setting(Some(&o.as_str().into()), Some(&o.as_str().into()), ContentSettingTypes::GEOLOCATION, ContentSettingValues::DEFAULT); } }
}

// ---- Downloads ----------------------------------------------------------------
pub fn cancel(d: &Download) { if d.state == "downloading" { if let Some(c) = &d.cancel { c.cancel(); } } }

// ---- Window -------------------------------------------------------------------
pub fn is_fullscreen() -> bool { try_with(|a| a.placement.is_some()).unwrap_or(false) }
pub fn layout() {
    let Some((full, tabs)) = try_with(|a| {
        let r = if a.fullscreen == a.active && a.placement.is_some() { let (w, h) = win::client_size(a.hwnd); [0, 0, w, h] } else { a.bounds };
        (r, a.tabs.iter().map(|t| (t.hwnd, t.id == a.active && !t.url.is_empty() && t.error.is_none())).collect::<Vec<_>>())
    }) else { return };
    // Show the active page before hiding the others, so switching does not flash.
    for (h, _) in tabs.iter().filter(|t| t.1) { win::place(*h, full, true); }
    for (h, _) in tabs.iter().filter(|t| !t.1) { win::place(*h, full, false); }
}
pub fn set_bounds(b: [i32; 4]) { with(|a| a.bounds = b); layout(); }
pub fn resized() {
    let Some((h, ui)) = try_with(|a| (a.hwnd, a.ui_hwnd)) else { return };
    let (w, hh) = win::client_size(h);
    if !ui.is_null() { unsafe { windows_sys::Win32::UI::WindowsAndMessaging::SetWindowPos(ui, windows_sys::Win32::UI::WindowsAndMessaging::HWND_BOTTOM, 0, 0, w, hh, 0x10); } }
    layout();
}
pub fn moved() {
    let Some(v) = try_with(|a| a.tabs.iter().filter_map(|t| t.browser.clone()).chain(a.ui.clone()).collect::<Vec<_>>()) else { return };
    for b in v { if let Some(h) = b.host() { h.notify_move_or_resize_started(); } }
}
pub fn focus_content() {
    let Some(b) = try_with(|a| { let id = a.active; let page = a.tab(id).filter(|t| !t.url.is_empty() && t.error.is_none()).and_then(|t| t.browser.clone()); page.or_else(|| a.ui.clone()) }).flatten() else { return };
    if let Some(h) = b.host() { h.set_focus(1); }
}
pub fn focus_ui(then: &str) {
    if let Some(h) = with(|a| a.ui.clone()).and_then(|u| u.host()) { h.set_focus(1); }
    signal(then, Json::Null);
}
pub fn set_fullscreen(id: i32, on: bool) {
    if on == is_fullscreen() { return; }
    let Some((h, mut saved)) = with(|a| { if on && a.active != id { return None; } a.fullscreen = if on { id } else { 0 }; Some((a.hwnd, a.placement.take())) }) else { return };
    if on { with(|a| a.placement = Some(unsafe { std::mem::zeroed() })); } // the frame is hidden while the size changes
    win::fullscreen(h, &mut saved, on);
    with(|a| a.placement = saved);
    resized();
}
pub fn exit_fullscreen() {
    let b = with(|a| { let id = a.fullscreen; a.tab(id).and_then(|t| t.browser.clone()) });
    if let Some(h) = b.and_then(|b| b.host()) { h.exit_fullscreen(1); }
    set_fullscreen(0, false);
}

// ---- State sent to the window -------------------------------------------------
pub fn push() {
    if with(|a| std::mem::replace(&mut a.pushing, true)) { return; }
    later(30, || {
        let Some(s) = try_with(|a| { a.pushing = false; snapshot(a) }) else { return };
        let title = with(|a| { let t = a.current(); if t.url.is_empty() { "Veil".into() } else { format!("{} - Veil", t.title) } });
        win::title(with(|a| a.hwnd), &title);
        run_ui("state", s, Json::Null);
    });
}
pub fn signal(name: &str, arg: Json) { run_ui("signal", json!(name), arg); }
pub fn run_ui(kind: &str, a: Json, b: Json) {
    if let Some(f) = with(|a| a.ui.clone()).and_then(|u| u.main_frame()) {
        f.execute_java_script(Some(&format!("window.veilReceive?.({},{a},{b})", json!(kind)).as_str().into()), Some(&"veil://ui/".into()), 0);
    }
}
pub fn snapshot(a: &App) -> Json {
    json!({
        "activeId": a.active,
        "tabs": a.tabs.iter().map(|t| json!({
            "id": t.id, "url": t.url, "title": t.title, "loading": t.loading, "blocked": t.blocked, "icon": t.icon, "back": t.back, "forward": t.forward,
            "ask": t.asks.first().map(|x| &x.0),
            "error": t.error.as_ref().map(|e| json!({ "code": e.code, "desc": e.desc, "host": e.host, "canUseHttp": e.can_use_http })),
        })).collect::<Vec<_>>(),
        "settings": a.vault.data.settings,
        "update": a.update.seen(),
        "engine": "Rust", "canSwitch": crate::commands::can_switch(),
        "bookmarks": a.vault.data.bookmarks,
        "history": a.history.iter().take(200).map(|h| json!({ "url": h.url, "title": h.title, "at": h.at })).collect::<Vec<_>>(),
        "downloads": a.downloads.iter().map(|d| json!({ "id": d.id, "name": d.name, "state": d.state, "got": d.got, "total": d.total, "risky": store::risky(&d.name) })).collect::<Vec<_>>(),
    })
}

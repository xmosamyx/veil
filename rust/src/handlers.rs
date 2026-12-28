//! What the engine tells Veil, and what Veil decides for it.
use crate::{app::{self, Ask, Download, with}, commands, engine::{self, BLOCKER, SHARED, opt, text, ui}};
use cef::*;
use serde_json::json;
use sys::cef_resource_type_t as Kind;
use veil_core::{rules::{self, Decision}, store};

// ---- Veil's own window page ---------------------------------------------------
wrap_client! {
    pub struct Window;
    impl Client {
        fn life_span_handler(&self) -> Option<LifeSpanHandler> { Some(WindowLife::new()) }
        fn request_handler(&self) -> Option<RequestHandler> { Some(WindowRequests::new()) }
        fn keyboard_handler(&self) -> Option<KeyboardHandler> { Some(Keys::new()) }
        fn context_menu_handler(&self) -> Option<ContextMenuHandler> { Some(Menu::new(0)) }
        fn drag_handler(&self) -> Option<DragHandler> { Some(NoDrop::new()) }
        fn display_handler(&self) -> Option<DisplayHandler> { Some(WindowDisplay::new()) }
        fn on_process_message_received(&self, b: Option<&mut Browser>, f: Option<&mut Frame>, _from: ProcessId, m: Option<&mut ProcessMessage>) -> i32 { commands::received(b, f, m) }
    }
}
wrap_life_span_handler! {
    struct WindowLife;
    impl LifeSpanHandler {
        fn on_before_popup(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, _id: i32, _u: Option<&CefString>, _n: Option<&CefString>, _d: WindowOpenDisposition, _g: i32, _p: Option<&PopupFeatures>, _w: Option<&mut WindowInfo>, _c: Option<&mut Option<Client>>, _s: Option<&mut BrowserSettings>, _x: Option<&mut Option<DictionaryValue>>, _n2: Option<&mut i32>) -> i32 { 1 }
        fn on_after_created(&self, b: Option<&mut Browser>) { if let Some(b) = b { app::ui_created(b); } }
        fn do_close(&self, b: Option<&mut Browser>) -> i32 { close_child(b) }
        fn on_before_close(&self, b: Option<&mut Browser>) { if let Some(b) = b { app::browser_gone(b.identifier()); } }
    }
}
/// The engine would otherwise close Veil's whole window along with one page.
fn close_child(b: Option<&mut Browser>) -> i32 {
    if let Some(h) = b.and_then(|b| b.host()) {
        let w = h.window_handle().0 as usize;
        engine::later(0, move || crate::win::destroy(w as _));
    }
    1
}
wrap_request_handler! {
    struct WindowRequests;
    impl RequestHandler {
        fn on_before_browse(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, r: Option<&mut Request>, _g: i32, _re: i32) -> i32 { r.is_none_or(|r| text(&r.url()) != "veil://ui/") as i32 }
        fn on_open_urlfrom_tab(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, _u: Option<&CefString>, _d: WindowOpenDisposition, _g: i32) -> i32 { 1 }
        fn resource_request_handler(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, _r: Option<&mut Request>, _n: i32, _d: i32, _i: Option<&CefString>, _x: Option<&mut i32>) -> Option<ResourceRequestHandler> { Some(OnlyOwn::new()) }
    }
}
wrap_resource_request_handler! {
    struct OnlyOwn;
    impl ResourceRequestHandler {
        fn on_before_resource_load(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, r: Option<&mut Request>, _c: Option<&mut Callback>) -> ReturnValue {
            if r.is_some_and(|r| { let u = text(&r.url()); u.starts_with("veil://ui/") || u.starts_with("data:") }) { ReturnValue::CONTINUE } else { ReturnValue::CANCEL }
        }
    }
}
wrap_drag_handler! { struct NoDrop; impl DragHandler { fn on_drag_enter(&self, _b: Option<&mut Browser>, d: Option<&mut DragData>, _m: DragOperationsMask) -> i32 { d.is_none_or(|d| d.is_fragment() != 1) as i32 } } }
wrap_display_handler! {
    struct WindowDisplay;
    impl DisplayHandler {
        fn on_console_message(&self, _b: Option<&mut Browser>, _l: LogSeverity, m: Option<&CefString>, _s: Option<&CefString>, _n: i32) -> i32 {
            #[cfg(feature = "testing")]
            crate::driver::event("console", json!(opt(m)));
            let _ = m;
            1
        }
    }
}

// ---- Web pages ----------------------------------------------------------------
wrap_client! {
    pub struct Page { tab: i32, epoch: u32 }
    impl Client {
        fn life_span_handler(&self) -> Option<LifeSpanHandler> { Some(PageLife::new(self.tab, self.epoch)) }
        fn load_handler(&self) -> Option<LoadHandler> { Some(PageLoad::new(self.tab)) }
        fn display_handler(&self) -> Option<DisplayHandler> { Some(PageDisplay::new(self.tab)) }
        fn request_handler(&self) -> Option<RequestHandler> { Some(PageRequests::new(self.tab)) }
        fn download_handler(&self) -> Option<DownloadHandler> { Some(Downloads::new(self.epoch)) }
        fn permission_handler(&self) -> Option<PermissionHandler> { Some(Permissions::new(self.tab)) }
        fn find_handler(&self) -> Option<FindHandler> { Some(Found::new()) }
        fn keyboard_handler(&self) -> Option<KeyboardHandler> { Some(Keys::new()) }
        fn context_menu_handler(&self) -> Option<ContextMenuHandler> { Some(Menu::new(self.tab)) }
        fn on_process_message_received(&self, b: Option<&mut Browser>, f: Option<&mut Frame>, _from: ProcessId, m: Option<&mut ProcessMessage>) -> i32 { commands::received(b, f, m) }
    }
}
fn is_web(u: &str) -> bool { u.starts_with("https://") || u.starts_with("http://") }
fn open_from_page(url: String, gesture: i32, to: WindowOpenDisposition) {
    // New windows open as tabs, and only when the user clicked or typed.
    if gesture == 1 && is_web(&url) { engine::later(0, move || { app::new_tab(&url, to == WindowOpenDisposition::NEW_BACKGROUND_TAB); }); }
}
wrap_life_span_handler! {
    struct PageLife { tab: i32, epoch: u32 }
    impl LifeSpanHandler {
        fn on_before_popup(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, _id: i32, u: Option<&CefString>, _n: Option<&CefString>, d: WindowOpenDisposition, g: i32, _p: Option<&PopupFeatures>, _w: Option<&mut WindowInfo>, _c: Option<&mut Option<Client>>, _s: Option<&mut BrowserSettings>, _x: Option<&mut Option<DictionaryValue>>, _n2: Option<&mut i32>) -> i32 { open_from_page(opt(u), g, d); 1 }
        fn on_after_created(&self, b: Option<&mut Browser>) { if let Some(b) = b { app::page_created(self.tab, self.epoch, b); } }
        fn do_close(&self, b: Option<&mut Browser>) -> i32 { close_child(b) }
        fn on_before_close(&self, b: Option<&mut Browser>) { if let Some(b) = b { app::browser_gone(b.identifier()); } }
    }
}
wrap_load_handler! {
    struct PageLoad { tab: i32 }
    impl LoadHandler {
        fn on_loading_state_change(&self, _b: Option<&mut Browser>, loading: i32, back: i32, forward: i32) {
            with(|a| if let Some(t) = a.tab(self.tab) { t.loading = loading == 1; t.back = back == 1; t.forward = forward == 1; });
            app::push();
        }
        fn on_load_error(&self, _b: Option<&mut Browser>, f: Option<&mut Frame>, code: Errorcode, why: Option<&CefString>, url: Option<&CefString>) {
            let code = sys::cef_errorcode_t::from(code) as i32;
            if code == -3 || f.is_none_or(|f| f.is_main() != 1) { return; } // -3: stopped on purpose, or became a download
            // Veil stopped a site that keeps sending the browser in circles.
            let circles = code == -20 && SHARED.read().unwrap().pages.get(&self.tab).is_some_and(|p| p.hops > MAX_HOPS);
            let (code, why) = if circles { (-310, "ERR_TOO_MANY_REDIRECTS".into()) } else { (code, opt(why)) };
            app::page_failed(self.tab, code, &why, &opt(url));
        }
    }
}
wrap_display_handler! {
    struct PageDisplay { tab: i32 }
    impl DisplayHandler {
        fn on_address_change(&self, _b: Option<&mut Browser>, f: Option<&mut Frame>, u: Option<&CefString>) { if f.is_some_and(|f| f.is_main() == 1) { app::visited(self.tab, &opt(u)); } }
        fn on_title_change(&self, _b: Option<&mut Browser>, t: Option<&CefString>) { app::titled(self.tab, &opt(t)); }
        fn on_fullscreen_mode_change(&self, _b: Option<&mut Browser>, on: i32) { app::set_fullscreen(self.tab, on == 1); }
        fn on_favicon_urlchange(&self, b: Option<&mut Browser>, urls: Option<&mut CefStringList>) {
            let Some(u) = urls.map(std::mem::take).and_then(|l| l.into_iter().find(|u| is_web(u) || u.starts_with("data:image/"))) else { return };
            let at = with(|a| a.tab(self.tab).map(|t| t.url.clone())).unwrap_or_default();
            if let Some(h) = b.and_then(|b| b.host()) { h.download_image(Some(&u.as_str().into()), 1, 32, 0, Some(&mut Icon::new(self.tab, at))); }
        }
    }
}
wrap_download_image_callback! {
    struct Icon { tab: i32, at: String }
    impl DownloadImageCallback {
        fn on_download_image_finished(&self, _u: Option<&CefString>, _s: i32, image: Option<&mut Image>) {
            use base64::Engine;
            let Some(png) = image.and_then(|i| i.as_png(1.0, 1, Some(&mut 0), Some(&mut 0))) else { return };
            let mut v = vec![0u8; png.size()];
            png.data(Some(&mut v), 0);
            with(|a| if let Some(t) = a.tab(self.tab).filter(|t| t.url == self.at) { t.icon = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(&v)); });
            app::push();
        }
    }
}
wrap_request_handler! {
    struct PageRequests { tab: i32 }
    impl RequestHandler {
        fn on_before_browse(&self, _b: Option<&mut Browser>, f: Option<&mut Frame>, r: Option<&mut Request>, _g: i32, redirect: i32) -> i32 {
            let (Some(f), Some(r)) = (f, r) else { return 1 };
            if f.is_main() != 1 { return 0; }
            let u = text(&r.url());
            if !is_web(&u) && u != "about:blank" { return 1; }
            if redirect != 1 {
                app::drop_asks(self.tab);
                app::forget_answers(self.tab);
                with(|a| if let Some(t) = a.tab(self.tab) { t.blocked = 0; t.error = None; t.icon.clear(); });
                app::layout(); app::push();
            }
            0
        }
        fn on_open_urlfrom_tab(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, u: Option<&CefString>, d: WindowOpenDisposition, g: i32) -> i32 { open_from_page(opt(u), g, d); 1 }
        fn resource_request_handler(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, _r: Option<&mut Request>, _n: i32, _d: i32, i: Option<&CefString>, _x: Option<&mut i32>) -> Option<ResourceRequestHandler> { Some(Net::new(self.tab, opt(i))) }
        fn on_certificate_error(&self, _b: Option<&mut Browser>, _e: Errorcode, _u: Option<&CefString>, _s: Option<&mut Sslinfo>, _c: Option<&mut Callback>) -> i32 { 0 } // always refuse
        fn on_render_process_terminated(&self, b: Option<&mut Browser>, _s: TerminationStatus, code: i32, _t: Option<&CefString>) {
            let _ = b;
            let url = with(|a| a.tab(self.tab).map(|t| t.url.clone())).unwrap_or_default();
            app::page_failed(self.tab, code, "PAGE_CRASHED", &url);
        }
        fn on_document_available_in_main_frame(&self, b: Option<&mut Browser>) {
            let Some(f) = b.and_then(|b| b.main_frame()) else { return };
            let url = text(&f.url());
            if !SHARED.read().unwrap().choices.block_trackers || !is_web(&url) { return; }
            let mut css = BLOCKER.hide(&url).join("{display:none!important}");
            if css.is_empty() { return; }
            css.push_str("{display:none!important}");
            f.execute_java_script(Some(&format!("{{const s=new CSSStyleSheet();s.replaceSync({});document.adoptedStyleSheets.push(s)}}", json!(css)).as_str().into()), Some(&"".into()), 0);
        }
    }
}

// ---- Every request a page makes (runs on the engine's network thread) ----------
fn kind(r: &Request) -> &'static str {
    match sys::cef_resource_type_t::from(r.resource_type()) {
        Kind::RT_MAIN_FRAME | Kind::RT_NAVIGATION_PRELOAD_MAIN_FRAME => "document", Kind::RT_SUB_FRAME | Kind::RT_NAVIGATION_PRELOAD_SUB_FRAME => "sub_frame",
        Kind::RT_STYLESHEET => "stylesheet", Kind::RT_SCRIPT | Kind::RT_WORKER | Kind::RT_SHARED_WORKER | Kind::RT_SERVICE_WORKER => "script",
        Kind::RT_IMAGE | Kind::RT_FAVICON => "image", Kind::RT_FONT_RESOURCE => "font", Kind::RT_OBJECT | Kind::RT_PLUGIN_RESOURCE => "object",
        Kind::RT_MEDIA => "media", Kind::RT_XHR => "xhr", Kind::RT_PING => "ping", Kind::RT_CSP_REPORT => "csp_report", _ => "other",
    }
}
/// The page this request belongs to: the tab's address, or for a background worker the site that started it.
fn top_of(tab: i32, initiator: &str) -> String {
    match SHARED.read().unwrap().pages.get(&tab) { Some(p) => p.top.clone(), None if is_web(initiator) => initiator.into(), None => String::new() }
}
const MAX_HOPS: u32 = 20;
wrap_resource_request_handler! {
    pub struct Net { tab: i32, initiator: String }
    impl ResourceRequestHandler {
        fn cookie_access_filter(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, _r: Option<&mut Request>) -> Option<CookieAccessFilter> { Some(Cookies::new(self.tab, self.initiator.clone())) }
        fn on_before_resource_load(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, r: Option<&mut Request>, _c: Option<&mut Callback>) -> ReturnValue {
            let Some(r) = r else { return ReturnValue::CANCEL };
            let (url, method, kind) = (text(&r.url()), text(&r.method()), kind(r));
            let main = kind == "document";
            let top = if main { url.clone() } else { top_of(self.tab, &self.initiator) };
            let decision = {
                let s = SHARED.read().unwrap();
                rules::decide(s.choices.block_trackers.then(|| &*BLOCKER), s.choices.https_only, &s.insecure, &rules::Ask { url: &url, top: &top, kind, main, method: &method })
            };
            #[cfg(feature = "testing")]
            if main { crate::driver::event("main", json!(format!("{url} {}", match &decision { Decision::Block => "block", Decision::Allow => "allow", Decision::Redirect(t) => t }))); }
            let tab = self.tab;
            let now = match decision {
                Decision::Block => {
                    ui(move || { with(|a| if let Some(t) = a.tab(tab) { t.blocked += 1; }); app::push(); });
                    return ReturnValue::CANCEL;
                }
                Decision::Redirect(to) => { r.set_url(Some(&to.as_str().into())); to }
                Decision::Allow => url,
            };
            if main {
                let looping = SHARED.write().unwrap().pages.get_mut(&tab).is_some_and(|p| { p.top = now.clone(); p.hops += 1; p.hops > MAX_HOPS });
                if looping { return ReturnValue::CANCEL; }
            }
            if SHARED.read().unwrap().choices.block_trackers { r.set_header_by_name(Some(&"Sec-GPC".into()), Some(&"1".into()), 1); }
            ReturnValue::CONTINUE
        }
    }
}
wrap_cookie_access_filter! {
    struct Cookies { tab: i32, initiator: String }
    impl CookieAccessFilter {
        fn can_send_cookie(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, r: Option<&mut Request>, _c: Option<&Cookie>) -> i32 { r.is_some_and(|r| own_site(self.tab, &self.initiator, r)) as i32 }
        fn can_save_cookie(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, r: Option<&mut Request>, _p: Option<&mut Response>, _c: Option<&Cookie>) -> i32 { r.is_some_and(|r| own_site(self.tab, &self.initiator, r)) as i32 }
    }
}
fn own_site(tab: i32, initiator: &str, r: &Request) -> bool { kind(r) == "document" || !rules::third_party(&top_of(tab, initiator), &text(&r.url())) }

// ---- Downloads ----------------------------------------------------------------
wrap_download_handler! {
    struct Downloads { epoch: u32 }
    impl DownloadHandler {
        fn can_download(&self, _b: Option<&mut Browser>, _u: Option<&CefString>, _m: Option<&CefString>) -> i32 { 1 }
        fn on_before_download(&self, _b: Option<&mut Browser>, item: Option<&mut DownloadItem>, name: Option<&CefString>, go: Option<&mut BeforeDownloadCallback>) -> i32 {
            let (Some(item), Some(go)) = (item, go) else { return 1 };
            let part = with(|a| {
                if a.epoch != self.epoch { return None; }
                let (id, locker) = (veil_core::random_id(), a.files.locker());
                let part = locker.part(&id);
                a.downloads.insert(0, Download { id, engine_id: item.id(), name: store::safe_name(&opt(name)), state: "downloading", got: 0, total: item.total_bytes().max(0), cancel: None, locker });
                Some(part)
            });
            if let Some(p) = part { go.cont(Some(&p.to_string_lossy().as_ref().into()), 0); app::signal("download", json!(null)); app::push(); }
            1
        }
        fn on_download_updated(&self, _b: Option<&mut Browser>, item: Option<&mut DownloadItem>, cb: Option<&mut DownloadItemCallback>) {
            let Some(item) = item else { return };
            let (done, failed) = (item.is_complete() == 1, item.is_canceled() == 1 || item.is_interrupted() == 1);
            let started = !text(&item.full_path()).is_empty();
            let next = with(|a| {
                let same = a.epoch == self.epoch;
                let Some(d) = a.downloads.iter_mut().find(|d| same && d.engine_id == item.id()) else { return Some(None) };
                if d.state != "downloading" { return None; }
                d.got = item.received_bytes(); d.total = item.total_bytes().max(0); d.cancel = cb.as_ref().map(|c| (**c).clone());
                if done { d.state = "encrypting"; } else if failed { d.state = "failed"; }
                (done || failed).then(|| Some((d.id.clone(), d.locker.clone())))
            });
            match next {
                // Removed or erased while it was still arriving.
                Some(None) => if started && !done && !failed { if let Some(c) = cb { c.cancel(); } },
                Some(Some((id, locker))) => { std::thread::spawn(move || {
                    if !done { return locker.discard(&id); }
                    let ok = locker.seal(&id).is_ok();
                    ui(move || {
                        let kept = with(|a| a.downloads.iter_mut().find(|d| d.id == id).map(|d| d.state = if ok { "encrypted" } else { "failed" }).is_some());
                        if !kept { locker.discard(&id); }
                        app::push();
                    });
                }); }
                None => {}
            }
            app::push();
        }
    }
}

// ---- Camera, microphone, location and the rest --------------------------------
const DEVICE: u32 = 1 | 2; // microphone, camera
const GEOLOCATION: u32 = 256;
wrap_permission_handler! {
    struct Permissions { tab: i32 }
    impl PermissionHandler {
        fn on_request_media_access_permission(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, origin: Option<&CefString>, wants: u32, cb: Option<&mut MediaAccessCallback>) -> i32 {
            let Some(cb) = cb else { return 0 };
            if SHARED.read().unwrap().choices.block_devices || wants & !DEVICE != 0 || wants == 0 { cb.cancel(); return 1; }
            app::ask(self.tab, format!("{} wants to use your camera or microphone.", rules::host_of(&opt(origin))), Ask::Media(cb.clone(), wants));
            1
        }
        fn on_show_permission_prompt(&self, _b: Option<&mut Browser>, _id: u64, origin: Option<&CefString>, wants: u32, cb: Option<&mut PermissionPromptCallback>) -> i32 {
            let Some(cb) = cb else { return 0 };
            app::remember_answer(self.tab, &opt(origin));
            if SHARED.read().unwrap().choices.block_devices || wants != GEOLOCATION { app::answer(Ask::Prompt(cb.clone()), false); return 1; }
            app::ask(self.tab, format!("{} wants to see your location.", rules::host_of(&opt(origin))), Ask::Prompt(cb.clone()));
            1
        }
    }
}

// ---- Find, keys and menus -----------------------------------------------------
wrap_find_handler! { struct Found; impl FindHandler { fn on_find_result(&self, _b: Option<&mut Browser>, _i: i32, count: i32, _r: Option<&Rect>, at: i32, last: i32) { if last == 1 { app::signal("found", json!({ "at": at, "of": count })); } } } }
wrap_keyboard_handler! { struct Keys; impl KeyboardHandler { fn on_pre_key_event(&self, _b: Option<&mut Browser>, e: Option<&KeyEvent>, _m: Option<&mut sys::MSG>, _s: Option<&mut i32>) -> i32 { e.is_some_and(commands::shortcut) as i32 } } }
wrap_context_menu_handler! {
    struct Menu { tab: i32 }
    impl ContextMenuHandler {
        fn on_before_context_menu(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, p: Option<&mut ContextMenuParams>, m: Option<&mut MenuModel>) { if let (Some(p), Some(m)) = (p, m) { commands::menu(self.tab, p, m); } }
        fn on_context_menu_command(&self, b: Option<&mut Browser>, _f: Option<&mut Frame>, p: Option<&mut ContextMenuParams>, id: i32, _e: EventFlags) -> i32 { p.map_or(0, |p| commands::menu_chosen(b, p, id)) }
    }
}

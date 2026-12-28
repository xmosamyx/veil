//! Test-only control channel: one JSON message per line on standard input and output.
//! Compiled only with `--features testing`, so the finished app has no such door.
use crate::{app::{self, with}, commands::{self, Reply}, engine::{self, ui}, win};
use cef::*;
use serde_json::{Value as Json, json};
use std::{cell::RefCell, collections::HashMap, io::{BufRead, Write}, sync::{Arc, Mutex}};

pub fn event(name: &str, v: Json) { let mut o = std::io::stdout().lock(); let _ = writeln!(o, "{}", json!({ "event": name, "value": v })); let _ = o.flush(); }
pub fn answer(id: i64, ok: bool, v: Json) { let mut o = std::io::stdout().lock(); let _ = writeln!(o, "{}", json!({ "id": id, "ok": ok, "value": v })); let _ = o.flush(); }

thread_local! {
    static OLD: RefCell<Option<RequestContext>> = const { RefCell::new(None) };
    static WATCHED: RefCell<HashMap<i32, Registration>> = Default::default();
}
pub fn keep_old(c: Option<RequestContext>) { OLD.with(|o| *o.borrow_mut() = c); }
pub fn let_go() { OLD.with(|o| o.borrow_mut().take()); WATCHED.with(|w| w.borrow_mut().clear()); }

pub fn listen() {
    std::thread::spawn(|| {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if let Ok(m) = serde_json::from_str::<Json>(&line) { ui(move || handle(m)); }
        }
    });
}
fn handle(m: Json) {
    let id = m["id"].as_i64().unwrap_or(0);
    let a = &m["arg"];
    match m["op"].as_str().unwrap_or("") {
        "command" => commands::run(a["name"].as_str().unwrap_or(""), a["arg"].clone(), Reply::Test(id)),
        "state" => {
            let mut s = with(|a| app::snapshot(a));
            let more = with(|a| {
                let files = a.files.locker();
                json!({ "affinity": win::capture_setting(a.hwnd), "refused": *engine::REFUSED.lock().unwrap(), "part": files.part("X"), "epoch": a.epoch, "leftovers": a.leftovers,
                    "rects": a.tabs.iter().map(|t| if t.hwnd.is_null() { Json::Null } else { json!(win::child_rect(t.hwnd)) }).collect::<Vec<_>>() })
            });
            s["test"] = more;
            answer(id, true, s);
        }
        "open" => { let t = a["tab"].as_i64().map(|t| t as i32).unwrap_or(with(|a| a.active)); app::go(t, a["url"].as_str().unwrap_or("")); answer(id, true, json!(t)); }
        "download" => { if let Some(h) = with(|a| a.current().browser.clone()).and_then(|b| b.host()) { h.start_download(Some(&a.as_str().unwrap_or("").into())); } answer(id, true, Json::Null); }
        "keepAs" => commands::keep_as(a["id"].as_str().unwrap_or(""), a["to"].as_str().unwrap_or("").into(), Reply::Test(id)),
        "copy" => { // opens a decrypted copy without starting another app
            let f = with(|s| s.downloads.iter().find(|d| d.id == a.as_str().unwrap_or("")).map(|d| (d.locker.clone(), d.id.clone(), d.name.clone())));
            match f.map(|(l, i, n)| l.open_copy(&i, &n)) { Some(Ok(p)) => answer(id, true, json!(p)), e => answer(id, false, json!(format!("{e:?}"))) }
        }
        "onTop" => { win::on_top(with(|a| a.hwnd)); answer(id, true, Json::Null); }
        "cookies" => {
            let c = if a == "old" { OLD.with(|o| o.borrow().clone()) } else { with(|a| a.session.clone()) };
            let list = Arc::new(Mutex::new(vec![]));
            if let Some(m) = c.and_then(|c| c.cookie_manager(None)) { m.visit_all_cookies(Some(&mut Jar::new(list.clone()))); }
            engine::later(700, move || answer(id, true, json!(*list.lock().unwrap())));
        }
        "crash" => { if let Some(f) = with(|a| a.current().browser.clone()).and_then(|b| b.main_frame()) { f.load_url(Some(&"chrome://crash".into())); } answer(id, true, Json::Null); }
        "cdp" => {
            let b = if a["tab"] == "ui" { with(|a| a.ui.clone()) } else { let t = a["tab"].as_i64().unwrap_or(0) as i32; with(|a| { let t = if t == 0 { a.active } else { t }; a.tab(t).and_then(|t| t.browser.clone()) }) };
            let Some(h) = b.as_ref().and_then(|b| b.host()) else { return answer(id, false, json!("no page")) };
            let n = b.unwrap().identifier();
            if !WATCHED.with(|w| w.borrow().contains_key(&n)) {
                if let Some(r) = h.add_dev_tools_message_observer(Some(&mut Results::new())) { WATCHED.with(|w| w.borrow_mut().insert(n, r)); }
            }
            h.send_dev_tools_message(Some(json!({ "id": id, "method": a["method"], "params": a["params"] }).to_string().as_bytes()));
        }
        o => answer(id, false, json!(format!("unknown op {o}"))),
    }
}
wrap_dev_tools_message_observer! {
    struct Results;
    impl DevToolsMessageObserver {
        fn on_dev_tools_method_result(&self, _b: Option<&mut Browser>, id: i32, ok: i32, r: Option<&[u8]>) { answer(id as i64, ok == 1, r.and_then(|r| serde_json::from_slice(r).ok()).unwrap_or(Json::Null)); }
    }
}
wrap_cookie_visitor! {
    struct Jar { list: Arc<Mutex<Vec<Json>>> }
    impl CookieVisitor { fn visit(&self, c: Option<&Cookie>, _n: i32, _t: i32, _d: Option<&mut i32>) -> i32 { if let Some(c) = c { self.list.lock().unwrap().push(json!({ "name": c.name.to_string(), "domain": c.domain.to_string() })); } 1 } }
}

/// Prints where a memory error happened.
pub fn trace_crashes() {
    use windows_sys::Win32::System::Diagnostics::Debug::*;
    unsafe extern "system" fn seen(p: *mut EXCEPTION_POINTERS) -> i32 {
        if unsafe { (*(*p).ExceptionRecord).ExceptionCode } as u32 == 0xC0000005 { unsafe { stack(p) } }
        0
    }
    unsafe { AddVectoredExceptionHandler(1, Some(seen)); }
}

unsafe fn stack(p: *mut windows_sys::Win32::System::Diagnostics::Debug::EXCEPTION_POINTERS) {
    use windows_sys::Win32::System::{Diagnostics::Debug::*, LibraryLoader::*, Threading::GetCurrentProcess};
    unsafe {
        SymInitializeW(GetCurrentProcess(), std::ptr::null(), 1);
        let name = |a: usize| -> Option<String> {
            let mut m = std::ptr::null_mut();
            if GetModuleHandleExW(6, a as _, &mut m) == 0 { return None; }
            let mut n = [0u16; 260];
            let l = GetModuleFileNameW(m, n.as_mut_ptr(), 260) as usize;
            let file = String::from_utf16_lossy(&n[..l]).rsplit('\\').next().unwrap_or("").to_string();
            let mut b = [0u64; 80];
            let s = b.as_mut_ptr() as *mut SYMBOL_INFO;
            (*s).SizeOfStruct = size_of::<SYMBOL_INFO>() as u32; (*s).MaxNameLen = 500;
            let mut d = 0;
            let sym = if file.starts_with("Veil") && SymFromAddr(GetCurrentProcess(), a as u64, &mut d, s) != 0 { std::ffi::CStr::from_ptr((*s).Name.as_ptr()).to_string_lossy().into_owned() } else { String::new() };
            Some(format!("{file}+{:x} {sym}", a - m as usize))
        };
        let (r, c) = (&*(*p).ExceptionRecord, &*(*p).ContextRecord);
        let mut o = format!("at {:x} {:?} touching {:x}; ", r.ExceptionAddress as usize, name(r.ExceptionAddress as usize), r.ExceptionInformation[1]);
        let mut n = 0;
        for i in 0..1500 { if let Some(x) = name(*(c.Rsp as *const usize).add(i)) { o += &x; o += "\n"; n += 1; if n > 60 { break; } } }
        event("crash", json!(o));
    }
}

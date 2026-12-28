//! Runs inside the engine's sandboxed page processes.
use crate::engine::text;
use veil_core::rules;
use cef::*;
use std::{cell::RefCell, collections::HashMap};

#[derive(Clone)]
struct Info { seed: String, own: bool, block: bool }
thread_local! { static INFO: RefCell<HashMap<i32, Info>> = Default::default(); }

wrap_render_process_handler! {
    pub struct Pages;
    impl RenderProcessHandler {
        fn on_browser_created(&self, b: Option<&mut Browser>, extra: Option<&mut DictionaryValue>) {
            let (Some(b), Some(x)) = (b, extra) else { return };
            let info = Info { seed: text(&x.string(Some(&"seed".into()))), own: x.bool(Some(&"own".into())) == 1, block: x.bool(Some(&"block".into())) == 1 };
            INFO.with(|m| m.borrow_mut().insert(b.identifier(), info));
        }
        fn on_browser_destroyed(&self, b: Option<&mut Browser>) {
            if let Some(b) = b { INFO.with(|m| m.borrow_mut().remove(&b.identifier())); }
        }
        fn on_context_created(&self, b: Option<&mut Browser>, f: Option<&mut Frame>, c: Option<&mut V8Context>) {
            let (Some(b), Some(f), Some(c)) = (b, f, c) else { return };
            let Some(info) = INFO.with(|m| m.borrow().get(&b.identifier()).cloned()) else { return };
            let url = text(&f.url());
            if info.own {
                if f.is_main() == 1 && url.starts_with("veil://ui/") {
                    let mut call = v8_value_create_function(Some(&"veilNative".into()), Some(&mut Call::new()));
                    if let Some(g) = c.global() { g.set_value_bykey(Some(&"veilNative".into()), call.as_mut(), V8Propertyattribute::default()); }
                }
                return;
            }
            if info.block {
                // Sockets skip the engine's request checks, so they are checked here.
                let (mut r, mut e) = (None, None);
                c.eval(Some(&include_str!("sockets.js").into()), Some(&"".into()), 0, Some(&mut r), Some(&mut e));
                let check = v8_value_create_function(Some(&"check".into()), Some(&mut Tracker::new()));
                if let Some(f) = r { f.execute_function(None, Some(&[check])); }
            }
            if !info.seed.is_empty() {
                // The same site always gets the same small changes; another site gets different ones.
                let host = veil_core::rules::host_of(&url);
                let h = format!("{}|{host}", info.seed).bytes().fold(2166136261u32, |h, x| (h ^ x as u32).wrapping_mul(16777619));
                let code = format!("{}({h})", include_str!("fingerprint.js").trim_end());
                let (mut r, mut e) = (None, None);
                c.eval(Some(&code.as_str().into()), Some(&"".into()), 0, Some(&mut r), Some(&mut e));
            }
        }
    }
}
wrap_v8_handler! {
    struct Tracker;
    impl V8Handler {
        fn execute(&self, _n: Option<&CefString>, _o: Option<&mut V8Value>, args: Option<&[Option<V8Value>]>, r: Option<&mut Option<V8Value>>, _e: Option<&mut CefString>) -> i32 {
            let Some([Some(url), Some(top)]) = args else { return 0 };
            let (url, top) = (text(&url.string_value()), text(&top.string_value()));
            let block = crate::engine::BLOCKER.blocks(&rules::Ask { url: &url, top: &top, kind: "websocket", main: false, method: "GET" });
            if block { if let (Some(f), Some(mut m)) = (v8_context_get_current_context().and_then(|c| c.frame()), process_message_create(Some(&"socket".into()))) { f.send_process_message(ProcessId::BROWSER, Some(&mut m)); } }
            if let Some(r) = r { *r = v8_value_create_bool(block as i32); }
            1
        }
    }
}
wrap_v8_handler! {
    struct Call;
    impl V8Handler {
        fn execute(&self, _n: Option<&CefString>, _o: Option<&mut V8Value>, args: Option<&[Option<V8Value>]>, _r: Option<&mut Option<V8Value>>, _e: Option<&mut CefString>) -> i32 {
            let Some([Some(id), Some(cmd), Some(arg)]) = args else { return 0 };
            let Some(frame) = v8_context_get_current_context().and_then(|c| c.frame()) else { return 0 };
            let Some(mut m) = process_message_create(Some(&"cmd".into())) else { return 0 };
            if let Some(l) = m.argument_list() {
                l.set_int(0, id.int_value());
                l.set_string(1, Some(&(&cmd.string_value()).into()));
                l.set_string(2, Some(&(&arg.string_value()).into()));
            }
            frame.send_process_message(ProcessId::BROWSER, Some(&mut m));
            1
        }
    }
}

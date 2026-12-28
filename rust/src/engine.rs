//! Starting the engine, its settings, and Veil's own window page.
use crate::{app, handlers, render};
use cef::*;
use std::sync::{Arc, LazyLock, Mutex, RwLock, atomic::{AtomicUsize, Ordering}};
use std::collections::{HashMap, HashSet};
use veil_core::{rules::Blocker, store::Settings as Choices};

/// What the engine's network thread needs to know.
#[derive(Default)]
pub struct Shared { pub choices: Choices, pub insecure: HashSet<String>, pub pages: HashMap<i32, Page> }
#[derive(Default, Clone)]
pub struct Page { pub top: String, pub hops: u32 }
pub static SHARED: LazyLock<RwLock<Shared>> = LazyLock::new(Default::default);
pub static BLOCKER: LazyLock<Blocker> = LazyLock::new(|| Blocker::from_saved(include_bytes!("../lists/engine.bin")).expect("blocklists"));
/// Engine settings that could not be applied. Shown by the tests; must stay empty.
pub static REFUSED: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn text(s: &CefStringUserfree) -> String { CefString::from(s).to_string() }
pub fn opt(s: Option<&CefString>) -> String { s.map(|s| s.to_string()).unwrap_or_default() }

trait AddList { fn add_list(self, more: &str) -> String; }
impl AddList for String { fn add_list(self, more: &str) -> String { if more.is_empty() { self } else { format!("{self},{more}") } } }

// ---- Running code on the engine's main thread --------------------------------
type Job = Arc<Mutex<Option<Box<dyn FnOnce()>>>>;
wrap_task! { struct Run { job: Job } impl Task { fn execute(&self) { let j = self.job.lock().unwrap().take(); if let Some(j) = j && app::running() { j() } } } }
// The engine still empties its queue while it shuts down. By then Veil has let go of its state, so nothing runs.
/// From any thread.
pub fn ui(f: impl FnOnce() + Send + 'static) { post_task(ThreadId::UI, Some(&mut Run::new(Arc::new(Mutex::new(Some(Box::new(f))))))); }
/// Only from the main thread.
pub fn later(ms: i64, f: impl FnOnce() + 'static) { post_delayed_task(ThreadId::UI, Some(&mut Run::new(Arc::new(Mutex::new(Some(Box::new(f)))))), ms); }

wrap_app! {
    pub struct VeilApp;
    impl App {
        fn on_before_command_line_processing(&self, kind: Option<&CefString>, line: Option<&mut CommandLine>) {
            if !opt(kind).is_empty() { return; }
            let Some(line) = line else { return };
            for s in ["site-per-process", "disable-background-networking", "disable-component-update", "disable-domain-reliability", "no-pings",
                "disable-sync", "no-default-browser-check", "no-first-run", "disable-breakpad", "disable-extensions",
                // Third-party cookies are refused by the engine itself, including ones set by scripts.
                "test-third-party-cookie-phaseout"] {
                line.append_switch(Some(&s.into()));
            }
            #[cfg(feature = "testing")]
            if let Ok(f) = std::env::var("VEIL_NETLOG") { line.append_switch_with_value(Some(&"log-net-log".into()), Some(&f.as_str().into())); }
            // Added to whatever the engine turns off itself, never in place of it.
            let own = text(&line.switch_value(Some(&"disable-features".into())));
            #[cfg(feature = "testing")]
            crate::driver::event("features", serde_json::json!(own));
            // The "Aim" ones are Google's AI mode, which the engine otherwise contacts by itself at every start.
            line.append_switch_with_value(Some(&"disable-features".into()), Some(&"PreconnectToSearch,AimEnabled,AimServerEligibilityEnabled,AimServerRequestOnStartupEnabled,AimServerRequestOnIdentityChangeEnabled,AIPromptAPI,AISummarizationAPI,AIWriterAPI,AIRewriterAPI,AIProofreadingAPI,OptimizationHints,OptimizationGuideModelDownloading,MediaRouter,DialMediaRouteProvider,Translate,AutofillServerCommunication,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,NetworkTimeServiceQuerying,Reporting,NetworkErrorLogging".trim_end_matches(',').to_string().add_list(&own).as_str().into()));
        }
        fn on_register_custom_schemes(&self, r: Option<&mut SchemeRegistrar>) {
            if let Some(r) = r { r.add_custom_scheme(Some(&"veil".into()), 1 | 8); } // standard, secure
        }
        fn browser_process_handler(&self) -> Option<BrowserProcessHandler> { Some(Main::new()) }
        fn render_process_handler(&self) -> Option<RenderProcessHandler> { Some(render::Pages::new()) }
    }
}
wrap_browser_process_handler! {
    struct Main;
    impl BrowserProcessHandler {
        fn on_context_initialized(&self) {
            {
                // The engine's own profile only shows Veil's window page. With no way out, none of the
                // engine's built-in services can phone home from it.
                if let Some(c) = request_context_get_global_context() {
                    set_route(&c, "fixed_servers");
                    set_pref(&c, "net.network_prediction_options", Pref::Int(2));
                }
                if let Some(m) = preference_manager_get_global() { set_route(&m, route()); }
            }
            apply_dns();
            register_scheme_handler_factory(Some(&"veil".into()), Some(&"ui".into()), Some(&mut UiFiles::new()));
            // Load the blocklists before the first page needs them, without holding up the window.
            std::thread::spawn(|| { LazyLock::force(&BLOCKER); });
            app::open_window();
        }
    }
}

// The engine crashes if it is asked to clear things without being given one of these.
wrap_completion_callback! { pub struct Done; impl CompletionCallback { fn on_complete(&self) {} } }

// ---- Engine settings ----------------------------------------------------------
pub enum Pref { Bool(bool), Int(i32), Text(String) }
pub fn set_pref(m: &impl ImplPreferenceManager, name: &str, to: Pref) {
    let Some(v) = value_create() else { return };
    match &to { Pref::Bool(b) => v.set_bool(*b as i32), Pref::Int(i) => v.set_int(*i), Pref::Text(t) => v.set_string(Some(&t.as_str().into())) };
    let mut why = CefString::from("");
    let mut v = v;
    if m.set_preference(Some(&name.into()), Some(&mut v), Some(&mut why)) != 1 {
        REFUSED.lock().unwrap().push(format!("{name}: {why}"));
    }
}

/// A proxy set up in Windows is used. Otherwise connect directly, without the automatic proxy search:
/// that asks the local network by unencrypted lookup, and anyone on a shared Wi-Fi could answer it.
fn route() -> &'static str { if crate::win::has_proxy() { "system" } else { "direct" } }
fn set_route(m: &impl ImplPreferenceManager, mode: &str) {
    let (Some(mut d), Some(mut v)) = (dictionary_value_create(), value_create()) else { return };
    d.set_string(Some(&"mode".into()), Some(&mode.into()));
    if mode == "fixed_servers" { d.set_string(Some(&"server".into()), Some(&"127.0.0.1:9".into())); }
    v.set_dictionary(Some(&mut d));
    let mut why = CefString::from("");
    if m.set_preference(Some(&"proxy".into()), Some(&mut v), Some(&mut why)) != 1 { REFUSED.lock().unwrap().push(format!("proxy: {why}")); }
}

pub fn apply_dns() {
    let Some(m) = preference_manager_get_global() else { return };
    let on = SHARED.read().unwrap().choices.encrypted_dns;
    // "secure" never falls back to unencrypted lookups. Quad9 also refuses known malicious sites.
    // Given by number, so that finding it needs no unencrypted lookup either.
    #[allow(unused_mut)]
    let mut server = "https://9.9.9.9/dns-query https://149.112.112.112/dns-query".to_string();
    #[cfg(feature = "testing")]
    if let Ok(s) = std::env::var("VEIL_TEST_DNS") { server = s; }
    set_pref(&m, "dns_over_https.templates", Pref::Text(if on { server } else { String::new() }));
    set_pref(&m, "dns_over_https.mode", Pref::Text(if on { "secure" } else { "off" }.into()));
}

/// A fresh browsing session that lives in memory only.
pub fn new_session(epoch: u32) -> Option<RequestContext> {
    let s = RequestContextSettings { cache_path: "".into(), persist_session_cookies: 0, accept_language_list: "en-US,en".into(), ..Default::default() };
    request_context_create_context(Some(&s), Some(&mut Session::new(epoch)))
}
wrap_request_context_handler! {
    struct Session { epoch: u32 }
    impl RequestContextHandler {
        fn on_request_context_initialized(&self, c: Option<&mut RequestContext>) {
            let Some(c) = c else { return };
            use Pref::*;
            for (n, v) in [
                ("webrtc.ip_handling_policy", Text("disable_non_proxied_udp".into())), // video calls cannot reveal the IP address
                ("profile.cookie_controls_mode", Int(1)), // block third-party cookies
                ("https_only_mode_enabled", Bool(false)), ("https_first_mode_incognito_enabled", Bool(false)), ("https_upgrades.policy.upgrades_enabled", Bool(false)), // Veil does this itself
                ("net.network_prediction_options", Int(2)), // no speculative connections
                ("safebrowsing.enabled", Bool(false)), // would send lookups to Google; Quad9 covers malicious sites
                ("search.suggest_enabled", Bool(false)), ("browser.enable_spellchecking", Bool(false)), ("alternate_error_pages.enabled", Bool(false)),
                ("credentials_enable_service", Bool(false)), ("autofill.profile_enabled", Bool(false)), ("autofill.credit_card_enabled", Bool(false)),
                ("privacy_sandbox.m1.topics_enabled", Bool(false)), ("privacy_sandbox.m1.fledge_enabled", Bool(false)), ("privacy_sandbox.m1.ad_measurement_enabled", Bool(false)),
            ] { set_pref(c, n, v); }
            set_route(c, route()); // must be said, or tabs copy the engine profile's dead end
            app::session_ready(self.epoch);
        }
        fn resource_request_handler(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, _r: Option<&mut Request>, _nav: i32, _dl: i32, initiator: Option<&CefString>, _d: Option<&mut i32>) -> Option<ResourceRequestHandler> {
            // Background workers have no tab.
            Some(handlers::Net::new(0, opt(initiator)))
        }
    }
}

// ---- Veil's own page ------------------------------------------------------------
wrap_scheme_handler_factory! {
    struct UiFiles;
    impl SchemeHandlerFactory {
        fn create(&self, _b: Option<&mut Browser>, _f: Option<&mut Frame>, _s: Option<&CefString>, r: Option<&mut Request>) -> Option<ResourceHandler> {
            let url = r.map(|r| text(&r.url())).unwrap_or_default();
            let (kind, body): (&str, &'static [u8]) = match url.strip_prefix("veil://ui/")? {
                "" => ("text/html", include_bytes!("../ui/index.html")),
                "ui.css" => ("text/css", include_bytes!("../ui/ui.css")),
                "ui.js" => ("text/javascript", include_bytes!("../ui/ui.js")),
                "bridge.js" => ("text/javascript", include_bytes!("../ui/bridge.js")),
                _ => return None,
            };
            Some(UiFile::new(kind.into(), body, Arc::new(AtomicUsize::new(0))))
        }
    }
}
wrap_resource_handler! {
    struct UiFile { kind: String, body: &'static [u8], at: Arc<AtomicUsize> }
    impl ResourceHandler {
        fn open(&self, _r: Option<&mut Request>, handled: Option<&mut i32>, _c: Option<&mut Callback>) -> i32 { if let Some(h) = handled { *h = 1; } 1 }
        fn response_headers(&self, r: Option<&mut Response>, len: Option<&mut i64>, _to: Option<&mut CefString>) {
            let Some(r) = r else { return };
            r.set_status(200);
            r.set_mime_type(Some(&self.kind.as_str().into()));
            r.set_charset(Some(&"utf-8".into()));
            r.set_header_by_name(Some(&"Content-Security-Policy".into()), Some(&"default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'".into()), 1);
            if let Some(l) = len { *l = self.body.len() as i64; }
        }
        fn read(&self, out: *mut u8, room: i32, got: Option<&mut i32>, _c: Option<&mut ResourceReadCallback>) -> i32 {
            let at = self.at.load(Ordering::Relaxed);
            let n = (self.body.len() - at).min(room.max(0) as usize);
            unsafe { std::ptr::copy_nonoverlapping(self.body[at..].as_ptr(), out, n); }
            self.at.store(at + n, Ordering::Relaxed);
            if let Some(g) = got { *g = n as i32; }
            (n > 0) as i32
        }
    }
}

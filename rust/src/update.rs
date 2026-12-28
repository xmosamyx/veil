//! Tells the user when a newer Veil is out. It never downloads or installs anything.
use crate::{app::{self, with}, engine::{self, later}};
use cef::*;
use serde_json::{Value as Json, json};
use std::sync::{Arc, Mutex};
use veil_core::release;

pub const PAGE: &str = "https://github.com/xmosamyx/veil/releases/latest";
const LATEST: &str = "https://api.github.com/repos/xmosamyx/veil/releases/latest";
const VERSION: &str = env!("VEIL_VERSION");
const FIRST: i64 = 5_000;
const AGAIN: i64 = 24 * 3_600_000;
const FAILED: i64 = 3_600_000;

#[derive(Default)]
pub struct Update { round: u32, state: &'static str, newest: String, context: Option<RequestContext>, asking: Option<Urlrequest> }
impl Update {
    pub fn seen(&self) -> Json { json!({ "state": self.state, "newest": self.newest, "version": VERSION }) }
}

#[cfg(feature = "testing")]
fn source() -> Option<String> { std::env::var("VEIL_TEST_UPDATE").ok().map(|u| if u == "real" { LATEST.into() } else { u }) }
#[cfg(not(feature = "testing"))]
fn source() -> Option<String> { Some(LATEST.into()) }

/// Forgets the last answer, then starts over if the user wants to be told.
pub fn restart(first: bool) {
    let (old, on) = with(|a| { let round = a.update.round + 1; (std::mem::replace(&mut a.update, Update { round, ..Default::default() }), a.vault.data.settings.updates) });
    if let Some(r) = old.asking { r.cancel(); }
    if on { plan(if first { FIRST } else { 0 }); }
}
fn plan(ms: i64) {
    let round = with(|a| a.update.round);
    later(ms, move || {
        if !current(round) || source().is_none() { return; }
        // Apart from the pages and without cookies, like suggestions.
        let c = engine::new_session(0);
        with(|a| a.update.context = c);
        later(1000, move || ask(round, true)); // the new session needs a moment to take its settings
        later(20_000, move || if current(round) && let Some(r) = with(|a| a.update.asking.take()) { r.cancel(); });
    });
}
fn current(round: u32) -> bool { app::running() && with(|a| a.update.round == round) }

fn ask(round: u32, again: bool) {
    if !current(round) { return; }
    let (Some(mut c), Some(url), Some(mut r)) = (with(|a| a.update.context.clone()), source(), request_create()) else { return finish(round, None) };
    r.set_url(Some(&url.as_str().into()));
    use sys::cef_urlrequest_flags_t as F;
    r.set_flags((F::UR_FLAG_DISABLE_CACHE.0 | F::UR_FLAG_STOP_ON_REDIRECT.0 | F::UR_FLAG_NO_RETRY_ON_5XX.0) as _);
    let made = urlrequest_create(Some(&mut r), Some(&mut Answer::new(round, again, Arc::default())), Some(&mut c));
    if made.is_none() { return finish(round, None); }
    with(|a| a.update.asking = made);
}
fn finish(round: u32, newest: Option<String>) {
    if !current(round) { return; }
    let ok = newest.is_some();
    let _old = with(|a| {
        let u = &mut a.update;
        match newest {
            Some(n) if release::newer(&n, VERSION) => { u.state = "new"; u.newest = n; }
            Some(_) => { u.state = "newest"; u.newest.clear(); }
            None if u.state != "new" => u.state = "failed",
            None => {}
        }
        (u.asking.take(), u.context.take())
    });
    app::push();
    plan(if ok { AGAIN } else { FAILED });
}
wrap_urlrequest_client! {
    struct Answer { round: u32, again: bool, body: Arc<Mutex<Vec<u8>>> }
    impl UrlrequestClient {
        fn on_download_data(&self, r: Option<&mut Urlrequest>, data: *const u8, n: usize) {
            let mut b = self.body.lock().unwrap();
            if b.len() + n > 262_144 { b.clear(); drop(b); if let Some(r) = r { r.cancel(); } return; }
            if n > 0 { b.extend_from_slice(unsafe { std::slice::from_raw_parts(data, n) }); }
        }
        fn on_request_complete(&self, r: Option<&mut Urlrequest>) {
            if !current(self.round) { return; }
            let round = self.round;
            let status = r.as_ref().map(|r| r.request_status());
            if self.again && status == Some(UrlrequestStatus::FAILED) { return later(250, move || ask(round, false)); }
            let ok = status == Some(UrlrequestStatus::SUCCESS) && r.is_some_and(|r| r.response().is_some_and(|a| a.status() == 200));
            let found = if ok { release::latest(&self.body.lock().unwrap()) } else { None };
            later(0, move || finish(round, found)); // not from inside the request that is being let go of
        }
    }
}

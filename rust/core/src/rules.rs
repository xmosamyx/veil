//! Network rules: HTTPS only, tracker blocking, tracking-tag removal and what counts as third party.
use adblock::{Engine, request::Request};
use std::collections::HashSet;
use url::Url;

const TRACKING: [&str; 21] = ["fbclid", "gclid", "gclsrc", "dclid", "gbraid", "wbraid", "msclkid", "twclid", "ttclid",
    "yclid", "igshid", "mc_eid", "mc_cid", "_hsenc", "_hsmi", "mkt_tok", "vero_id", "oly_anon_id", "oly_enc_id", "igsh", "srsltid"];

#[derive(Debug, PartialEq)]
pub enum Decision { Allow, Block, Redirect(String) }

pub struct Ask<'a> {
    pub url: &'a str,
    /// Address of the page in the tab. Empty when unknown, for example a background worker.
    pub top: &'a str,
    pub kind: &'a str,
    pub main: bool,
    pub method: &'a str,
}

/// Hosts on this computer have no certificate, and their traffic never leaves it.
pub fn is_local(host: &str) -> bool {
    host == "localhost" || host.ends_with(".localhost") || host == "127.0.0.1" || host == "[::1]"
}
pub fn host_of(url: &str) -> String {
    Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_default()
}
/// Registrable domain, or the host itself for IP addresses and localhost.
pub fn site_of(url: &str) -> String {
    let host = host_of(url);
    if host.starts_with('[') || host.parse::<std::net::Ipv4Addr>().is_ok() || is_local(&host) { return host; }
    psl::domain_str(&host).map(str::to_owned).unwrap_or(host)
}
pub fn third_party(top: &str, url: &str) -> bool {
    top.is_empty() || site_of(top) != site_of(url)
}

pub struct Blocker(Engine);
impl Blocker {
    pub fn from_lists(text: String) -> Self { Self(Engine::new_with_list_text(text)) }
    pub fn from_saved(data: &[u8]) -> Option<Self> {
        let mut e = Engine::default();
        e.deserialize(data).ok()?;
        Some(Self(e))
    }
    pub fn save(&self) -> Vec<u8> { self.0.serialize() }

    pub fn blocks(&self, a: &Ask) -> bool {
        let Ok(r) = Request::new(a.url, a.top, a.kind, a.method) else { return false };
        let m = self.0.check_network_request(&r);
        m.important || (m.filter.is_some() && m.exception.is_none())
    }
    /// Selectors for leftover ad boxes on this page.
    pub fn hide(&self, url: &str) -> Vec<String> {
        self.0.url_cosmetic_resources(url).hide_selectors.into_iter().collect()
    }
}

pub fn decide(b: Option<&Blocker>, https_only: bool, insecure: &HashSet<String>, a: &Ask) -> Decision {
    let Ok(mut u) = Url::parse(a.url) else { return Decision::Block };
    if !matches!(u.scheme(), "http" | "https" | "ws" | "wss") { return Decision::Allow; }
    if let (Some(b), false) = (b, a.main) {
        if b.blocks(a) { return Decision::Block; }
    }
    let host = u.host_str().unwrap_or("").to_owned();
    let mut changed = false;
    if https_only && !is_local(&host) && !insecure.contains(&host) {
        let to = match u.scheme() { "http" => "https", "ws" => "wss", _ => "" };
        if !to.is_empty() { changed = u.set_scheme(to).is_ok(); }
    }
    if a.main && b.is_some() && a.method == "GET" { changed |= strip(&mut u); }
    if changed { Decision::Redirect(u.into()) } else { Decision::Allow }
}

fn strip(u: &mut Url) -> bool {
    let Some(q) = u.query() else { return false };
    let bad = |pair: &str| {
        let k = pair.split('=').next().unwrap_or("").to_ascii_lowercase();
        k.starts_with("utm_") || TRACKING.contains(&k.as_str())
    };
    if !q.split('&').any(bad) { return false; }
    // Kept pairs are copied exactly, so sites that depend on their own encoding still work.
    let kept = q.split('&').filter(|p| !bad(p)).collect::<Vec<_>>().join("&");
    u.set_query((!kept.is_empty()).then_some(&kept));
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    fn ask<'a>(url: &'a str, top: &'a str, kind: &'a str) -> Ask<'a> { Ask { url, top, kind, main: kind == "document", method: "GET" } }
    fn lists() -> Blocker {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../lists/");
        let t = ["easylist.txt", "easyprivacy.txt"].map(|f| std::fs::read_to_string(format!("{dir}{f}")).unwrap()).join("\n");
        Blocker::from_lists(t)
    }
    #[test]
    fn blocks_trackers_and_survives_saving() {
        let b = lists();
        let saved = Blocker::from_saved(&b.save()).unwrap();
        for b in [&b, &saved] {
            assert!(b.blocks(&ask("https://www.google-analytics.com/analytics.js", "https://news.com/", "script")));
            assert!(b.blocks(&ask("https://connect.facebook.net/en_US/fbevents.js", "https://news.com/", "script")));
            assert!(b.blocks(&ask("wss://pixel.facebook.com/x", "https://news.com/", "websocket")) || b.blocks(&ask("https://securepubads.g.doubleclick.net/tag/js/gpt.js", "https://news.com/", "script")));
            assert!(!b.blocks(&ask("https://upload.wikimedia.org/a.png", "https://en.wikipedia.org/", "image")));
            assert!(!b.hide("https://news.com/").is_empty());
        }
    }
    #[test]
    fn upgrades_and_strips() {
        let none = HashSet::new();
        let b = lists();
        let d = |u, t, k| decide(Some(&b), true, &none, &ask(u, t, k));
        assert_eq!(d("http://a.com/?utm_source=x&FBCLID=1&keep=%20a+b", "", "document"), Decision::Redirect("https://a.com/?keep=%20a+b".into()));
        assert_eq!(d("https://a.com/?gclid=1", "", "document"), Decision::Redirect("https://a.com/".into()));
        assert_eq!(d("ws://a.com/s", "https://a.com/", "websocket"), Decision::Redirect("wss://a.com/s".into()));
        assert_eq!(d("http://localhost:3/", "", "document"), Decision::Allow);
        assert_eq!(d("https://a.com/?x=1", "", "document"), Decision::Allow);
        let ok = HashSet::from(["a.com".to_string()]);
        assert_eq!(decide(None, true, &ok, &ask("http://a.com/", "", "document")), Decision::Allow);
        assert_eq!(decide(None, false, &none, &ask("http://a.com/?gclid=1", "", "document")), Decision::Allow);
    }
    #[test]
    fn knows_third_parties() {
        assert!(!third_party("https://news.bbc.co.uk/", "https://static.bbc.co.uk/x"));
        assert!(third_party("https://a.co.uk/", "https://b.co.uk/"));
        assert!(third_party("https://a.github.io/", "https://b.github.io/"));
        assert!(third_party("http://localhost:1/", "http://127.0.0.1:1/"));
        assert!(third_party("http://localhost:1/", "http://b.localhost:1/"));
        assert!(third_party("", "https://a.com/"));
    }
}

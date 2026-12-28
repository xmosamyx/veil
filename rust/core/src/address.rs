//! Turns what the user typed into an address or a private search.
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use url::Url;

const KEEP: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'!').remove(b'~')
    .remove(b'*').remove(b'\'').remove(b'(').remove(b')');

pub const ENGINES: [(&str, &str); 3] = [
    ("duckduckgo", "https://duckduckgo.com/?q="),
    ("startpage", "https://www.startpage.com/sp/search?query="),
    ("brave", "https://search.brave.com/search?q="),
];

pub fn search_url(engine: &str, text: &str) -> String {
    let base = ENGINES.iter().find(|(n, _)| *n == engine).unwrap_or(&ENGINES[0]).1;
    format!("{base}{}", utf8_percent_encode(text, KEEP))
}

const SUGGEST: [(&str, &str); 3] = [
    ("duckduckgo", "https://duckduckgo.com/ac/?type=list&q="),
    ("startpage", "https://www.startpage.com/osuggestions?q="),
    ("brave", "https://search.brave.com/api/suggest?q="),
];
/// Where to ask for suggestions. None for anything that does not look like a search: addresses,
/// e-mail addresses and long codes are never sent.
pub fn suggest_url(engine: &str, text: &str) -> Option<String> {
    let s = text.trim();
    let n = s.chars().count();
    if !(2..=100).contains(&n) || s.contains(|c: char| c.is_control() || c == '@') || s.contains("://") { return None; }
    if !s.contains(char::is_whitespace) && (n > 30 || s.contains(['.', ':', '/', '\\'])) { return None; }
    let base = SUGGEST.iter().find(|(n, _)| *n == engine).unwrap_or(&SUGGEST[0]).1;
    Some(format!("{base}{}", utf8_percent_encode(s, KEEP)))
}
/// Reads the answer, `["typed", ["one", "two"]]`. Anything unexpected gives no suggestions.
pub fn suggestions(body: &[u8], typed: &str) -> Vec<String> {
    let Ok(v) = serde_json::from_slice::<serde_json::Value>(body) else { return vec![] };
    let mut out: Vec<String> = vec![];
    for x in v[1].as_array().into_iter().flatten().filter_map(|x| x.as_str()) {
        let hidden = |c: char| c.is_control() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{ad}');
        let x = if x.chars().count() <= 200 && !x.contains(hidden) { x.trim() } else { continue };
        if !x.is_empty() && x != typed.trim() && !out.iter().any(|o| o == x) { out.push(x.into()); }
        if out.len() == 6 { break; }
    }
    out
}

pub fn to_url(input: &str, engine: &str) -> Option<String> {
    let s: String = input.trim().chars().take(20_000).collect();
    if s.is_empty() {
        return None;
    }
    let or_search = |u: String| Url::parse(&u).map(String::from).unwrap_or_else(|_| search_url(engine, &s));
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return Some(or_search(s.clone()));
    }
    if s.contains(char::is_whitespace) {
        return Some(search_url(engine, &s));
    }
    let authority = s.split(['/', '?', '#']).next().unwrap_or("");
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) => (h, Some(p)),
        _ => (authority, None),
    };
    if ["localhost", "127.0.0.1", "[::1]"].contains(&host.to_ascii_lowercase().as_str()) {
        return Some(or_search(format!("http://{s}")));
    }
    let parts: Vec<&str> = host.split('.').collect();
    let ip = parts.len() == 4 && parts.iter().all(|p| p.parse::<u8>().is_ok());
    let last = parts.last().copied().unwrap_or("");
    // "3.14" is a number, "news.com" is a site. A user name before "@" can disguise an address.
    let site = parts.len() > 1 && !host.contains([':', '@']) && parts.iter().all(|p| !p.is_empty())
        && !last.starts_with(|c: char| c.is_ascii_digit());
    let _ = port;
    Some(if ip || site { or_search(format!("https://{s}")) } else { search_url(engine, &s) })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn suggestions_are_limited_to_searches() {
        for s in ["otter f", "otter", "what is 2.5", "c++"] { assert!(suggest_url("brave", s).unwrap().starts_with("https://search.brave.com/api/suggest?q="), "{s}"); }
        for s in ["", "a", "news.com", "news.com/a b://", "https://x", "localhost:80", "a/b", "me@news.com", "mail me@news.com", "a\nb c", "Zk3vP0q8Lm2Xw7Rt5Yb9Nc4Hd6Jf1Gs"] { assert_eq!(suggest_url("brave", s), None, "{s}"); }
        assert_eq!(suggest_url("nonsense", " a&b c ").unwrap(), "https://duckduckgo.com/ac/?type=list&q=a%26b%20c");
        assert_eq!(suggestions(br#"["ot",["otter","ot","otter",5,"  ","a\u202eb","x\ny","otters"]]"#, "ot"), ["otter", "otters"]);
        assert_eq!(suggestions(br#"["o",["1","2","3","4","5","6","7"]]"#, "o").len(), 6);
        for bad in [&b"<html>"[..], b"{}", b"[]", b"[1,{}]", b""] { assert!(suggestions(bad, "x").is_empty()); }
    }
    #[test]
    fn tells_addresses_from_searches() {
        let to = |s| to_url(s, "duckduckgo").unwrap();
        assert_eq!(to("news.com"), "https://news.com/");
        assert_eq!(to("news.com:8443/a?b#c"), "https://news.com:8443/a?b#c");
        assert_eq!(to("localhost:3000"), "http://localhost:3000/");
        assert_eq!(to("1.1.1.1"), "https://1.1.1.1/");
        for s in ["what is 2.5", "file:///C:/Windows/win.ini", "javascript:alert(1)", "3.14", "hello", "me@news.com", "veil://ui/", "chrome://settings", "data:text/html,x", "a..b"] {
            assert!(to(s).starts_with("https://duckduckgo.com/?q="), "{s} -> {}", to(s));
        }
        assert_eq!(to("a&b c"), "https://duckduckgo.com/?q=a%26b%20c");
        assert_eq!(to_url("  ", "brave"), None);
    }
}

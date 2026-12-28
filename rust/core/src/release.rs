//! Reads what GitHub says about the newest release. Only a plain version number is ever used.
fn parts(v: &str) -> Option<[u32; 3]> {
    let mut out = [0; 3];
    let mut it = v.split('.');
    for o in &mut out {
        let p = it.next()?;
        if p.is_empty() || p.len() > 4 || !p.bytes().all(|b| b.is_ascii_digit()) { return None; }
        *o = p.parse().ok()?;
    }
    it.next().is_none().then_some(out)
}
pub fn latest(body: &[u8]) -> Option<String> {
    let v: serde_json::Value = serde_json::from_slice(body).ok()?;
    if v["draft"] == true || v["prerelease"] == true { return None; }
    let [a, b, c] = parts(v["tag_name"].as_str()?.trim_start_matches('v'))?;
    Some(format!("{a}.{b}.{c}"))
}
pub fn newer(found: &str, mine: &str) -> bool { matches!((parts(found), parts(mine)), (Some(f), Some(m)) if f > m) }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_believes_plain_newer_versions() {
        assert_eq!(latest(br#"{"tag_name":"v1.10.0","draft":false,"prerelease":false}"#).as_deref(), Some("1.10.0"));
        for bad in [&br#"{"tag_name":"v2.0.0","prerelease":true}"#[..], br#"{"tag_name":"v2.0.0","draft":true}"#, br#"{"tag_name":"2.0"}"#, br#"{"tag_name":"2.0.0-beta"}"#, br#"{"tag_name":"<b>2.0.0"}"#, br#"{"tag_name":5}"#, br#"{"message":"Not Found"}"#, b"[]", b"<html>", b""] { assert_eq!(latest(bad), None); }
        for (f, m, yes) in [("1.10.0", "1.9.9", true), ("2.0.0", "1.9.9", true), ("1.2.0", "1.2.0", false), ("1.1.9", "1.2.0", false), ("x", "1.0.0", false)] { assert_eq!(newer(f, m), yes, "{f} {m}"); }
    }
}

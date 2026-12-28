//! Everything that touches the disk: the encrypted vault (bookmarks, settings) and temporary
//! downloads, which are encrypted with a key that only ever lives in memory.
use aes_gcm::{Aes256Gcm, KeyInit, aead::{Aead, Payload}};
use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use serde::{Deserialize, Serialize};
use std::{fs, io::{self, Read, Write}, path::{Path, PathBuf}, time::Duration};
use zeroize::Zeroizing;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub block_trackers: bool, pub https_only: bool, pub reduce_fingerprint: bool, pub encrypted_dns: bool,
    pub block_devices: bool, pub block_screenshots: bool, pub search: String, pub suggest: bool, pub updates: bool,
}
impl Default for Settings {
    fn default() -> Self {
        Self { block_trackers: true, https_only: true, reduce_fingerprint: true, encrypted_dns: true, block_devices: true, block_screenshots: true, search: "duckduckgo".into(), suggest: false, updates: true }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Bookmark { pub url: String, pub title: String }
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Saved { pub settings: Settings, pub bookmarks: Vec<Bookmark> }

/// The JavaScript and Rust versions share this file. Its key is kept in the JavaScript engine's own "Local State"
/// file, protected by Windows for this account: `v10`, a 12-byte nonce, then AES-256-GCM.
pub struct Vault { file: PathBuf, keys: PathBuf, pub data: Saved }
impl Vault {
    pub fn open(folder: &Path) -> Self {
        let (file, keys) = (folder.join("vault.bin"), folder.join("engine").join("Local State"));
        let mut data = Saved::default();
        if let Ok(raw) = fs::read(&file) {
            match unlock(&raw, &keys).and_then(|p| serde_json::from_slice::<Saved>(&p).ok()) {
                Some(d) => {
                    data = d;
                    data.bookmarks.retain(|b| b.url.starts_with("https://") || b.url.starts_with("http://"));
                }
                // Unreadable on this Windows account: keep it aside rather than overwrite it.
                None => { let _ = fs::rename(&file, format!("{}.unreadable-{}", file.display(), crate::random_id())); }
            }
        }
        Self { file, keys, data }
    }
    pub fn save(&self) -> io::Result<()> {
        let plain = Zeroizing::new(serde_json::to_vec(&self.data)?);
        let key = match saved_key(&self.keys) { Some(k) => k, None => new_key(&self.keys)? };
        let mut nonce = [0u8; 12];
        getrandom::fill(&mut nonce).map_err(|_| io::Error::other("no random numbers"))?;
        let sealed = cipher(&key)?.encrypt(&nonce.into(), &plain[..]).map_err(|_| io::Error::other("could not encrypt"))?;
        replace(&self.file, &[b"v10", &nonce[..], &sealed].concat())
    }
}
fn cipher(key: &Key) -> io::Result<Aes256Gcm> { Aes256Gcm::new_from_slice(&key[..]).map_err(|_| io::Error::other("bad key")) }
fn replace(file: &Path, bytes: &[u8]) -> io::Result<()> {
    let tmp = file.with_extension("tmp");
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, file)
}
fn unlock(raw: &[u8], keys: &Path) -> Option<Zeroizing<Vec<u8>>> {
    // Before the two versions shared a file, this one used Windows' encryption directly.
    let Some(rest) = raw.strip_prefix(b"v10") else { return dpapi(raw, false).ok().map(Zeroizing::new) };
    let (nonce, sealed) = rest.split_at_checked(12)?;
    let nonce: [u8; 12] = nonce.try_into().ok()?;
    cipher(&saved_key(keys)?).ok()?.decrypt(&nonce.into(), sealed).ok().map(Zeroizing::new)
}
fn saved_key(keys: &Path) -> Option<Key> {
    let state: serde_json::Value = serde_json::from_slice(&fs::read(keys).ok()?).ok()?;
    let sealed = BASE64.decode(state["os_crypt"]["encrypted_key"].as_str()?).ok()?;
    let plain = Zeroizing::new(dpapi(sealed.strip_prefix(b"DPAPI")?, false).ok()?);
    Some(Zeroizing::new(plain[..].try_into().ok()?))
}
fn new_key(keys: &Path) -> io::Result<Key> {
    let mut key = Zeroizing::new([0u8; 32]);
    getrandom::fill(&mut key[..]).map_err(|_| io::Error::other("no random numbers"))?;
    let sealed = BASE64.encode([b"DPAPI", &dpapi(&key[..], true)?[..]].concat());
    if let Some(d) = keys.parent() { fs::create_dir_all(d)?; }
    replace(keys, &serde_json::to_vec(&serde_json::json!({ "os_crypt": { "audit_enabled": true, "encrypted_key": sealed } }))?)?;
    Ok(key)
}

/// Windows' own per-account encryption.
fn dpapi(data: &[u8], protect: bool) -> io::Result<Vec<u8>> {
    use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    use std::ptr::{null, null_mut};
    let ok = unsafe {
        if protect { CryptProtectData(&input, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) }
        else { CryptUnprotectData(&input, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) }
    };
    if ok == 0 { return Err(io::Error::last_os_error()); }
    let v = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec() };
    unsafe { LocalFree(out.pbData as _) };
    Ok(v)
}

const CHUNK: usize = 1 << 20;
const TAG: usize = 16;
type Key = Zeroizing<[u8; 32]>;

/// AES-256-GCM in 1 MB pieces. Position and "last piece" are part of each nonce, so pieces cannot be
/// moved, dropped or added without decryption failing.
fn crypt(key: &Key, src: &Path, dst: &Path, seal: bool) -> io::Result<()> {
    let bad = || io::Error::new(io::ErrorKind::InvalidData, "The file was changed or is damaged");
    let aes = Aes256Gcm::new_from_slice(&key[..]).map_err(|_| bad())?;
    let mut from = fs::File::open(src)?;
    let mut to = fs::File::create(dst)?;
    let mut prefix = [0u8; 7];
    if seal {
        getrandom::fill(&mut prefix).map_err(|_| io::Error::other("no random numbers"))?;
        to.write_all(&prefix)?;
    } else { from.read_exact(&mut prefix).map_err(|_| bad())?; }
    let size = if seal { CHUNK } else { CHUNK + TAG };
    let read = |f: &mut fs::File| -> io::Result<Zeroizing<Vec<u8>>> {
        let mut v = Zeroizing::new(Vec::with_capacity(size));
        f.take(size as u64).read_to_end(&mut v)?;
        Ok(v)
    };
    let mut now = read(&mut from)?;
    for n in 0u32.. {
        let next = if now.len() == size { read(&mut from)? } else { Zeroizing::new(vec![]) };
        let last = next.is_empty();
        let mut nonce = [0u8; 12];
        nonce[..7].copy_from_slice(&prefix);
        nonce[7..11].copy_from_slice(&n.to_be_bytes());
        nonce[11] = last as u8;
        let msg = Payload { msg: &now[..], aad: b"veil" };
        let out = Zeroizing::new(if seal { aes.encrypt(&nonce.into(), msg) } else { aes.decrypt(&nonce.into(), msg) }.map_err(|_| bad())?);
        to.write_all(&out)?;
        if last { return to.flush(); }
        now = next;
    }
    Err(io::Error::other("The file is too large"))
}

fn remove(p: &Path) -> bool {
    for _ in 0..4 {
        match fs::remove_file(p) { Ok(()) => return true, Err(e) if e.kind() == io::ErrorKind::NotFound => return true, Err(_) => std::thread::sleep(Duration::from_millis(60)) }
    }
    false
}
/// File by file, so one that is in use does not protect the others.
pub fn clear(dir: &Path) -> bool {
    let mut ok = true;
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = e.path();
        // A link is removed itself, never followed.
        if e.file_type().is_ok_and(|t| t.is_dir()) { ok = clear(&p) && fs::remove_dir(&p).is_ok() && ok; }
        else { ok = remove(&p) && ok; }
    }
    ok
}

/// Each key gets its own subfolder, so a file another app holds open can never block Veil.
pub struct TempFiles { base: PathBuf, dir: PathBuf, key: Key }
/// What a background thread needs to encrypt or decrypt one file.
#[derive(Clone)]
pub struct Locker { dir: PathBuf, key: Key }

impl TempFiles {
    /// The flag is false if another app still has an old file open.
    pub fn new(base: PathBuf) -> io::Result<(Self, bool)> {
        let mut t = Self { dir: base.clone(), base, key: Zeroizing::new([0; 32]) };
        let clean = t.reset()?;
        Ok((t, clean))
    }
    pub fn wipe(&mut self) -> bool { self.key = Zeroizing::new([0; 32]); clear(&self.base) }
    pub fn reset(&mut self) -> io::Result<bool> {
        let clean = self.wipe();
        getrandom::fill(&mut self.key[..]).map_err(|_| io::Error::other("no random numbers"))?;
        self.dir = self.base.join(crate::random_id());
        fs::create_dir_all(self.dir.join("open"))?;
        Ok(clean)
    }
    /// Deletes everything left from earlier keys. False if something is still in use.
    pub fn sweep(&self) -> bool {
        let mut ok = true;
        for e in fs::read_dir(&self.base).into_iter().flatten().flatten() {
            let p = e.path();
            if p == self.dir { continue; }
            ok = if p.is_dir() { clear(&p) && fs::remove_dir(&p).is_ok() } else { remove(&p) } && ok;
        }
        ok
    }
    pub fn locker(&self) -> Locker { Locker { dir: self.dir.clone(), key: self.key.clone() } }
}
impl Locker {
    pub fn part(&self, id: &str) -> PathBuf { self.dir.join(format!("{id}.part")) }
    pub fn sealed(&self, id: &str) -> PathBuf { self.dir.join(format!("{id}.bin")) }
    pub fn seal(&self, id: &str) -> io::Result<()> {
        let done = crypt(&self.key, &self.part(id), &self.sealed(id), true);
        let gone = remove(&self.part(id));
        if done.is_err() || !gone { remove(&self.sealed(id)); }
        done.and(if gone { Ok(()) } else { Err(io::Error::other("The unencrypted copy could not be removed")) })
    }
    pub fn decrypt_to(&self, id: &str, dest: &Path) -> io::Result<()> {
        if let Err(e) = crypt(&self.key, &self.sealed(id), dest, false) { remove(dest); return Err(e); }
        // Marks the file as "from the internet" so Windows applies its own safety checks.
        let _ = fs::write(format!("{}:Zone.Identifier", dest.display()), "[ZoneTransfer]\r\nZoneId=3\r\n");
        Ok(())
    }
    pub fn open_copy(&self, id: &str, name: &str) -> io::Result<PathBuf> {
        let dir = self.dir.join("open").join(crate::random_id());
        fs::create_dir_all(&dir)?;
        let dest = dir.join(safe_name(name));
        self.decrypt_to(id, &dest)?;
        Ok(dest)
    }
    pub fn discard(&self, id: &str) { remove(&self.sealed(id)); remove(&self.part(id)); }
}

/// A site chooses download names, so keep only the last part and characters Windows allows.
pub fn safe_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let s: String = last.chars().map(|c| if c.is_control() || "<>:\"|?*".contains(c) || ('\u{202a}'..='\u{202e}').contains(&c) || ('\u{2066}'..='\u{2069}').contains(&c) { '_' } else { c }).collect();
    let s = s.trim_matches([' ', '.']);
    let stem = s.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    let device = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.ends_with(|c: char| c.is_ascii_digit()));
    if s.is_empty() { return "download".into(); }
    // Keep the ending when shortening, because it decides what the file is.
    let (base, ext) = match s.rsplit_once('.') { Some((b, e)) if e.chars().count() <= 20 => (b, format!(".{e}")), _ => (s, String::new()) };
    format!("{}{}{ext}", if device { "_" } else { "" }, base.chars().take(120).collect::<String>())
}

/// Files that can run programs. These can be kept, but not opened from Veil.
pub fn risky(name: &str) -> bool {
    const EXT: &str = " exe msi msix appx bat cmd com scr pif ps1 psm1 vbs vbe js jse wsf wsh hta cpl msc reg lnk url jar iso img vhd vhdx application appref-ms chm dll sct settingcontent-ms docm xlsm pptm ";
    name.rsplit_once('.').is_some_and(|(_, e)| EXT.contains(&format!(" {} ", e.trim().to_ascii_lowercase())))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("veil-core-{}", crate::random_id()));
        fs::create_dir_all(&d).unwrap();
        d
    }
    #[test]
    fn files_round_trip_and_tampering_fails() {
        let d = dir();
        let (mut t, clean) = TempFiles::new(d.join("temp")).unwrap();
        assert!(clean);
        let l = t.locker();
        for (id, n) in [("empty", 0), ("small", 5), ("exact", CHUNK), ("two", CHUNK * 2), ("big", CHUNK * 2 + 77)] {
            let body: Vec<u8> = b"ZEBRAMARK ".iter().cycle().take(n).copied().collect();
            fs::write(l.part(id), &body).unwrap();
            l.seal(id).unwrap();
            assert!(!l.part(id).exists());
            let enc = fs::read(l.sealed(id)).unwrap();
            assert!(!enc.windows(9).any(|w| w == b"ZEBRAMARK"));
            let open = l.open_copy(id, "../../a.txt").unwrap();
            assert!(open.starts_with(d.join("temp")) && open.ends_with("a.txt"));
            assert_eq!(fs::read(&open).unwrap(), body);
            assert!(fs::read_to_string(format!("{}:Zone.Identifier", open.display())).unwrap().contains("ZoneId=3"));
        }
        let good = fs::read(l.sealed("big")).unwrap();
        let mut flipped = good.clone(); flipped[500] ^= 1;
        let mut swapped = good.clone(); let p = CHUNK + TAG; let (a, b) = swapped[7..].split_at_mut(p); a.swap_with_slice(&mut b[..p]);
        for bad in [flipped, swapped, good[..7 + p].to_vec(), good[..7].to_vec(), vec![]] {
            fs::write(l.sealed("big"), bad).unwrap();
            assert!(l.decrypt_to("big", &d.join("out")).is_err());
            assert!(!d.join("out").exists());
        }
        assert!(t.wipe());
        assert_eq!(fs::read_dir(d.join("temp")).unwrap().count(), 0);
        fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn vault_is_encrypted_and_keeps_unreadable_files() {
        let d = dir();
        let f = d.join("vault.bin");
        let mut v = Vault::open(&d);
        assert_eq!(v.data, Saved::default());
        v.data.bookmarks.push(Bookmark { url: "https://a.com/".into(), title: "ZEBRAMARK".into() });
        v.data.settings.search = "brave".into();
        v.save().unwrap();
        let first = fs::read(&f).unwrap();
        assert!(first.starts_with(b"v10") && !first.windows(9).any(|w| w == b"ZEBRAMARK"));
        assert_eq!(Vault::open(&d).data, v.data);
        v.save().unwrap(); // the same key, a new nonce
        assert_ne!(fs::read(&f).unwrap(), first);
        assert_eq!(Vault::open(&d).data, v.data);
        fs::write(&f, dpapi(&serde_json::to_vec(&v.data).unwrap(), true).unwrap()).unwrap(); // the older format
        assert_eq!(Vault::open(&d).data, v.data);
        let mut bad = first; *bad.last_mut().unwrap() ^= 1;
        for junk in [&bad[..], b"junk", b"v10", b"v10 short"] {
            fs::write(&f, junk).unwrap();
            assert_eq!(Vault::open(&d).data, Saved::default());
            assert!(!f.exists());
        }
        assert_eq!(fs::read_dir(&d).unwrap().count(), 5); // four kept aside, and the key folder
        fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn download_names_are_safe() {
        for (i, o) in [("..\\..\\x.txt", "x.txt"), ("a:b.txt", "a_b.txt"), ("con.txt", "_con.txt"), ("", "download"), ("...", "download"), ("ok.pdf. ", "ok.pdf"), ("gpj.\u{202e}exe", "gpj._exe")] { assert_eq!(safe_name(i), o); }
        assert!(safe_name(&format!("{}.exe", "a".repeat(400))).ends_with(".exe"));
        assert!(risky("a.EXE") && risky("x.settingcontent-ms") && !risky("a.pdf") && !risky("exe"));
    }
}

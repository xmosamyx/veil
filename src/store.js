'use strict';
// Everything that touches the disk: the encrypted vault (bookmarks, settings)
// and temporary downloads, encrypted with a key that only ever lives in memory.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { safeStorage } = require('electron');

const DEFAULTS = {
  settings: {
    blockTrackers: true, httpsOnly: true, reduceFingerprint: true, encryptedDns: true,
    blockDevices: true, blockScreenshots: true, search: 'duckduckgo', suggest: false, updates: true,
  },
  bookmarks: [],
};

class Vault {
  constructor(file) { this.file = file; this.data = structuredClone(DEFAULTS); }

  load() {
    let raw;
    try { raw = fs.readFileSync(this.file); } catch { return; }
    try {
      const saved = JSON.parse(safeStorage.decryptString(raw));
      for (const k of Object.keys(DEFAULTS.settings)) {
        if (typeof saved.settings?.[k] === typeof DEFAULTS.settings[k]) this.data.settings[k] = saved.settings[k];
      }
      if (Array.isArray(saved.bookmarks)) {
        this.data.bookmarks = saved.bookmarks.filter((b) => /^https?:\/\//.test(b?.url)).map((b) => ({ url: b.url, title: String(b.title) }));
      }
    } catch {
      // Unreadable on this Windows account: keep it aside rather than overwrite it.
      fs.renameSync(this.file, `${this.file}.unreadable-${Date.now()}`);
    }
  }

  save() {
    if (!safeStorage.isEncryptionAvailable()) return false; // never fall back to plain text
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, safeStorage.encryptString(JSON.stringify(this.data)));
    fs.renameSync(tmp, this.file);
    return true;
  }
}

class TempFiles {
  // Each key gets its own subfolder, so a file another app holds open can never block Veil.
  constructor(base) { this.base = base; this.list = []; this.leftovers = !this.reset(); }

  /** Forget the key and delete the files. False if another app still has one open. */
  wipe() {
    if (this.key) this.key.fill(0);
    this.key = null;
    this.list = [];
    const drop = (p) => {
      try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 2, retryDelay: 60 }); return true; } catch { return false; }
    };
    // File by file, so one that is in use does not protect the others.
    const clear = (dir) => {
      let ok = true;
      for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) ok = clear(p) && ok;
        ok = drop(p) && ok;
      }
      return ok;
    };
    return clear(this.base);
  }

  reset() {
    const clean = this.wipe();
    this.key = crypto.randomBytes(32);
    this.dir = path.join(this.base, crypto.randomUUID());
    fs.mkdirSync(path.join(this.dir, 'open'), { recursive: true });
    return clean;
  }

  partPath(id) { return path.join(this.dir, `${id}.part`); }

  add(name) {
    const f = { id: crypto.randomUUID(), name: path.basename(name) || 'download', state: 'downloading', got: 0, total: 0 };
    this.list.unshift(f);
    return f;
  }

  async seal(f) {
    const key = this.key;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const part = this.partPath(f.id);
    try {
      await pipeline(fs.createReadStream(part), cipher, fs.createWriteStream(path.join(this.dir, `${f.id}.bin`)));
    } finally {
      fs.rmSync(part, { force: true, maxRetries: 3, retryDelay: 100 });
    }
    f.iv = iv; f.tag = cipher.getAuthTag(); f.state = 'encrypted';
  }

  async decryptTo(f, dest) {
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, f.iv);
    d.setAuthTag(f.tag);
    try {
      await pipeline(fs.createReadStream(path.join(this.dir, `${f.id}.bin`)), d, fs.createWriteStream(dest));
    } catch (e) {
      fs.rmSync(dest, { force: true });
      throw e;
    }
    // Mark as "from the internet" so Windows applies its own safety checks.
    try { fs.writeFileSync(`${dest}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n'); } catch { /* not NTFS */ }
  }

  async openCopy(f) {
    const dir = path.join(this.dir, 'open', crypto.randomUUID());
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, f.name);
    await this.decryptTo(f, dest);
    return dest;
  }

  remove(f) {
    this.list = this.list.filter((x) => x !== f);
    for (const ext of ['bin', 'part']) fs.rmSync(path.join(this.dir, `${f.id}.${ext}`), { force: true, maxRetries: 3 });
  }
}

module.exports = { Vault, TempFiles, DEFAULTS };

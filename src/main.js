'use strict';
const {
  app, BrowserWindow, WebContentsView, Menu, clipboard, dialog, ipcMain, nativeTheme, protocol, session, shell,
} = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const protect = require('./protect');
const { Vault, TempFiles } = require('./store');

// ---- AI and bot lock -------------------------------------------------------
// These switches are how automation tools and AI agents take over a browser.
const REMOTE = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-allow-origins',
  'inspect', 'inspect-brk', 'inspect-port', 'enable-automation', 'load-extension', 'disable-web-security', 'no-sandbox',
  'user-data-dir', 'proxy-server', 'host-resolver-rules', 'ignore-certificate-errors', 'log-net-log', 'enable-logging'];
if (REMOTE.some((s) => app.commandLine.hasSwitch(s))) process.exit(3);

// ---- Where things live -----------------------------------------------------
const DATA = app.isPackaged
  ? path.join(path.dirname(process.execPath), '..', 'data')
  : process.env.VEIL_DATA || path.join(__dirname, '..', 'data');
const SCRATCH = path.join(DATA, 'engine');
fs.mkdirSync(SCRATCH, { recursive: true });
app.setPath('userData', SCRATCH);
app.setPath('sessionData', SCRATCH);
app.setPath('crashDumps', path.join(SCRATCH, 'crash'));
if (!app.requestSingleInstanceLock()) process.exit(0);

// "Local State" holds the Windows-protected key for the vault. The rest is engine scratch.
for (const f of fs.readdirSync(SCRATCH)) {
  if (f === 'Local State' || f === 'lockfile') continue;
  try { fs.rmSync(path.join(SCRATCH, f), { recursive: true, force: true }); } catch { /* in use */ }
}

app.enableSandbox();
app.commandLine.appendSwitch('site-per-process');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('no-pings');
// Third-party cookies are refused by the engine itself, including ones set by scripts.
app.commandLine.appendSwitch('test-third-party-cookie-phaseout');
app.commandLine.appendSwitch('disable-http-cache'); // default session only holds Veil's own window
// A proxy set up in Windows is used. Otherwise connect directly, without the automatic proxy search:
// that asks the local network by unencrypted lookup, and anyone on a shared Wi-Fi could answer it.
const hasProxy = (values) => /^[ \t]*ProxyEnable[ \t]+REG_DWORD[ \t]+0x0*[1-9a-f]/im.test(values) || /^[ \t]*AutoConfigURL[ \t]+REG_\w*SZ[ \t]+\S/im.test(values);
try {
  const reg = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  const values = execFileSync(reg, ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], { encoding: 'latin1', windowsHide: true, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  if (!hasProxy(values)) app.commandLine.appendSwitch('no-proxy-server');
} catch { /* cannot tell, so leave it to Windows: a proxy must never be bypassed */ }
protocol.registerSchemesAsPrivileged([{ scheme: 'veil', privileges: { standard: true, secure: true } }]);

const SEARCH = {
  duckduckgo: 'https://duckduckgo.com/?q=',
  startpage: 'https://www.startpage.com/sp/search?query=',
  brave: 'https://search.brave.com/search?q=',
};
const SUGGEST = {
  duckduckgo: 'https://duckduckgo.com/ac/?type=list&q=',
  startpage: 'https://www.startpage.com/osuggestions?q=',
  brave: 'https://search.brave.com/api/suggest?q=',
};
const VERSION = require('../package.json').version;
const UPDATE = {
  url: 'https://api.github.com/repos/xmosamyx/veil/releases/latest', page: 'https://github.com/xmosamyx/veil/releases/latest',
  first: 5000, again: 24 * 3600000, failed: 3600000,
};
const RISKY = /\.(exe|msi|msix|appx|bat|cmd|com|scr|pif|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|cpl|msc|reg|lnk|url|jar|iso|img|vhdx?|application|appref-ms|chm|dll|sct|settingcontent-ms|docm|xlsm|pptm)$/i;
const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome.split('.')[0]}.0.0.0 Safari/537.36`;

const SWITCH = 77; // tells the starter to open the other version
let switching = false;
let win, vault, files, ses, seed, fpScript, asker, asking, updating, updateTimer;
let update = { state: '', newest: '' };
let tabs = [];
let activeId = 0;
let nextId = 1;
let bounds = { x: 0, y: 84, width: 800, height: 600 };
let history = [];
let insecure = new Set();
let fullscreenTab = 0;

const settings = () => vault.data.settings;
const active = () => tabs.find((t) => t.id === activeId);
const byWc = (id) => tabs.find((t) => t.wcId === id);

// ---- State sent to the window ---------------------------------------------
let pushTimer;
function push() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (!win || win.isDestroyed()) return;
    win.webContents.send('state', snapshot());
  }, 30);
}
function snapshot() {
  return {
    activeId,
    tabs: tabs.map((t) => {
      const nh = t.view.webContents.navigationHistory;
      return {
        id: t.id, url: t.url, title: t.title, loading: t.loading, blocked: t.blocked, error: t.error, icon: t.icon,
        back: nh.canGoBack(), forward: nh.canGoForward(),
      };
    }),
    settings: settings(),
    update: { ...update, version: VERSION },
    engine: 'JavaScript', canSwitch: !!process.env.VEIL_STARTER,
    bookmarks: vault.data.bookmarks,
    history: history.slice(0, 200),
    downloads: files.list.map(({ id, name, state, got, total }) => ({ id, name, state, got, total, risky: RISKY.test(name) })),
  };
}
const signal = (name, arg) => win && !win.isDestroyed() && win.webContents.send('signal', name, arg);

// ---- Temporary browsing session -------------------------------------------
function applyDns() {
  // "secure" never falls back to unencrypted lookups. Quad9 also refuses known malicious sites.
  // Given by number, so that finding it needs no unencrypted lookup either.
  app.configureHostResolver(settings().encryptedDns
    ? { secureDnsMode: 'secure', secureDnsServers: ['https://9.9.9.9/dns-query', 'https://149.112.112.112/dns-query'] }
    : { secureDnsMode: 'off' });
}
function applyFingerprint() {
  if (fpScript) { ses.unregisterPreloadScript(fpScript); fpScript = null; }
  if (settings().reduceFingerprint) {
    fpScript = ses.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'page-preload.js') });
  }
}

function newSession() {
  // No "persist:" prefix, so cookies, cache and site data stay in memory.
  ses = session.fromPartition(`veil-${crypto.randomUUID()}`);
  seed = crypto.randomUUID();
  fpScript = null;
  insecure = new Set();
  history = [];
  ses.setUserAgent(UA, 'en-US,en');
  // Suggestions are asked for apart from the pages, without cookies.
  asking?.abort();
  asker = session.fromPartition(`veil-ask-${crypto.randomUUID()}`);
  asker.setUserAgent(UA, 'en-US,en');
  ses.setSpellCheckerEnabled(false); // otherwise it downloads dictionaries
  applyFingerprint();
  protect.install(ses, {
    settings,
    topUrl: (id) => byWc(id)?.top,
    setTop: (id, url) => { const t = byWc(id); if (t) t.top = url; },
    blocked: (id) => { const t = byWc(id); if (t) { t.blocked++; push(); } },
    insecureAllowed: (h) => insecure.has(h),
  });

  const harmless = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
  const askable = { media: 'use your camera or microphone', geolocation: 'see your location' };
  // Devices need an answer to the question below, so only pass the check once asking is allowed.
  ses.setPermissionCheckHandler((_wc, p) => harmless.has(p) || (!settings().blockDevices && p in askable));
  ses.setPermissionRequestHandler(async (wc, p, cb, details) => {
    if (harmless.has(p)) return cb(true);
    if (settings().blockDevices || !askable[p]) return cb(false);
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Block', 'Allow once'], defaultId: 0, cancelId: 0, noLink: true,
      message: `${new URL(details.requestingUrl || wc.getURL()).host} wants to ${askable[p]}.`,
    });
    cb(response === 1);
  });
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler(null);

  const owner = ses;
  ses.on('will-download', (_e, item) => {
    const f = files.add(item.getFilename());
    f.item = item;
    item.setSavePath(files.partPath(f.id));
    item.on('updated', () => { f.got = item.getReceivedBytes(); f.total = item.getTotalBytes(); push(); });
    item.once('done', async (_ev, state) => {
      f.item = null;
      if (owner !== ses || !files.list.includes(f)) { fs.rm(files.partPath(f.id), { force: true }, () => {}); return; }
      if (state === 'completed') {
        f.state = 'encrypting'; push();
        try { await files.seal(f); } catch { f.state = 'failed'; }
      } else {
        f.state = 'failed';
        fs.rm(files.partPath(f.id), { force: true }, () => {});
      }
      push();
    });
    signal('download');
    push();
  });
}

// ---- Tabs ------------------------------------------------------------------
function layout() {
  for (const t of tabs) {
    const show = t.id === activeId && !!t.url && !t.error;
    t.view.setVisible(show);
    if (!show) continue;
    const [w, h] = win.getContentSize();
    t.view.setBounds(fullscreenTab === t.id ? { x: 0, y: 0, width: w, height: h } : bounds);
  }
}

function createTab(url, { background = false } = {}) {
  const view = new WebContentsView({
    webPreferences: {
      session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true,
      webviewTag: false, devTools: false, spellcheck: false, additionalArguments: [`--veil-seed=${seed}`],
      safeDialogs: true, navigateOnDragDrop: false, enableWebSQL: false,
    },
  });
  const wc = view.webContents;
  const t = { id: nextId++, view, wcId: wc.id, url: '', top: '', title: '', loading: false, blocked: 0, error: null, icon: '', lastInput: 0 };
  tabs.push(t);
  win.contentView.addChildView(view);
  view.setBackgroundColor('#ffffff');
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');

  wc.on('input-event', (_e, i) => { if (/^(mouseDown|rawKeyDown|keyDown|touchStart|gestureTap)$/.test(i.type)) t.lastInput = Date.now(); });
  wc.setWindowOpenHandler(({ url: u, disposition }) => {
    // Pop-ups open as tabs, and only straight after the user clicked or typed.
    if (/^https?:/.test(u) && Date.now() - t.lastInput < 1500) {
      setImmediate(() => createTab(u, { background: disposition === 'background-tab' }));
    }
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e) => { if (!/^https?:/.test(e.url)) e.preventDefault(); });
  wc.on('will-attach-webview', (e) => e.preventDefault());
  wc.on('did-start-navigation', (e) => {
    if (!e.isMainFrame || e.isSameDocument) return;
    t.blocked = 0; t.error = null; t.icon = '';
    push();
  });
  wc.on('did-start-loading', () => { t.loading = true; push(); });
  wc.on('did-stop-loading', () => { t.loading = false; push(); });
  const visited = () => {
    const u = wc.getURL();
    if (!/^https?:/.test(u)) return;
    t.url = u; t.top = u; t.title = wc.getTitle() || u;
    if (history[0]?.url !== u) history.unshift({ url: u, title: t.title, at: Date.now() });
    history.length = Math.min(history.length, 1000);
    layout(); push();
  };
  wc.on('did-navigate', visited);
  wc.on('did-navigate-in-page', (_e, _u, main) => { if (main) visited(); });
  wc.on('page-title-updated', (_e, title) => {
    t.title = title;
    if (history[0]?.url === t.url) history[0].title = title;
    push();
  });
  wc.on('page-favicon-updated', async (_e, icons) => {
    const at = t.url;
    const src = icons.find((i) => /^(https?|data):/.test(i));
    if (!src) return;
    if (src.startsWith('data:image/')) { if (src.length < 90000) { t.icon = src; push(); } return; }
    try {
      const r = await wc.session.fetch(src, { credentials: 'omit' });
      const type = (r.headers.get('content-type') || '').split(';')[0];
      const buf = Buffer.from(await r.arrayBuffer());
      if (r.ok && /^image\/[\w.+-]+$/.test(type) && buf.length < 65536 && t.url === at) {
        t.icon = `data:${type};base64,${buf.toString('base64')}`; push();
      }
    } catch { /* no icon */ }
  });
  wc.on('dom-ready', () => {
    if (!settings().blockTrackers || !/^https?:/.test(wc.getURL())) return;
    try { const css = protect.hidingCss(wc.getURL()); if (css) wc.insertCSS(css, { cssOrigin: 'user' }).catch(() => {}); } catch { /* cosmetic only */ }
  });
  wc.on('did-fail-load', (_e, code, desc, failed, isMain) => {
    if (!isMain || code === -3) return;
    let host = ''; try { host = new URL(failed).hostname; } catch { /* keep empty */ }
    t.url = failed; t.loading = false;
    t.error = {
      code, desc, host,
      // Certificate problems never get a way around: they can mean interception.
      canUseHttp: failed.startsWith('https:') && settings().httpsOnly && !/CERT|SSL_PINNED/.test(desc),
    };
    layout(); push();
  });
  wc.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return;
    t.error = { code: 0, desc: 'PAGE_CRASHED', host: '', canUseHttp: false }; t.loading = false;
    layout(); push();
  });
  wc.on('enter-html-full-screen', () => { fullscreenTab = t.id; layout(); });
  wc.on('leave-html-full-screen', () => { fullscreenTab = 0; layout(); });
  wc.on('found-in-page', (_e, r) => { if (r.finalUpdate) signal('found', { at: r.activeMatchOrdinal, of: r.matches }); });
  wc.on('context-menu', (_e, p) => contextMenu(t, p));
  wc.on('before-input-event', shortcuts);

  if (!background) activeId = t.id;
  if (url) go(t, url); else { layout(); push(); }
  return t;
}

function go(t, input) {
  const url = toUrl(input);
  if (!url) return;
  t.error = null; t.url = url; t.title = url; t.loading = true;
  layout(); push();
  t.view.webContents.loadURL(url).catch(() => {}); // failures arrive through did-fail-load
}

function toUrl(input) {
  const s = String(input).trim().slice(0, 20000);
  if (!s) return '';
  const search = () => SEARCH[settings().search in SEARCH ? settings().search : 'duckduckgo'] + encodeURIComponent(s);
  if (/^https?:\/\//i.test(s)) { try { return new URL(s).href; } catch { return search(); } }
  if (/\s/.test(s)) return search();
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/i.test(s)) return `http://${s}`;
  if (/^[^/?#@:]+\.[^/?#@:.\d][^/?#@:.]*(:\d+)?([/?#]|$)/.test(s) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#]|$)/.test(s)) {
    try { return new URL(`https://${s}`).href; } catch { return search(); }
  }
  return search();
}

/** Only things that look like a search may be sent: no addresses, e-mail addresses or long codes. */
function maySuggest(s) {
  if (s.length < 2 || s.length > 100 || /[\u0000-\u001f\u007f]|:\/\/|@/.test(s)) return false;
  return /\s/.test(s) || (s.length <= 30 && !/[.:/\\]/.test(s));
}
async function suggest(text) {
  asking?.abort();
  const q = String(text).trim();
  if (!settings().suggest || !maySuggest(q)) return [];
  const a = asking = new AbortController();
  const timer = setTimeout(() => a.abort(), 4000);
  try {
    const ask = () => asker.fetch((SUGGEST[settings().search] || SUGGEST.duckduckgo) + encodeURIComponent(q), {
      credentials: 'omit', cache: 'no-store', redirect: 'error', signal: a.signal,
    });
    // An encrypted DNS lookup now and then fails on a new connection, so try once more.
    const r = await ask().catch(async () => {
      await new Promise((ok) => setTimeout(ok, 250));
      if (a.signal.aborted || !settings().suggest) throw new Error('stopped');
      return ask();
    });
    const body = r.ok ? await r.text() : '';
    if (body.length > 65536) return [];
    return cleanSuggestions(JSON.parse(body)?.[1], q);
  } catch { return []; } finally { clearTimeout(timer); }
}
function cleanSuggestions(list, q) {
  if (!Array.isArray(list)) return [];
  const ok = list.filter((x) => typeof x === 'string' && x.length <= 200 && !/[\p{Cc}\p{Cf}]/u.test(x)).map((x) => x.trim());
  return [...new Set(ok)].filter((x) => x && x !== q).slice(0, 6);
}

// ---- Update notice -----------------------------------------------------------
// Tells the user when a newer Veil is out. It never downloads or installs anything.
function planUpdate(ms) {
  clearTimeout(updateTimer);
  if (settings().updates && UPDATE.url) updateTimer = setTimeout(checkUpdate, ms);
}
function restartUpdate() {
  updating?.abort();
  updating = null;
  clearTimeout(updateTimer);
  update = { state: '', newest: '' };
  planUpdate(0);
}
async function checkUpdate() {
  const a = updating = new AbortController();
  const timer = setTimeout(() => a.abort(), 20000);
  const ask = () => asker.fetch(UPDATE.url, { credentials: 'omit', cache: 'no-store', redirect: 'error', signal: a.signal });
  let found = null;
  try {
    const r = await ask().catch(async () => { await new Promise((ok) => setTimeout(ok, 250)); a.signal.throwIfAborted(); return ask(); });
    const body = r.ok ? await r.text() : '';
    if (body.length <= 262144) found = latestIn(body);
  } catch { /* offline, or GitHub did not answer */ }
  clearTimeout(timer);
  if (updating !== a) return; // switched off meanwhile
  if (found) update = newer(found, VERSION) ? { state: 'new', newest: found } : { state: 'newest', newest: '' };
  else if (update.state !== 'new') update = { state: 'failed', newest: '' };
  push();
  planUpdate(found ? UPDATE.again : UPDATE.failed);
}
/** Only a plain version number is ever used from the answer. */
function latestIn(body) {
  try {
    const v = JSON.parse(body);
    if (v.draft === true || v.prerelease === true) return null;
    const m = /^v?(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/.exec(v.tag_name);
    return m && m.slice(1).map(Number).join('.');
  } catch { return null; }
}
function newer(found, mine) {
  const [f, m] = [found, mine].map((v) => v.split('.').map(Number));
  const i = f.findIndex((n, k) => n !== m[k]);
  return i >= 0 && f[i] > m[i];
}

function closeTab(id) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const [t] = tabs.splice(i, 1);
  if (fullscreenTab === id) fullscreenTab = 0;
  win.contentView.removeChildView(t.view);
  t.view.webContents.close();
  if (!tabs.length) createTab('');
  else if (activeId === id) activeId = tabs[Math.min(i, tabs.length - 1)].id;
  layout(); push();
}

function home(t) {
  // A blank page also stops whatever the old page was doing.
  t.url = ''; t.top = ''; t.title = ''; t.error = null; t.icon = ''; t.blocked = 0;
  t.view.webContents.loadURL('about:blank').catch(() => {});
  layout(); push(); signal('focus-address');
}

const STILL_OPEN = 'A decrypted download is still open in another app, so Windows would not let Veil delete it.';
async function erase() {
  const old = ses;
  files.list.forEach((f) => f.item?.cancel());
  for (const t of tabs) { win.contentView.removeChildView(t.view); t.view.webContents.close({ waitForBeforeUnload: false }); }
  tabs = []; fullscreenTab = 0;
  newSession();
  const clean = files.reset();
  createTab('');
  await old.closeAllConnections().catch(() => {});
  await old.clearData().catch(() => {});
  await old.clearCache().catch(() => {});
  await old.clearAuthCache().catch(() => {});
  return clean ? 'Tabs, cookies, history and downloads erased.' : `Tabs, cookies and history erased. ${STILL_OPEN} Close it, then erase again.`;
}

// ---- Menus and shortcuts ---------------------------------------------------
function contextMenu(t, p) {
  const wc = t.view.webContents;
  const items = [];
  const link = /^https?:/.test(p.linkURL) ? p.linkURL : '';
  if (link) items.push(
    { label: 'Open link in new tab', click: () => createTab(link, { background: true }) },
    { label: 'Copy link', click: () => clipboard.writeText(link) },
    { label: 'Save link as temporary file', click: () => wc.downloadURL(link) }, { type: 'separator' });
  if (p.mediaType === 'image' && /^https?:/.test(p.srcURL)) items.push(
    { label: 'Save image as temporary file', click: () => wc.downloadURL(p.srcURL) }, { type: 'separator' });
  if (p.isEditable) items.push({ role: 'undo' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
  else if (p.selectionText) items.push({ role: 'copy' },
    { label: 'Search for selection', click: () => createTab(SEARCH[settings().search] + encodeURIComponent(p.selectionText.slice(0, 500))) });
  if (!items.length) items.push(
    { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
    { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
    { label: 'Reload', click: () => wc.reload() });
  Menu.buildFromTemplate(items).popup({ window: win });
}

function shortcuts(e, i) {
  if (i.type !== 'keyDown') return;
  const t = active();
  const wc = t.view.webContents;
  const k = i.key.toLowerCase();
  const c = i.control && !i.alt;
  const zoom = (d) => wc.setZoomLevel(d ? Math.max(-4, Math.min(6, wc.getZoomLevel() + d)) : 0);
  const cycle = (d) => { const n = tabs.findIndex((x) => x.id === activeId); activeId = tabs[(n + d + tabs.length) % tabs.length].id; layout(); push(); };
  const focusUi = (name) => { win.webContents.focus(); signal(name); };
  const run =
    c && i.shift && k === 'delete' ? () => erase().then((m) => signal('message', m)) :
    c && k === 'tab' ? () => cycle(i.shift ? -1 : 1) :
    c && k === 't' ? () => { createTab(''); focusUi('focus-address'); } :
    c && k === 'w' ? () => closeTab(activeId) :
    c && k === 'l' ? () => focusUi('focus-address') :
    c && k === 'f' && t.url ? () => focusUi('find') :
    c && k === 'd' && t.url ? () => bookmark(t) :
    (c && k === 'r') || k === 'f5' ? () => t.url && reload(t) :
    c && (k === '=' || k === '+') ? () => zoom(0.5) :
    c && k === '-' ? () => zoom(-0.5) :
    c && k === '0' ? () => zoom(0) :
    i.alt && k === 'arrowleft' ? () => wc.navigationHistory.canGoBack() && wc.navigationHistory.goBack() :
    i.alt && k === 'arrowright' ? () => wc.navigationHistory.canGoForward() && wc.navigationHistory.goForward() : null;
  if (run) { e.preventDefault(); run(); }
}

function reload(t) { if (t.error) go(t, t.url); else t.view.webContents.reload(); }

function bookmark(t) {
  const b = vault.data.bookmarks;
  const i = b.findIndex((x) => x.url === t.url);
  if (i >= 0) b.splice(i, 1); else b.push({ url: t.url, title: t.title || t.url });
  if (!vault.save()) signal('message', 'Windows encryption is unavailable, so this bookmark lasts only until you close.');
  push();
}

// ---- Commands from the window ----------------------------------------------
const commands = {
  ready: () => snapshot(),
  bounds: (b) => {
    const n = (v) => Math.max(0, Math.round(Number(v) || 0));
    bounds = { x: n(b.x), y: n(b.y), width: n(b.width), height: n(b.height) };
    layout();
  },
  newTab: () => { createTab(''); },
  selectTab: (id) => { if (tabs.some((t) => t.id === id)) { activeId = id; layout(); push(); } },
  closeTab: (id) => closeTab(id),
  go: (text) => go(active(), text),
  home: () => home(active()),
  back: () => active().view.webContents.navigationHistory.goBack(),
  forward: () => active().view.webContents.navigationHistory.goForward(),
  reload: () => reload(active()),
  stop: () => active().view.webContents.stop(),
  bookmark: () => { if (active().url) bookmark(active()); },
  removeBookmark: (url) => { vault.data.bookmarks = vault.data.bookmarks.filter((b) => b.url !== url); vault.save(); push(); },
  useHttp: () => {
    const t = active();
    if (!t.error?.canUseHttp) return;
    insecure.add(t.error.host);
    go(t, t.url.replace(/^https:/, 'http:'));
  },
  setting: ({ name, value }) => {
    const s = settings();
    if (!(name in s) || typeof value !== typeof s[name]) return;
    if (name === 'search' && !(value in SEARCH)) return;
    s[name] = value;
    vault.save();
    if (name === 'suggest') asking?.abort();
    if (name === 'updates') restartUpdate();
    if (name === 'encryptedDns') applyDns();
    if (name === 'reduceFingerprint') applyFingerprint();
    if (name === 'blockScreenshots') win.setContentProtection(value);
    push();
  },
  find: ({ text, next }) => {
    const wc = active().view.webContents;
    if (text) wc.findInPage(text, { findNext: !next }); else wc.stopFindInPage('clearSelection');
  },
  openFile: async (id) => {
    const f = files.list.find((x) => x.id === id && x.state === 'encrypted');
    if (!f || RISKY.test(f.name)) return 'For safety, programs can only be kept, not opened from here.';
    const err = await shell.openPath(await files.openCopy(f));
    return err || 'Opened a decrypted copy. Close the other app before you erase or close Veil, so the copy can be deleted.';
  },
  keepFile: async (id) => {
    const f = files.list.find((x) => x.id === id && x.state === 'encrypted');
    if (!f) return '';
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), f.name) });
    if (canceled) return '';
    await files.decryptTo(f, filePath);
    files.remove(f); push();
    return `${path.basename(filePath)} saved. Veil no longer encrypts or erases it.`;
  },
  removeFile: (id) => {
    const f = files.list.find((x) => x.id === id);
    if (f) { f.item?.cancel(); files.remove(f); push(); }
  },
  suggest: (text) => suggest(text),
  openUpdate: () => { createTab(UPDATE.page); },
  erase: () => erase(),
  switchEngine: () => { if (process.env.VEIL_STARTER) { switching = true; setImmediate(() => win.close()); } },
};

ipcMain.handle('veil', (e, cmd, arg) => {
  const trusted = win && e.sender === win.webContents && e.senderFrame?.url.startsWith('veil://ui/');
  if (!trusted || !Object.hasOwn(commands, cmd)) throw new Error('Refused');
  return commands[cmd](arg);
});

// ---- Start and stop --------------------------------------------------------
const UI = { '/': ['index.html', 'text/html'], '/ui.css': ['ui.css', 'text/css'], '/ui.js': ['ui.js', 'text/javascript'] };

async function start() {
  Menu.setApplicationMenu(null);
  vault = new Vault(path.join(DATA, 'vault.bin'));
  vault.load();
  files = new TempFiles(path.join(DATA, 'temp'));
  applyDns();
  protect.loadEngine();

  const own = session.defaultSession;
  own.setSpellCheckerEnabled(false);
  own.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  own.setPermissionCheckHandler(() => false);
  own.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(veil|data|blob):/.test(d.url) }));
  own.protocol.handle('veil', (r) => {
    const u = new URL(r.url);
    const f = u.host === 'ui' && UI[u.pathname];
    if (!f) return new Response('', { status: 404 });
    return new Response(fs.readFileSync(path.join(__dirname, 'ui', f[0])), {
      headers: {
        'content-type': `${f[1]}; charset=utf-8`,
        'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      },
    });
  });

  newSession();
  const bar = () => ({ color: nativeTheme.shouldUseDarkColors ? '#1d2321' : '#e6ece9', symbolColor: nativeTheme.shouldUseDarkColors ? '#e8eeeb' : '#17211d', height: 40 });
  win = new BrowserWindow({
    width: 1200, height: 800, minWidth: 640, minHeight: 480, title: 'Veil', show: false,
    icon: path.join(__dirname, 'ui', 'veil.ico'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141917' : '#f6f9f7',
    titleBarStyle: 'hidden', titleBarOverlay: bar(),
    webPreferences: { preload: path.join(__dirname, 'ui-preload.js'), sandbox: true, contextIsolation: true, devTools: false, spellcheck: false, navigateOnDragDrop: false },
  });
  nativeTheme.on('updated', () => { if (!win.isDestroyed()) win.setTitleBarOverlay(bar()); });
  win.setContentProtection(settings().blockScreenshots);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('before-input-event', shortcuts);
  win.on('resize', layout);
  createTab('');
  await win.loadURL('veil://ui/');
  win.show();
  planUpdate(UPDATE.first);
  if (files.leftovers) setTimeout(() => signal('message', `${STILL_OPEN} Close it, then erase again.`), 500);
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  if (files && !files.wipe()) dialog.showMessageBoxSync({ type: 'warning', title: 'Veil', message: STILL_OPEN, detail: 'Close that app, then start Veil again to delete the copy.' });
  if (switching) app.exit(SWITCH);
});
const started = app.whenReady().then(start);
started.catch((e) => { dialog.showErrorBox('Veil could not start', String(e?.message || e)); app.exit(1); });

// Used only by test/; the packaged app has no way to reach this.
module.exports = {
  started, commands, erase, createTab, go, toUrl, hasProxy, maySuggest, SUGGEST, UPDATE, VERSION, latestIn, newer,
  get win() { return win; }, get tabs() { return tabs; }, get ses() { return ses; }, get files() { return files; },
  get vault() { return vault; }, active, snapshot,
};

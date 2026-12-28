'use strict';
// Usage: node test/run.js <tracking|network|storage|window|suggest|update|restart|idle>
// Set VEIL_MAIN to app/resources/app.asar/src/main.js to test the packaged code.
// Run suggest alone: its list closes, as it should, when another window takes the focus.
// Each group runs the real browser with its own throwaway data folder.
const path = require('path');
const fs = require('fs');
const os = require('os');

if (!process.versions.electron) {
  const { spawn } = require('child_process');
  const group = process.argv[2];
  const data = fs.mkdtempSync(path.join(process.env.VEIL_TMP || os.tmpdir(), `veil-${group}-`));
  const env = { ...process.env, VEIL_DATA: data };
  delete env.ELECTRON_RUN_AS_NODE;
  if (group === 'restart') return restart(data, env, spawn);
  const child = spawn(require('electron'), [__filename, group], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  const timer = setTimeout(() => { console.log(`FAIL  ${group}: timed out`); child.kill(); }, 75000);
  child.on('exit', (code) => {
    clearTimeout(timer);
    let bad = code !== 0;
    if (group === 'storage') {
      // The browser has closed: nothing it visited may be readable on disk.
      const hits = [];
      const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
        const p = path.join(d, e.name);
        if (e.isDirectory()) return walk(p);
        const b = fs.readFileSync(p);
        for (const m of ['ZEBRAMARK', 'zebra-page']) if (b.includes(m) || b.includes(Buffer.from(m, 'utf16le'))) hits.push(path.relative(data, p));
      });
      walk(data);
      const temp = fs.existsSync(path.join(data, 'temp')) ? fs.readdirSync(path.join(data, 'temp'), { recursive: true }).filter((f) => f) : [];
      console.log(`${hits.length ? 'FAIL' : 'ok  '}  no visited data left on disk after closing ${hits.join(', ')}`);
      console.log(`${temp.length ? 'FAIL' : 'ok  '}  no temporary downloads left after closing ${temp.join(', ')}`);
      bad ||= hits.length > 0 || temp.length > 0;
    }
    if (group === 'idle' && !bad) bad = !quiet(path.join(data, 'net.json'), Number(fs.readFileSync(path.join(data, 'opened'), 'utf8')));
    try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp folder */ }
    process.exit(bad ? 1 : 0);
  });
  return;
}

// Judged from the engine's own complete network log, not by watching from outside.
function quiet(file, opened) {
  const { events, contacts, requests } = require('../rust/test/netlog.js')(file);
  let good = true;
  const check = (name, ok, extra) => { good &&= ok; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}  ${[...new Set(extra)].join(', ')}`); };
  const quad9 = /^https:\/\/(9\.9\.9\.9|149\.112\.112\.112)(\/dns-query|$)/;
  const github = 'https://api.github.com/repos/xmosamyx/veil/releases/latest';
  const names = events.filter((e) => /^HOST_RESOLVER_MANAGER_(JOB|REQUEST)$/.test(e.type) && e.params.host).map((e) => ({ at: e.at, name: e.params.host }));
  const early = (l) => l.filter((x) => x.at < opened);
  check('while idle, only Quad9 and GitHub are looked for', early(names).every((x) => quad9.test(x.name) || x.name === 'https://api.github.com'), early(names).map((x) => x.name));
  check('while idle, only they are asked for anything', early(requests).some((r) => r.url === github) && early(requests).every((r) => quad9.test(r.url) || r.url === github), early(requests).map((r) => r.url.replace(/\?dns=.*/, '')));
  check('no unencrypted name lookups at any time', !contacts.some((c) => /:53$/.test(c.to)), contacts.map((c) => c.to));
  const search = events.filter((e) => /^(PAC_FILE|WPAD|PROXY_SCRIPT)/.test(e.type)).map((e) => e.type);
  check('the network is never asked for a proxy', !search.length, search);
  check('the log does see real visits', requests.some((r) => r.at >= opened && r.url === 'https://example.com/'), []);
  return good;
}

// Two launches sharing one data folder, with a leftover download held open by another program.
async function restart(data, env, spawn) {
  const run = (phase) => new Promise((r) => {
    const c = spawn(require('electron'), [__filename, 'restart'], { env: { ...env, PHASE: phase }, stdio: ['ignore', 'inherit', 'inherit'] });
    const timer = setTimeout(() => { console.log(`FAIL  restart ${phase}: timed out`); c.kill(); }, 25000);
    c.on('exit', (code) => { clearTimeout(timer); r(code); });
  });
  let bad = await run('save');
  const dir = path.join(data, 'temp', 'old', 'open');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'held.txt'), 'x'); fs.writeFileSync(path.join(dir, 'free.txt'), 'x');
  const holder = spawn('powershell', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${path.join(dir, 'held.txt')}','Open','Read','None');'held';[Console]::In.ReadLine()`], { stdio: ['pipe', 'pipe', 'inherit'] });
  await new Promise((r) => holder.stdout.once('data', r));
  bad = (await run('held')) || bad;
  holder.stdin.end('\n'); await new Promise((r) => holder.on('exit', r));
  bad = (await run('freed')) || bad;
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(bad ? 1 : 0);
}

const http = require('http');
const { app, desktopCapturer, dialog } = require('electron');
const MAIN = process.env.VEIL_MAIN ? path.resolve(process.env.VEIL_MAIN) : path.join(__dirname, '../src/main.js');
app.commandLine.appendSwitch('use-fake-device-for-media-stream'); // no real camera in tests
const veil = require(MAIN);
const group = process.argv.find((a) => ['tracking', 'network', 'storage', 'window', 'suggest', 'update', 'restart', 'idle'].includes(a));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (group === 'idle') app.commandLine.appendSwitch('log-net-log', path.join(process.env.VEIL_DATA, 'net.json'));
else if (group !== 'update') veil.UPDATE.url = ''; // the other tests should not ask GitHub
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok && !extra ? '' : `  ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`}`); };
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(80); }
  return null;
}
const js = (t, code) => t.view.webContents.executeJavaScript(code, true);
async function open(url, t = veil.active()) {
  veil.go(t, url);
  await sleep(100);
  await until(() => !t.loading, 25000);
  await sleep(150);
  return t;
}
function serve(handler) {
  return new Promise((r) => { const s = http.createServer(handler).listen(0, '127.0.0.1', () => r(s.address().port)); });
}
const page = (res, body, headers = {}) => { res.writeHead(200, { 'content-type': 'text/html', ...headers }); res.end(`<!doctype html><title>zebra-page</title>${body}`); };

const groups = {
  async tracking() {
    const seen = [];
    const other = await serve((q, s) => {
      seen.push({ url: q.url, cookie: q.headers.cookie, gpc: q.headers['sec-gpc'] });
      if (q.url === '/frame') return page(s, '<script>document.cookie="jsthird=1"</script>frame', { 'set-cookie': 'third=1' });
      s.writeHead(200, { 'content-type': 'image/png', 'set-cookie': 'third=1' }); s.end();
    });
    const firstSeen = [];
    const top = await serve((q, s) => {
      firstSeen.push({ url: q.url, cookie: q.headers.cookie, ua: q.headers['user-agent'], ch: q.headers['sec-ch-ua'], lang: q.headers['accept-language'] });
      page(s, `<img src="http://127.0.0.1:${other}/a.png"><iframe src="http://127.0.0.1:${other}/frame"></iframe><script src="https://www.google-analytics.com/analytics.js"></script><script src="https://connect.facebook.net/en_US/fbevents.js"></script>`, { 'set-cookie': 'first=1' });
    });
    // localhost and 127.0.0.1 count as two different sites.
    const t = await open(`http://localhost:${top}/?utm_source=x&fbclid=y&keep=1`);
    await open(`http://localhost:${top}/again`);
    check('first-party cookies still work', firstSeen.some((r) => r.url === '/again' && /first=1/.test(r.cookie || '')));
    check('third-party cookies never sent', seen.length >= 4 && seen.every((r) => !r.cookie), seen.length >= 4 && seen.every((r) => !r.cookie) ? '' : seen);
    const cookies = await veil.ses.cookies.get({});
    check('third-party cookies from servers never stored', !cookies.some((c) => c.name === 'third'), cookies.map((c) => `${c.domain}:${c.name}`).join(' '));
    // The same embedded page under two different sites, trying every way to keep an ID.
    const embed = await serve((q, s) => page(s, q.url === '/f'
      ? `<body><script>(async()=>{const had=document.cookie;document.cookie='id=1; SameSite=None; Secure';let store='';try{await cookieStore.set({name:'cs',value:'1',sameSite:'none'});store=(await cookieStore.getAll()).length}catch{}const i=document.createElement('iframe');document.body.append(i);let inner='';try{i.contentDocument.cookie='inner=1; SameSite=None; Secure';inner=i.contentDocument.cookie}catch{}parent.postMessage(had+document.cookie+(store||'')+inner,'*')})()</script>`
      : `<body><script>onmessage=e=>window.got=e.data</script><iframe src="http://127.0.0.1:${embed}/f"></iframe>`));
    const kept = [];
    for (const h of ['localhost', 'b.localhost']) {
      await open(`http://${h}:${embed}/`);
      await until(() => js(t, `typeof got==='string'`));
      kept.push(await js(t, `window.got`));
    }
    check('embedded third parties cannot keep an ID with scripts', kept.every((k) => k === ''), kept.every((k) => k === '') ? '' : kept);
    await open(`http://localhost:${top}/again`);
    check('known trackers blocked and counted', t.blocked >= 2, `count ${t.blocked}`);
    check('tracking tags removed from links', firstSeen[0].url === '/?keep=1', firstSeen[0].url);
    check('"do not sell or share" signal sent', seen.every((r) => r.gpc === '1'));
    check('browser name is generic', !/electron|veil/i.test(firstSeen[0].ua + firstSeen[0].ch), `${firstSeen[0].ua} | ${firstSeen[0].ch} | ${firstSeen[0].lang}`);

    const fp = `(()=>{const c=document.createElement('canvas');c.width=300;c.height=80;const x=c.getContext('2d');const g=x.createLinearGradient(0,0,300,0);g.addColorStop(0,'#123456');g.addColorStop(1,'#fedcba');x.fillStyle=g;x.fillRect(0,0,300,80);x.fillText('Veil',9,30);const gl=document.createElement('canvas').getContext('webgl');return{canvas:c.toDataURL(),again:c.toDataURL(),cores:navigator.hardwareConcurrency,mem:navigator.deviceMemory,gpc:navigator.globalPrivacyControl,gpu:gl&&gl.getParameter(37446),node:typeof require+typeof process,wd:navigator.webdriver}})()`;
    const a = await js(t, fp);
    await open(`http://127.0.0.1:${top}/`);
    const b = await js(t, fp);
    check('canvas reading differs between sites', a.canvas !== b.canvas);
    check('canvas reading is steady within a site', a.canvas === a.again);
    check('hardware details are generic', a.cores === 4 && (a.mem === 8 || a.mem === undefined) && a.gpc === true && (!a.gpu || /UHD Graphics Direct3D11/.test(a.gpu)), { cores: a.cores, mem: a.mem, gpu: a.gpu });
    check('pages cannot reach the computer', a.node === 'undefinedundefined', a.node);
    check('camera and microphone refused', (await js(t, `navigator.mediaDevices.getUserMedia({audio:true,video:true}).then(()=>'given',e=>e.name)`)) !== 'given');
    check('location refused', (await js(t, `new Promise(r=>navigator.geolocation.getCurrentPosition(()=>r('given'),e=>r('no'+e.code)))`)) === 'no1');
    check('notifications refused', (await js(t, `Notification.requestPermission()`)) !== 'granted');
    let asked = 0; let answer = 0;
    dialog.showMessageBox = async () => { asked++; return { response: answer }; };
    veil.vault.data.settings.blockDevices = false;
    const cam = `navigator.mediaDevices.getUserMedia({video:true}).then(s=>{s.getTracks().forEach(x=>x.stop());return 'given'},e=>e.name)`;
    const no = await js(t, cam); answer = 1; const yes = await js(t, cam);
    check('camera asks first: Block refuses, Allow once works', asked === 2 && no !== 'given' && yes === 'given', { asked, no, yes });
    veil.vault.data.settings.blockDevices = true;
    const before = veil.tabs.length;
    await t.view.webContents.executeJavaScript(`window.open('http://localhost:${top}/pop')`, false);
    await sleep(500);
    check('pop-up without a click refused', veil.tabs.length === before);
  },

  async network() {
    const t = await open('http://example.com/');
    check('unencrypted address upgraded to HTTPS, using encrypted DNS', t.url === 'https://example.com/' && !t.error, { url: t.url, error: t.error });
    const ice = await js(t, `new Promise(async r=>{const p=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});const c=[];p.onicecandidate=e=>e.candidate&&c.push(e.candidate.candidate);p.createDataChannel('x');await p.setLocalDescription(await p.createOffer());setTimeout(()=>r(c),4000)})`);
    check('video-call feature does not leak IP addresses', !ice.some((c) => /\d+\.\d+\.\d+\.\d+/.test(c) && !/ 0\.0\.0\.0 /.test(c)), ice.length ? ice : '');
    // A certificate nobody vouches for, served locally so the check needs no outside site.
    const pem = (n) => require('fs').readFileSync(path.join(__dirname, `untrusted-${n}.pem`));
    const tls = require('https').createServer({ key: pem('key'), cert: pem('cert') }, (q, s) => s.end('x'));
    await new Promise((r) => tls.listen(0, '127.0.0.1', r));
    await open(`https://localhost:${tls.address().port}/`);
    check('bad certificate refused with no bypass', !!t.error && /CERT/.test(t.error.desc) && !t.error.canUseHttp, t.error || t.url);
    // Windows slows covered windows, and groups run side by side, so wait for the text.
    const title = await until(() => veil.win.webContents.executeJavaScript(`document.getElementById('error-title').textContent`), 10000);
    check('bad certificate explained on screen', title === 'This connection is not safe', title);
    await open('http://http.badssl.com/');
    check('HTTP-only site stopped, with a choice offered', !!t.error?.canUseHttp || t.url.startsWith('https:'), { error: t.error, url: t.url });
    if (t.error?.canUseHttp) {
      veil.commands.useHttp(); await sleep(200); await until(() => !t.loading);
      check('opens unencrypted only after that choice', t.url.startsWith('http://http.badssl.com') && !t.error, { url: t.url, error: t.error });
    }
    await open('privacy friendly search test');
    check('address bar search works', /^https:\/\/duckduckgo\.com\//.test(t.url) && !t.error, { url: t.url, error: t.error });
    await open('en.wikipedia.org');
    check('a normal website loads', /wikipedia/i.test(t.title) && !t.error, { title: t.title, error: t.error });
    const cases = { 'news.com': 'https://news.com/', 'what is 2.5': 'search', 'localhost:3000': 'http://localhost:3000', 'file:///C:/Windows/win.ini': 'search', 'javascript:alert(1)': 'search', '3.14': 'search', hello: 'search' };
    const wrong = Object.entries(cases).filter(([i, w]) => { const u = veil.toUrl(i); return w === 'search' ? !u.startsWith('https://duckduckgo.com/?q=') : u !== w; });
    check('address bar tells addresses from searches', !wrong.length, wrong.map(([i]) => `${i} -> ${veil.toUrl(i)}`).join(' '));
    const windows = (on, script = '') => `\r\nHKEY_CURRENT_USER\\Software\r\n    ProxyEnable    REG_DWORD    ${on}\r\n${script}    ProxyServer    REG_SZ    127.0.0.1:8080\r\n`;
    const auto = (address) => windows('0x0', `    AutoConfigURL    REG_SZ    ${address}\r\n`);
    check('a proxy counts only if it is set up in Windows', veil.hasProxy(windows('0x1')) && veil.hasProxy(auto('http://x/p.pac')) && ![windows('0x0'), auto(''), ''].some(veil.hasProxy));
  },

  async storage() {
    const fs = require('fs');
    const body = Buffer.from('ZEBRAMARK '.repeat(200000));
    const port = await serve((q, s) => {
      if (q.url === '/file') { s.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="zebra-page.txt"' }); return s.end(body); }
      page(s, '<h1>ZEBRAMARK</h1>', { 'set-cookie': 'secret=ZEBRAMARK; Max-Age=99999', 'cache-control': 'max-age=9999' });
    });
    const url = `http://localhost:${port}/zebra-page`;
    const t = await open(url);
    await js(t, `localStorage.setItem('k','ZEBRAMARK');new Promise(r=>{const o=indexedDB.open('ZEBRAMARK',1);o.onupgradeneeded=()=>o.result.createObjectStore('s');o.onsuccess=()=>{const x=o.result.transaction('s','readwrite');x.objectStore('s').put('ZEBRAMARK','a');x.oncomplete=()=>r(1)}})`);
    const get = async () => { veil.active().view.webContents.downloadURL(`http://localhost:${port}/file`); return until(() => veil.files.list.find((f) => f.state === 'encrypted' || f.state === 'failed')); };
    const f = await get();
    const stored = fs.readFileSync(require('path').join(veil.files.dir, `${f.id}.bin`));
    check('download is encrypted on disk', f.state === 'encrypted' && stored.length === body.length && !stored.includes('ZEBRAMARK'));
    check('unencrypted working copy removed', !fs.existsSync(veil.files.partPath(f.id)));
    const copy = await veil.files.openCopy(f);
    check('opening gives back the exact file', fs.readFileSync(copy).equals(body));
    check('opened copy carries the Windows internet mark', /ZoneId=3/.test(fs.readFileSync(`${copy}:Zone.Identifier`, 'utf8')));
    stored[50] ^= 1; fs.writeFileSync(require('path').join(veil.files.dir, `${f.id}.bin`), stored);
    check('a tampered file is refused', await veil.files.decryptTo(f, `${copy}.2`).then(() => false, () => !fs.existsSync(`${copy}.2`)));

    veil.vault.data.bookmarks.push({ url, title: 'ZEBRAMARK' });
    const saved = veil.vault.save();
    const { Vault } = require(path.join(path.dirname(MAIN), 'store.js'));
    const again = new Vault(veil.vault.file); again.load();
    check('bookmarks saved encrypted and readable by Veil', saved && !fs.readFileSync(veil.vault.file).includes('ZEBRAMARK') && again.data.bookmarks.length === 1);

    const old = veil.ses;
    await veil.erase();
    check('erase removes tabs, history and downloads', veil.tabs.length === 1 && !veil.tabs[0].url && !veil.snapshot().history.length && !veil.files.list.length && !fs.existsSync(copy));
    check('erase removes cookies from the old session', (await old.cookies.get({})).length === 0 && veil.ses !== old);
    const n = await open(url);
    check('site data does not come back after erasing', (await js(n, `localStorage.getItem('k')`)) === null);
    const g = await get(); // left in place on purpose: closing must remove it
    check('downloads work after erasing', g?.state === 'encrypted');
  },

  async window() {
    const fs = require('fs');
    const path = require('path');
    const out = path.join(process.env.VEIL_SHOTS || process.env.VEIL_DATA, 'shots');
    fs.mkdirSync(out, { recursive: true });
    const ui = (c) => veil.win.webContents.executeJavaScript(c, true);
    const errors = [];
    veil.win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') errors.push(e.message); });
    check('screenshot blocking on by default', veil.win.isContentProtected());
    veil.win.setAlwaysOnTop(true); // Windows pauses covered windows
    veil.win.setContentProtection(false); // only so this test can take pictures
    const shot = async (name) => {
      await sleep(700);
      const [w, h] = veil.win.getSize();
      const src = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: w, height: h } })).find((s) => s.id === veil.win.getMediaSourceId());
      if (src) fs.writeFileSync(path.join(out, `${name}.png`), src.thumbnail.toPNG());
      return !!src;
    };
    check('window opens on the start page', await ui(`!document.getElementById('start').hidden && document.querySelectorAll('.tab').length===1`));
    await shot('1-start');
    await ui(`document.getElementById('start-input').value='en.wikipedia.org/wiki/Otter';document.getElementById('start-form').requestSubmit()`);
    await sleep(300); await until(() => !veil.active().loading, 25000);
    const b = veil.active().view.getBounds();
    const c = await ui(`(()=>{const r=document.getElementById('content').getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(Math.round)})()`);
    check('page fills the space under the toolbar', b.y >= 80 && Math.abs(b.y - c[1]) < 2 && Math.abs(b.width - c[2]) < 2, { b, c });
    await ui(`document.getElementById('star').click()`); await sleep(200);
    check('star saves a bookmark', veil.vault.data.bookmarks.length === 1);
    await ui(`document.querySelector('[data-panel=protection]').click()`); await sleep(400);
    check('panel makes room beside the page', veil.active().view.getBounds().width < b.width - 250);
    await shot('2-page-and-protection');
    await ui(`document.getElementById('s-httpsOnly').click()`); await sleep(200);
    check('switches change the setting', veil.vault.data.settings.httpsOnly === false);
    await ui(`document.getElementById('s-httpsOnly').click()`);
    await ui(`document.getElementById('new-tab').click()`); await sleep(300);
    check('new tab button works', veil.tabs.length === 2 && !veil.active().url);
    const gone = require('http').createServer(); await new Promise((r) => gone.listen(0, '127.0.0.1', r));
    const dead = gone.address().port; await new Promise((r) => gone.close(r));
    await open(`https://127.0.0.1:${dead}/`); await sleep(200);
    check('error page shown', await until(() => ui(`!document.getElementById('error').hidden && /refused/.test(document.getElementById('error-title').textContent)`), 10000), { shown: await ui(`document.getElementById('error-title').textContent+'|'+document.getElementById('error').hidden`), tab: { url: veil.active().url, error: veil.active().error, loading: veil.active().loading } });
    await shot('3-error');
    const lp = await serve((q, s) => page(s, '<style>a{position:absolute;left:0;top:0;width:300px;height:200px;background:#cde}</style><a target="_blank" href="/next">link</a>'));
    const from = await open(`http://localhost:${lp}/`);
    for (const [name, button, modifiers] of [['a link that opens a new tab', 'left', []], ['Ctrl+click', 'left', ['control']], ['middle-click', 'middle', []]]) {
      const was = veil.tabs.length; veil.commands.selectTab(from.id); await sleep(200);
      for (const type of ['mouseDown', 'mouseUp']) from.view.webContents.sendInputEvent({ type, x: 50, y: 50, button, clickCount: 1, modifiers });
      await until(() => veil.tabs.length > was, 3000);
      check(`${name} opens one tab`, veil.tabs.length === was + 1 && veil.tabs.at(-1).url.includes('/next'), `${veil.tabs.length - was}`);
    }
    const refused = await ui(`veil.send('constructor').then(()=>false,()=>true)`);
    check('unknown commands refused', refused);
    await ui(`document.getElementById('erase').click()`); await until(() => veil.tabs.length === 1 && !veil.active().url); await sleep(300);
    check('erase button clears everything', veil.tabs.length === 1 && await ui(`!document.getElementById('message').hidden`));
    await shot('4-after-erase');
    check('no errors in the window', !errors.length, errors.join(' | '));
  },

  async suggest() {
    const ui = (c) => veil.win.webContents.executeJavaScript(c, true);
    const url = () => veil.active().url; const ready = () => !veil.active().loading; const pageTop = () => veil.active().view.getBounds().y;
    const asks = [];
    const engine = await serve((q, s) => {
      const u = new URL(q.url, 'http://x'); const t = u.searchParams.get('q'); asks.push({ t, cookie: q.headers.cookie, referer: q.headers.referer, ua: q.headers['user-agent'] });
      const answer = () => { s.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'me=1' }); s.end(JSON.stringify([t, [`${t} facts`, `${t} den`, '<img src=x onerror=alert(1)>', 5]])); };
      if (t.includes('dropped') && asks.filter((x) => x.t === t).length === 1) return q.socket.destroy();
      if (t.includes('slow')) setTimeout(answer, 3000); else answer();
    });
    const real = { ...veil.SUGGEST }; for (const k of Object.keys(real)) veil.SUGGEST[k] = `http://localhost:${engine}/?q=`;
    await until(() => ui(`document.querySelectorAll('.tab').length`));
    const type = async (id, text, how = 'insertText', data = text) => { await ui(`(()=>{const f=document.getElementById('${id}');f.focus();f.value=${JSON.stringify(text)};f.dispatchEvent(new InputEvent('input',{inputType:'${how}',data:${JSON.stringify(data)},bubbles:true}))})()`); await sleep(700); };
    const key = (id, k) => ui(`document.getElementById('${id}').dispatchEvent(new KeyboardEvent('keydown',{key:'${k}',bubbles:true,cancelable:true}))`);
    const shown = () => ui(`document.getElementById('suggest').hidden?[]:[...document.querySelectorAll('#suggest div')].map(x=>x.textContent)`);
    const value = (id) => ui(`document.getElementById('${id}').value`);
    await type('start-input', 'otter');
    check('off at first: nothing is sent or shown', !asks.length && !(await shown()).length, asks);
    check('and Veil refuses to ask even if told to directly', (await ui(`veil.send('suggest','otter')`)).length === 0 && !asks.length);
    await ui(`document.querySelector('[data-panel=protection]').click()`); await sleep(300);
    check('the switch says where typing goes', /as you type it/.test(await ui(`document.querySelector('label[for=s-suggest]').textContent`)) && /DuckDuckGo/.test(await ui(`document.querySelector('label[for=s-suggest]').textContent`)));
    await ui(`document.getElementById('s-suggest').click()`); await sleep(1200);
    await type('start-input', 'otter'); let list = await shown();
    check('once on, suggestions appear', asks.length === 1 && asks[0].t === 'otter' && list[0] === 'otter facts' && list.length === 3, { asks, list });
    check('answers are shown as plain text', await ui(`!document.querySelector('#suggest img')`));
    await key('start-input', 'ArrowDown'); await key('start-input', 'ArrowDown');
    check('arrow keys pick one', (await value('start-input')) === 'otter den' && await ui(`document.getElementById('start-input').getAttribute('aria-activedescendant')==='pick-1'`));
    await key('start-input', 'Escape');
    check('Escape brings back what was typed', (await value('start-input')) === 'otter' && !(await shown()).length);
    await type('start-input', 'otter s');
    check('sent without cookies, page address or Veil\'s name', asks.length === 2 && asks.every((a) => !a.cookie && !a.referer && !/veil|electron/i.test(a.ua)), asks);
    const n = asks.length;
    for (const t of ['news.com', 'https://bank.example/x y', 'me@news.com', 'localhost:8080', 'Zk3vP0q8Lm2Xw7Rt5Yb9Nc4Hd6Jf1Gs', 'a']) await type('start-input', t);
    check('addresses, e-mail addresses and long codes are never sent', asks.length === n, asks.slice(n));
    const secret = 'my secret phrase'; const more = [`${secret}!`, 'insertText', '!']; const none = ['', 'deleteContentBackward', null];
    const edit = async (...steps) => { for (const s of steps) await type('start-input', ...s); return asks.length === n; };
    check('pasted text is never sent', await edit([secret, 'insertFromPaste']), asks.slice(n));
    check('not even after typing more, or deleting some', await edit(more, ['my secret', 'deleteWordBackward', null]), asks.slice(n));
    check('nor when undo brings it back', await edit(none, [secret, 'historyUndo', null], more), asks.slice(n));
    check('nor when it was dropped in', await edit(none, [secret, 'insertFromDrop', null], more), asks.slice(n));
    const flip = async () => { await ui(`document.getElementById('s-suggest').click()`); await sleep(500); };
    await edit(none); await flip(); await edit([secret, 'insertFromPaste']); await flip();
    check('nor when it was pasted while suggestions were off', await edit(more), asks.slice(n));
    // The engine's own typing, so that the events people really cause are covered too.
    const keys = async (text) => { veil.win.webContents.insertText(text); await sleep(700); }; veil.win.focus(); veil.win.webContents.focus(); await sleep(300);
    await edit([secret, 'insertFromPaste']); await keys('!');
    check('the same with real typing', asks.length === n && (await value('start-input')) === `${secret}!`, { value: await value('start-input'), asks: asks.slice(n) });
    await ui(`document.getElementById('start-input').select()`); await keys('otter r');
    check('typing something new suggests again', asks.length === n + 1 && asks.at(-1).t === 'otter r', asks.slice(n));
    await type('start-input', 'otter'); await ui(`document.querySelector('#suggest div').click()`); await sleep(600);
    check('clicking one searches for it', /duckduckgo\.com\/\?q=otter%20facts|duckduckgo\.com\/\?.*q=otter/.test((await url())), await url());
    await until(ready, 20000); await sleep(300);
    veil.win.focus(); veil.win.webContents.focus(); await sleep(300); const leave = async () => veil.active().view.webContents.focus(); // a click on the page
    check('the window has the focus', await ui('document.hasFocus()'));
    const before = await pageTop(); await type('address', 'otter f'); await sleep(300); const during = await pageTop();
    check('over a page, the list makes room instead of hiding', (await shown()).length === 3 && during > before + 60, { before, during, list: await shown() });
    await leave(); await sleep(500);
    check('and the page goes back up when the user leaves the address bar', Math.abs((await pageTop()) - before) < 2 && !(await shown()).length, { focus: await ui('document.hasFocus()'), before, now: await pageTop() });
    await type('address', 'slow otter'); await type('address', 'quick otter'); await sleep(3200); 
    const late = (await shown())[0]; await type('address', 'dropped otter'); await sleep(600);
    check('a dropped connection is tried again', (await shown())[0] === 'dropped otter facts', asks.slice(-3));
    check('a late answer never replaces a newer one', late === 'quick otter facts', late);
    await ui(`document.getElementById('s-suggest').click()`); await sleep(500); const m = asks.length; await type('address', 'otters');
    check('switched off again: nothing is sent', asks.length === m, asks.slice(m));
    Object.assign(veil.SUGGEST, real); veil.commands.setting({ name: 'suggest', value: true });
    for (const search of Object.keys(real)) { veil.commands.setting({ name: 'search', value: search }); let got = []; for (let i = 0; i < 3 && !got.length; i++) got = await veil.commands.suggest('otter fa'); check(`${search} really answers`, got.length > 0 && got.length <= 6, got); }
    for (const k of Object.keys(real)) veil.SUGGEST[k] = `http://localhost:${engine}/?q=`;
    veil.commands.suggest('slow close'); await sleep(200); // Veil closes while this is still waiting
  },

  async update() {
    const ui = (c) => veil.win.webContents.executeJavaScript(c, true);
    const url = () => veil.active().url; const pageTop = () => veil.active().view.getBounds().y;
    let tag = 'v9.0.0'; let raw = ''; let more = {}; const asks = [];
    const github = await serve((q, s) => { asks.push(q.headers); s.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'me=1' }); s.end(raw || JSON.stringify({ tag_name: tag, draft: false, prerelease: false, html_url: 'https://evil.example/', ...more })); });
    veil.UPDATE.url = `http://localhost:${github}/`;
    await until(() => ui(`document.querySelectorAll('.tab').length`));
    const bar = () => ui(`document.getElementById('update').hidden ? '' : document.getElementById('update-text').textContent`);
    const hint = () => ui(`document.querySelector('label[for=s-updates]').textContent`);
    const press = (id) => ui(`document.getElementById('${id}').click()`);
    const mine = require('../package.json').version;
    await until(bar, 20000);
    check('a newer version is announced by itself after starting', (await bar()) === `Veil 9.0.0 is available. You have ${mine}.`, await bar());
    check('asked once, without cookies or the name Veil', asks.length === 1 && !asks[0].cookie && !asks[0].referer && !/veil|electron/i.test(asks[0]['user-agent']), asks);
    await press('update-open'); await sleep(800);
    check('the button opens Veil\'s own release page, whatever the answer says', (await url()).startsWith('https://github.com/xmosamyx/veil/releases'), await url());
    check('and the notice goes away', (await bar()) === '');
    await ui(`document.querySelector('[data-panel=protection]').click()`); await sleep(300);
    check('Protection still mentions it', (await hint()).includes('9.0.0 is available'), await hint());
    const again = async () => { await press('s-updates'); await sleep(500); const n = asks.length; await press('s-updates'); await until(async () => asks.length > n, 8000).catch(() => {}); await sleep(900); return hint(); };
    await press('s-updates'); await sleep(2500);
    check('switched off: no more questions and no notice', asks.length === 1 && !(await hint()).includes('9.0.0') && (await bar()) === '', { asks: asks.length, hint: await hint() });
    await press('s-updates'); await sleep(2500);
    check('switched on again: asks right away', asks.length === 2 && asks.every((a) => !a.cookie), asks.length);
    tag = 'v10.0.1'; await again(); const before = await pageTop();
    check('a still newer version is announced again, above the page', (await bar()).includes('10.0.1') && before > 120, { bar: await bar(), before });
    await press('update-later'); await sleep(400);
    check('"Later" hides it and the page moves back up', (await bar()) === '' && (await pageTop()) < before - 30, { before, now: await pageTop() });
    tag = `v${mine}`; check('same version: says it is the newest', (await again()).includes('the newest version') && (await bar()) === '', await hint());
    tag = 'v0.9.0'; check('an older version is not announced', (await again()).includes('the newest version') && (await bar()) === '');
    tag = 'v9.0.0'; more = { prerelease: true }; check('a test release is not announced', (await again()).includes('did not work') && (await bar()) === '', await hint());
    more = {}; tag = '<img src=x onerror=alert(1)>9.0.0'; check('a strange version name is never shown', (await again()).includes('did not work') && (await bar()) === '');
    raw = '<html>busy</html>'; check('a broken answer says the check did not work', (await again()).includes('did not work'));
    raw = 'x'.repeat(400000); check('a huge answer is refused', (await again()).includes('did not work'));
  },

  async idle() {
    veil.win.minimize();
    await sleep(45000);
    if (veil.snapshot().history.length) throw new Error('someone used the test window, so this run says nothing: run it again');
    fs.writeFileSync(path.join(process.env.VEIL_DATA, 'opened'), String(Date.now()));
    await open('https://example.com/');
  },

  async restart() {
    const fs = require('fs');
    const base = path.join(process.env.VEIL_DATA, 'temp', 'old');
    if (process.env.PHASE === 'save') {
      veil.vault.data.bookmarks.push({ url: 'https://example.com/', title: 'Example' });
      veil.commands.setting({ name: 'search', value: 'brave' });
      await sleep(800);
      return;
    }
    const v = veil.vault.data;
    check('bookmarks and settings survive a restart', v.bookmarks[0]?.title === 'Example' && v.settings.search === 'brave' && !fs.readdirSync(process.env.VEIL_DATA).some((f) => f.includes('unreadable')), process.env.PHASE);
    if (process.env.PHASE === 'held') {
      check('starts even if another app holds an old download', !!veil.win && veil.files.leftovers);
      check('other leftovers are deleted anyway', !fs.existsSync(path.join(base, 'open', 'free.txt')));
      let warned = 0; dialog.showMessageBoxSync = () => { warned++; };
      app.prependListener('quit', () => check('closing warns about the file still open', warned === 1));
    } else check('old download deleted once it is free', !fs.existsSync(base));
  },
};

// Windows does not draw a covered window: clicks on it are ignored and its timers slow down. So keep these in front.
const inFront = ['window', 'suggest', 'update'].includes(group);
veil.started.then(() => { if (inFront) veil.win.setAlwaysOnTop(true); return groups[group](); }).catch((e) => { failed++; console.log(`FAIL  ${group}: ${e.stack}`); }).then(() => {
  process.exitCode = failed ? 1 : 0;
  app.once('quit', () => process.exit(failed ? 1 : 0));
  veil.win.close();
});

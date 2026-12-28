'use strict';
// Usage: node test/run.js <tracking|network|dns|storage|window|suggest|update|restart|idle>
// Drives a real Veil built with the "testing" feature, each time with its own throwaway data folder.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const group = process.argv[2];
const EXE = process.env.VEIL_EXE || path.join(__dirname, '..', 'test-app', 'Veil.exe');
const data = fs.mkdtempSync(path.join(process.env.VEIL_TMP || os.tmpdir(), `veil-${group}-`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok || extra === '' ? '' : `  ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`}`); };
const note = (t) => console.log(`      ${t}`);
async function until(fn, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(80); } return null; }
const powershell = (file, ...args) => new Promise((r) => execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, file), ...args.map(String)], (e, out, err) => r(out.trim() || err)));

class Veil {
  constructor(env = {}) {
    this.child = spawn(EXE, [], { env: { ...process.env, VEIL_DATA: data, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    this.waiting = new Map(); this.next = 1; this.console = []; this.alerts = []; this.mains = [];
    this.gone = new Promise((r) => this.child.on('exit', (c) => { this.code = c; for (const [, no] of this.waiting.values()) no(new Error(`Veil closed, code 0x${(c >>> 0).toString(16)}`)); r(c); }));
    let rest = '';
    this.child.stdout.setEncoding('utf8').on('data', (d) => {
      rest += d; const lines = rest.split('\n'); rest = lines.pop();
      for (const l of lines) {
        let m; try { m = JSON.parse(l); } catch { continue; }
        if (m.event === 'console') this.console.push(m.value);
        else if (m.event === 'alert') this.alerts.push(m.value);
        else if (m.event === 'crash') console.log(m.value);
        else if (m.event === 'stage') this.stage = m.value;
        else if (m.event === 'main') this.mains.push(m.value);
        else { const w = this.waiting.get(m.id); this.waiting.delete(m.id); if (w) (m.ok ? w[0](m.value) : w[1](new Error(JSON.stringify(m.value)))); }
      }
    });
    this.child.stdin.on('error', () => {});
  }
  call(op, arg = null, ms = 20000) {
    const id = this.next++;
    return new Promise((ok, no) => {
      const t = setTimeout(() => { this.waiting.delete(id); no(new Error(`${op} timed out: ${JSON.stringify(arg).slice(0, 160)}`)); }, ms);
      this.waiting.set(id, [(v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); no(e); }]);
      this.child.stdin.write(`${JSON.stringify({ id, op, arg })}\n`);
    });
  }
  state() { return this.call('state'); }
  async active() { const s = await this.state(); return s.tabs.find((t) => t.id === s.activeId); }
  command(name, arg = null) { return this.call('command', { name, arg }); }
  cdp(tab, method, params = {}) { return this.call('cdp', { tab, method, params }); }
  async js(code, tab = 0, gesture = true) {
    const r = await this.cdp(tab, 'Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: gesture });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  ui(code) { return this.js(code, 'ui'); }
  async started() { await until(() => this.ui(`document.querySelectorAll('.tab').length`).catch(() => 0), 20000); return this; }
  async open(url, tab) { await this.call('open', { url, tab }); await sleep(100); await until(async () => !(await this.active()).loading, 25000); await sleep(200); return this.active(); }
  async close() { this.command('close').catch(() => {}); const r = await Promise.race([this.gone, sleep(15000).then(() => 'still running')]); if (r === 'still running') this.child.kill(); return r; }
}
function serve(handler) { return new Promise((r) => { const s = http.createServer(handler).listen(0, '127.0.0.1', () => r(s.address().port)); }); }
const page = (res, body, headers = {}) => { res.writeHead(200, { 'content-type': 'text/html', ...headers }); res.end(`<!doctype html><title>zebra-page</title>${body}`); };
const files = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : []);
const marked = () => files(data).filter((p) => { let b; try { b = fs.readFileSync(p); } catch { return false; } return ['ZEBRAMARK', 'zebra-page'].some((m) => b.includes(m) || b.includes(Buffer.from(m, 'utf16le'))); }).map((p) => path.relative(data, p));
let v;

const groups = {
  async tracking() {
    v = await new Veil().started();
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
    await v.open(`http://localhost:${top}/?utm_source=x&fbclid=y&keep=1`);
    await v.open(`http://localhost:${top}/again`);
    check('first-party cookies still work', firstSeen.some((r) => r.url === '/again' && /first=1/.test(r.cookie || '')), firstSeen);
    check('third-party cookies never sent', seen.length >= 4 && seen.every((r) => !r.cookie), seen);
    const cookies = await v.call('cookies');
    check('third-party cookies from servers never stored', cookies.length > 0 && !cookies.some((c) => c.name === 'third'), cookies);
    const embed = await serve((q, s) => page(s, q.url === '/f'
      ? `<body><script>(async()=>{const had=document.cookie;document.cookie='id=1; SameSite=None; Secure';let store='';try{await cookieStore.set({name:'cs',value:'1',sameSite:'none'});store=(await cookieStore.getAll()).length}catch{}const i=document.createElement('iframe');document.body.append(i);let inner='';try{i.contentDocument.cookie='inner=1; SameSite=None; Secure';inner=i.contentDocument.cookie}catch{}parent.postMessage(had+document.cookie+(store||'')+inner,'*')})()</script>`
      : `<body><script>onmessage=e=>window.got=e.data</script><iframe src="http://127.0.0.1:${embed}/f"></iframe>`));
    const kept = [];
    for (const h of ['localhost', 'b.localhost']) { await v.open(`http://${h}:${embed}/`); await until(() => v.js(`typeof got==='string'`)); kept.push(await v.js(`window.got`)); }
    check('embedded third parties cannot keep an ID with scripts', kept.every((k) => k === ''), kept);
    let t = await v.open(`http://localhost:${top}/again`);
    check('known trackers blocked and counted', t.blocked >= 2, `count ${t.blocked}`);
    const was = t.blocked;
    const ws = await v.js(`new Promise(r=>{const w=new WebSocket('wss://www.google-analytics.com/x');w.onopen=()=>r('open');w.onerror=()=>r('error');setTimeout(()=>r('silent'),4000)})`);
    await sleep(100); t = await v.active();
    check('tracker sockets blocked too', ws === 'error' && t.blocked > was, { ws, was, now: t.blocked });
    const work = `new Promise(r=>{const w=new Worker(URL.createObjectURL(new Blob(["fetch('https://www.google-analytics.com/w.js',{mode:'no-cors'}).then(()=>postMessage('open'),()=>postMessage('refused'))"])));w.onmessage=e=>r(e.data)})`;
    const inWorker = await v.js(work), after = (await v.active()).blocked;
    check('trackers blocked inside background workers', inWorker === 'refused' && after > t.blocked, { inWorker, was: t.blocked, after });
    const ok = await v.js(`(()=>{const w=new WebSocket('ws://localhost:${top}/x');return w instanceof WebSocket&&w.url})()`);
    check('ordinary sockets still work', ok === `ws://localhost:${top}/x`, ok);
    check('tracking tags removed from links', firstSeen[0].url === '/?keep=1', firstSeen[0].url);
    check('"do not sell or share" signal sent', seen.every((r) => r.gpc === '1'), seen);
    check('browser name is generic', !/veil|cef|electron/i.test(firstSeen[0].ua + firstSeen[0].ch) && /Chrome\/\d+\.0\.0\.0 /.test(firstSeen[0].ua), firstSeen[0]);
    note(`${firstSeen[0].ua} | ${firstSeen[0].ch} | ${firstSeen[0].lang}`);
    const fp = `(()=>{const c=document.createElement('canvas');c.width=300;c.height=80;const x=c.getContext('2d');const g=x.createLinearGradient(0,0,300,0);g.addColorStop(0,'#123456');g.addColorStop(1,'#fedcba');x.fillStyle=g;x.fillRect(0,0,300,80);x.fillText('Veil',9,30);const gl=document.createElement('canvas').getContext('webgl');return{canvas:c.toDataURL(),again:c.toDataURL(),cores:navigator.hardwareConcurrency,mem:navigator.deviceMemory,gpc:navigator.globalPrivacyControl,gpu:gl&&gl.getParameter(37446),reach:typeof require+typeof process+typeof veil+typeof veilNative+typeof cefQuery,wd:navigator.webdriver}})()`;
    const a = await v.js(fp);
    await v.open(`http://127.0.0.1:${top}/`);
    const b = await v.js(fp);
    check('canvas reading differs between sites', a.canvas !== b.canvas);
    check('canvas reading is steady within a site', a.canvas === a.again);
    check('hardware details are generic', a.cores === 4 && (a.mem === 8 || a.mem === undefined) && a.gpc === true && (!a.gpu || /UHD Graphics Direct3D11/.test(a.gpu)), { cores: a.cores, mem: a.mem, gpu: a.gpu });
    check('pages cannot reach the computer or Veil itself', a.reach === 'undefined'.repeat(5) && !a.wd, a.reach);
    const ai = await v.js(`['LanguageModel','Summarizer','Writer','Rewriter','Proofreader'].filter(n=>n in window)`);
    check('no built-in AI offered to pages', !ai.length, ai);
    check('camera and microphone refused', (await v.js(`navigator.mediaDevices.getUserMedia({audio:true,video:true}).then(()=>'given',e=>e.name)`)) !== 'given');
    check('location refused', (await v.js(`new Promise(r=>navigator.geolocation.getCurrentPosition(()=>r('given'),e=>r('no'+e.code)))`)) === 'no1');
    check('notifications refused', (await v.js(`Notification.requestPermission()`)) !== 'granted');
    // Location stands in for the camera here: it uses the same question and needs no hardware.
    await v.command('setting', { name: 'blockDevices', value: false });
    await v.open(`http://127.0.0.1:${top}/`);
    const answerWith = async (yes) => {
      await v.js(`window.loc=undefined;navigator.geolocation.getCurrentPosition(()=>loc='allowed',e=>loc=e.code===1?'refused':'allowed',{timeout:3000});1`);
      const q = await until(async () => (await v.active()).ask, 5000);
      const shown = await until(() => v.ui(`!document.getElementById('ask').hidden&&document.getElementById('ask-text').textContent`), 5000);
      const before = await v.js(`window.loc`);
      await v.ui(`document.getElementById('${yes ? 'ask-allow' : 'ask-block'}').click()`);
      return { q, shown, before, after: await until(() => v.js(`window.loc`), 8000) };
    };
    const no = await answerWith(false);
    check('devices ask first, on screen, and Block refuses', /wants to see your location/.test(no.q) && no.shown === no.q && !no.before && no.after === 'refused', no);
    await v.open(`http://127.0.0.1:${top}/`);
    const yes = await answerWith(true);
    check('Allow once lets it through', yes.after === 'allowed', yes);
    const camera = v.js(`navigator.mediaDevices.getUserMedia({video:true}).then(s=>{s.getTracks().forEach(x=>x.stop());return 'given'},e=>e.name)`);
    const camAsk = await until(async () => (await v.active()).ask, 4000);
    if (camAsk) await v.command('answer', false);
    const cam = await camera;
    check('camera asks first, or there is no camera', cam !== 'given' && (/camera or microphone/.test(camAsk || '') || cam === 'NotFoundError'), { camAsk, cam });
    note(`camera: ${camAsk ? 'asked' : 'no question'}, ${cam}`);
    await v.command('setting', { name: 'blockDevices', value: true });
    await sleep(5500); // a real click counts for five seconds
    const n = (await v.state()).tabs.length;
    await v.js(`window.open('http://localhost:${top}/pop')`, 0, false); await sleep(500);
    check('pop-up without a click refused', (await v.state()).tabs.length === n);
    for (const u of ['veil://ui/', 'chrome://settings', 'file:///C:/Windows/win.ini']) await v.js(`location.href='${u}';1`).catch(() => {});
    await sleep(500);
    check('pages cannot open internal or local addresses', (await v.js('location.href')).startsWith('http://127.0.0.1'), await v.js('location.href'));
    const s = await v.state();
    check('every engine setting was accepted', !s.test.refused.length, s.test.refused);
    const procs = await powershell('procs.ps1', 'Veil.exe', v.child.pid);
    const pages = procs.split(/\r?\n/).filter((l) => / renderer :/.test(l));
    check('web pages run in the sandbox', pages.length > 0 && pages.every((l) => /integrity 0x0 restricted/.test(l)) && !/NO-SANDBOX/.test(procs), procs);
  },

  async network() {
    v = await new Veil().started();
    let t = await v.open('http://example.com/');
    check('unencrypted address upgraded to HTTPS, using encrypted DNS', t.url === 'https://example.com/' && !t.error, t);
    const ice = await v.js(`new Promise(async r=>{const p=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});const c=[];p.onicecandidate=e=>e.candidate&&c.push(e.candidate.candidate);p.createDataChannel('x');await p.setLocalDescription(await p.createOffer());setTimeout(()=>r(c),4000)})`);
    check('video-call feature does not leak IP addresses', !ice.some((c) => /\d+\.\d+\.\d+\.\d+/.test(c) && !/ 0\.0\.0\.0 /.test(c)), ice);
    const pem = (n) => fs.readFileSync(path.join(__dirname, `untrusted-${n}.pem`));
    const tls = require('https').createServer({ key: pem('key'), cert: pem('cert') }, (q, s) => s.end('x'));
    await new Promise((r) => tls.listen(0, '127.0.0.1', r));
    t = await v.open(`https://localhost:${tls.address().port}/`);
    check('bad certificate refused with no bypass', !!t.error && /CERT/.test(t.error.desc) && !t.error.canUseHttp, t);
    const title = await until(() => v.ui(`document.getElementById('error-title').textContent`), 10000);
    check('bad certificate explained on screen', title === 'This connection is not safe', title);
    t = await v.open('http://http.badssl.com/');
    check('HTTP-only site stopped, with a choice offered', !!t.error?.canUseHttp || (t.url.startsWith('https:') && !t.error), t);
    if (t.error?.canUseHttp) {
      await v.command('useHttp'); await sleep(200); await until(async () => !(await v.active()).loading); t = await v.active();
      check('opens unencrypted only after that choice', t.url.startsWith('http://http.badssl.com') && !t.error, { t, mains: v.mains.slice(-6) });
    } else note(`not tested: choosing HTTP (site answered over HTTPS)`);
    t = await v.open('privacy friendly search test');
    check('address bar search works', /^https:\/\/duckduckgo\.com\//.test(t.url) && !t.error, t);
    t = await v.open('en.wikipedia.org');
    check('a normal website loads', /wikipedia/i.test(t.title) && !t.error, t);
    check('site icon shown', !!(await until(async () => (await v.active()).icon, 5000)));
    t = await v.open('https://www.youtube.com/');
    const yt = await v.js(`({title:document.title,vp9:MediaSource.isTypeSupported('video/webm; codecs="vp9"'),opus:MediaSource.isTypeSupported('audio/webm; codecs="opus"')})`);
    check('YouTube loads and its video formats are supported', /youtube/i.test(yt.title) && yt.vp9 && yt.opus && !t.error, { yt, error: t.error });
  },

  async dns() {
    // Point Veil at an encrypted DNS server that is not there. If it ever fell back to normal lookups, the site would open.
    v = await new Veil({ VEIL_TEST_DNS: 'https://127.0.0.1:9/dns-query' }).started();
    let t = await v.open('https://example.com/');
    check('no fallback to unencrypted site lookups', !!t.error && /NAME|DNS/.test(t.error.desc), t);
    await v.command('setting', { name: 'encryptedDns', value: false });
    t = await v.open('https://www.iana.org/');
    check('turning encrypted DNS off uses normal lookups', !t.error, t);
  },

  async storage() {
    v = await new Veil().started();
    const body = Buffer.from('ZEBRAMARK '.repeat(200000));
    const port = await serve((q, s) => {
      if (q.url === '/slow') { s.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="slow.bin"', 'content-length': 9e6 }); s.write(body); return; }
      if (q.url.startsWith('/file')) { s.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${q.url === '/file' ? 'zebra-page.txt' : 'setup.exe'}"` }); return s.end(body); }
      page(s, '<h1>ZEBRAMARK</h1>', { 'set-cookie': 'secret=ZEBRAMARK; Max-Age=99999', 'cache-control': 'max-age=9999' });
    });
    const url = `http://localhost:${port}/zebra-page`;
    await v.open(url);
    await v.js(`localStorage.setItem('k','ZEBRAMARK');new Promise(r=>{const o=indexedDB.open('ZEBRAMARK',1);o.onupgradeneeded=()=>o.result.createObjectStore('s');o.onsuccess=()=>{const x=o.result.transaction('s','readwrite');x.objectStore('s').put('ZEBRAMARK','a');x.oncomplete=()=>r(1)}})`);
    const get = async (name) => { await v.call('download', `http://localhost:${port}/${name}`); return until(async () => { const d = (await v.state()).downloads[0]; return d && ['encrypted', 'failed'].includes(d.state) && d; }); };
    const f = await get('file');
    const part = (await v.state()).test.part;
    const bin = part.replace(/X\.part$/, `${f?.id}.bin`);
    const stored = fs.readFileSync(bin);
    check('download is encrypted on disk', f.state === 'encrypted' && f.name === 'zebra-page.txt' && stored.length > body.length && !stored.includes('ZEBRAMARK'), f);
    check('unencrypted working copy removed', !fs.existsSync(part.replace('X.part', `${f.id}.part`)));
    check('nothing readable on disk even while open', !marked().length, marked().join(', '));
    const copy = await v.call('copy', f.id);
    check('opening gives back the exact file', fs.readFileSync(copy).equals(body));
    check('opened copy carries the Windows internet mark', /ZoneId=3/.test(fs.readFileSync(`${copy}:Zone.Identifier`, 'utf8')));
    const kept = path.join(data, 'kept.txt');
    const k = await get('file');
    const said = await v.call('keepAs', { id: k.id, to: kept });
    check('Keep saves the exact file and leaves Veil', /saved/.test(said) && fs.readFileSync(kept).equals(body) && !(await v.state()).downloads.some((d) => d.id === k.id), said);
    fs.rmSync(kept);
    const bad = Buffer.from(stored); bad[50] ^= 1; fs.writeFileSync(bin, bad);
    check('a tampered file is refused', await v.call('copy', f.id).then(() => false, () => true));
    const exe = await get('file2');
    check('programs cannot be opened, only kept', exe.risky && /only be kept/.test(await v.command('openFile', exe.id)));
    await v.command('bookmark');
    const vault = path.join(data, 'vault.bin');
    check('bookmarks saved encrypted', fs.existsSync(vault) && !fs.readFileSync(vault).includes('zebra') && (await v.state()).bookmarks.length === 1);
    await v.command('bookmark');
    await v.call('download', `http://localhost:${port}/slow`); // still arriving when everything is erased
    await until(async () => (await v.state()).downloads[0]?.got > 0, 5000);
    const message = await v.command('erase');
    const s = await v.state();
    check('erase removes tabs, history and downloads', s.tabs.length === 1 && !s.tabs[0].url && !s.history.length && !s.downloads.length && !fs.existsSync(copy) && /^Tabs, cookies, history and downloads erased/.test(message), { message, tabs: s.tabs.length, h: s.history.length, d: s.downloads });
    check('erase deletes a download that was still arriving', !files(path.join(data, 'temp-rust')).length, files(path.join(data, 'temp-rust')));
    check('erase removes cookies from the old session', (await v.call('cookies', 'old')).length === 0 && s.test.epoch === 2);
    await v.open(url);
    check('site data does not come back after erasing', (await v.js(`localStorage.getItem('k')`)) === null);
    const g = await get('file'); // left in place on purpose: closing must remove it
    check('downloads work after erasing', g?.state === 'encrypted');
  },

  async window() {
    v = await new Veil().started();
    const out = process.env.VEIL_SHOTS || path.join(data, 'shots');
    fs.mkdirSync(out, { recursive: true });
    let s = await v.state();
    check('screenshot blocking on by default', s.test.affinity === 17, s.test.affinity);
    await v.call('onTop'); // Windows pauses covered windows
    await v.command('setting', { name: 'blockScreenshots', value: false });
    const shot = async (name) => { await sleep(700); await powershell('shot.ps1', v.child.pid, path.join(out, `${name}.png`)); };
    check('window opens on the start page', await v.ui(`!document.getElementById('start').hidden && document.querySelectorAll('.tab').length===1`));
    await shot('1-start');
    await v.ui(`document.getElementById('start-input').value='en.wikipedia.org/wiki/Otter';document.getElementById('start-form').requestSubmit()`);
    await sleep(300); await until(async () => !(await v.active()).loading, 25000); await sleep(300);
    s = await v.state();
    const b = s.test.rects[0];
    const c = await v.ui(`(()=>{const r=document.getElementById('content').getBoundingClientRect(),d=devicePixelRatio;return [r.x*d,r.y*d,r.width*d,r.height*d].map(Math.round)})()`);
    check('page fills the space under the toolbar', b && c[1] >= 80 && b.every((n, i) => Math.abs(n - c[i]) < 2), { b, c });
    await v.ui(`document.getElementById('star').click()`); await sleep(200);
    check('star saves a bookmark', (await v.state()).bookmarks.length === 1);
    await v.ui(`document.querySelector('[data-panel=protection]').click()`); await sleep(500);
    check('panel makes room beside the page', (await v.state()).test.rects[0][2] < b[2] - 250);
    await shot('2-page-and-protection');
    await v.ui(`document.getElementById('s-httpsOnly').click()`); await sleep(200);
    check('switches change the setting', (await v.state()).settings.httpsOnly === false);
    await v.ui(`document.getElementById('s-httpsOnly').click()`);
    await v.command('find', { text: 'otter' });
    check('find on page counts matches', !!(await until(() => v.ui(`/\\d+ of \\d+/.test(document.getElementById('find-count').textContent)`), 5000)));
    await v.command('find', { text: '' });
    await v.ui(`document.getElementById('new-tab').click()`); await sleep(300);
    s = await v.state();
    check('new tab button works', s.tabs.length === 2 && !s.tabs.find((t) => t.id === s.activeId).url);
    const gone = http.createServer(); await new Promise((r) => gone.listen(0, '127.0.0.1', r));
    const dead = gone.address().port; await new Promise((r) => gone.close(r));
    await v.open(`https://127.0.0.1:${dead}/`);
    check('error page shown', !!(await until(() => v.ui(`!document.getElementById('error').hidden && /refused/.test(document.getElementById('error-title').textContent)`), 10000)), (await v.active()));
    await shot('3-error');
    const lp = await serve((q, r) => page(r, `<style>a,b{position:absolute;left:0;top:0;width:300px;height:200px;background:#cde}b{top:300px}</style><a target="_blank" href="/next">link</a><b onclick="document.documentElement.requestFullscreen()">full</b>`));
    const from = await v.open(`http://localhost:${lp}/`);
    const click = async (x, y, button = 'left', modifiers = 0) => { for (const type of ['mousePressed', 'mouseReleased']) await v.cdp(from.id, 'Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1, modifiers }); };
    for (const [name, button, mods, background] of [['a link that opens a new tab', 'left', 0, false], ['Ctrl+click', 'left', 2, true], ['middle-click', 'middle', 0, true]]) {
      await v.command('selectTab', from.id); await sleep(200);
      const was = (await v.state()).tabs.length;
      await click(50, 50, button, mods);
      await until(async () => (await v.state()).tabs.length > was, 3000); await sleep(300);
      s = await v.state();
      check(`${name} opens one tab`, s.tabs.length === was + 1 && s.tabs.at(-1).url.includes('/next') && (s.activeId === from.id) === background, { was, now: s.tabs.length, active: s.activeId, from: from.id });
    }
    await v.command('selectTab', from.id); await sleep(200);
    const before = (await v.state()).test.rects[(await v.state()).tabs.findIndex((t) => t.id === from.id)];
    const rect = async () => { const x = await v.state(); return x.test.rects[x.tabs.findIndex((t) => t.id === from.id)]; };
    await click(50, 350);
    const full = await until(async () => { const r = await rect(); return r[1] === 0 && r[2] >= before[2] && r; }, 4000);
    await v.js('document.exitFullscreen()', from.id).catch(() => {}); await sleep(600);
    check('full screen covers the toolbar and comes back', !!full && (await rect()).every((n, i) => Math.abs(n - before[i]) < 3), { before, full, after: await rect() });
    const key = async (k, code, mods) => { for (const type of ['rawKeyDown', 'keyUp']) await v.cdp(from.id, 'Input.dispatchKeyEvent', { type, key: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers: mods }); await sleep(300); };
    const count = (await v.state()).tabs.length;
    await key('t', 84, 2);
    note(`Ctrl+T through the page: ${(await v.state()).tabs.length === count + 1 ? 'works' : 'not seen by this kind of test key'}`);
    await v.command('selectTab', from.id);
    await v.call('crash');
    check('a crashed page is explained', !!(await until(() => v.ui(`/stopped working/.test(document.getElementById('error-title').textContent)&&!document.getElementById('error').hidden`), 8000)), await v.active());
    await v.command('reload'); await sleep(300); await until(async () => !(await v.active()).loading);
    const back = await v.active();
    check('and opens again', !back.error && back.url.includes('localhost') && (await v.js('document.title')) === 'zebra-page', back);
    check('unknown commands refused', await v.ui(`veil.send('constructor').then(()=>false,()=>true)`));
    await v.ui(`document.getElementById('erase').click()`); await until(async () => { const x = await v.state(); return x.tabs.length === 1 && !x.tabs[0].url; });
    check('erase button clears everything', !!(await until(() => v.ui(`!document.getElementById('message').hidden && document.querySelectorAll('.tab').length===1`), 5000)));
    await shot('4-after-erase');
    await v.ui(`document.getElementById('win-max').click()`); await sleep(500);
    const size = await v.ui(`[innerWidth,innerHeight,screen.availWidth,screen.availHeight]`);
    check('maximise fills the screen', Math.abs(size[0] - size[2]) < 3 && Math.abs(size[1] - size[3]) < 3, size);
    await v.ui(`document.getElementById('win-max').click()`);
    check('no errors in the window', !v.console.length, v.console);
  },

  async suggest() {
    const ui = (c) => v.ui(c);
    const url = async () => (await v.active()).url; const ready = async () => !(await v.active()).loading; const pageTop = async () => { const s = await v.state(); return s.test.rects[s.tabs.findIndex((t) => t.id === s.activeId)][1]; };
    const asks = [];
    const engine = await serve((q, s) => {
      const u = new URL(q.url, 'http://x'); const t = u.searchParams.get('q'); asks.push({ t, cookie: q.headers.cookie, referer: q.headers.referer, ua: q.headers['user-agent'] });
      const answer = () => { s.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'me=1' }); s.end(JSON.stringify([t, [`${t} facts`, `${t} den`, '<img src=x onerror=alert(1)>', 5]])); };
      if (t.includes('dropped') && asks.filter((x) => x.t === t).length === 1) return q.socket.destroy();
      if (t.includes('slow')) setTimeout(answer, 3000); else answer();
    });
    v = await new Veil({ VEIL_TEST_SUGGEST: `http://localhost:${engine}/?q=` }).started();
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
    const keys = async (text) => { await v.cdp('ui', 'Input.insertText', { text }); await sleep(700); }; await v.cdp('ui', 'Emulation.setFocusEmulationEnabled', { enabled: true });
    await edit([secret, 'insertFromPaste']); await keys('!');
    check('the same with real typing', asks.length === n && (await value('start-input')) === `${secret}!`, { value: await value('start-input'), asks: asks.slice(n) });
    await ui(`document.getElementById('start-input').select()`); await keys('otter r');
    check('typing something new suggests again', asks.length === n + 1 && asks.at(-1).t === 'otter r', asks.slice(n));
    await type('start-input', 'otter'); await ui(`document.querySelector('#suggest div').click()`); await sleep(600);
    check('clicking one searches for it', /duckduckgo\.com\/\?q=otter%20facts|duckduckgo\.com\/\?.*q=otter/.test((await url())), await url());
    await until(ready, 20000); await sleep(300);
    await v.cdp('ui', 'Emulation.setFocusEmulationEnabled', { enabled: true }); const leave = () => ui(`document.getElementById('address').blur()`);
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
    await v.command('setting', { name: 'suggest', value: true }); await sleep(1000);
    v.command('suggest', 'slow close').catch(() => {}); await sleep(300);
    check('closes cleanly while an answer is still on its way', (await v.close()) === 0, String(v.code));
    v = await new Veil().started(); await sleep(800);
    check('the choice is remembered', (await v.state()).settings.suggest === true);
    for (const search of ['duckduckgo', 'startpage', 'brave']) { await v.command('setting', { name: 'search', value: search }); let got = []; for (let i = 0; i < 3 && !got.length; i++) got = await v.command('suggest', 'otter fa'); check(`${search} really answers`, got.length > 0 && got.length <= 6, got); }
    check('every engine setting was accepted', !(await v.state()).test.refused.length, (await v.state()).test.refused);
  },

  async update() {
    const ui = (c) => v.ui(c);
    const url = async () => (await v.active()).url; const pageTop = async () => { const s = await v.state(); return s.test.rects[s.tabs.findIndex((t) => t.id === s.activeId)][1]; };
    let tag = 'v9.0.0'; let raw = ''; let more = {}; const asks = [];
    const github = await serve((q, s) => { asks.push(q.headers); s.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'me=1' }); s.end(raw || JSON.stringify({ tag_name: tag, draft: false, prerelease: false, html_url: 'https://evil.example/', ...more })); });
    v = await new Veil({ VEIL_TEST_UPDATE: `http://localhost:${github}/` }).started();
    const bar = () => ui(`document.getElementById('update').hidden ? '' : document.getElementById('update-text').textContent`);
    const hint = () => ui(`document.querySelector('label[for=s-updates]').textContent`);
    const press = (id) => ui(`document.getElementById('${id}').click()`);
    const mine = require('../../package.json').version;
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
    raw = ''; tag = 'v9.0.0'; await press('s-updates'); await sleep(200); await press('s-updates'); await sleep(1050); // closes in the middle of a check
    check('closes cleanly during a check', (await v.close()) === 0, String(v.code));
    await sleep(500); const n = asks.length;
    v = await new Veil({ VEIL_TEST_UPDATE: `http://localhost:${github}/` }).started(); await v.command('setting', { name: 'updates', value: false }); await v.close();
    v = await new Veil({ VEIL_TEST_UPDATE: `http://localhost:${github}/` }).started(); await sleep(8000);
    check('"off" is remembered, and then nothing is asked at all', asks.length === n && (await v.state()).settings.updates === false, asks.length - n);
  },

  async restart() {
    // A page that is still having trackers blocked must not crash Veil while it closes.
    const busy = await serve((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<script>setInterval(()=>{for(let i=0;i<20;i++)fetch("https://www.google-analytics.com/a.js?"+Math.random(),{mode:"no-cors"}).catch(()=>{});document.title=Math.random()},4)</script>'); });
    const codes = [];
    for (let i = 0; i < 4; i++) { v = await new Veil().started(); await v.open(`http://localhost:${busy}/`); await sleep(500); codes.push(await v.close()); }
    check('closes cleanly from a page that keeps being blocked', codes.every((c) => c === 0), codes);
    v = await new Veil().started();
    await v.open('https://example.com/'); await v.command('bookmark');
    await v.command('setting', { name: 'search', value: 'brave' });
    const t0 = Date.now();
    check('closes cleanly', (await v.close()) === 0, String(v.code));
    const took = Date.now() - t0;
    check('closes within 3 seconds', took < 3000, `${took} ms`);
    v = await new Veil().started();
    check('opens again straight after closing', (await v.state()).tabs.length === 1);
    await v.close();
    const dir = path.join(data, 'temp-rust', 'old', 'open');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'held.txt'), 'x'); fs.writeFileSync(path.join(dir, 'free.txt'), 'x');
    const holder = spawn('powershell', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${path.join(dir, 'held.txt')}','Open','Read','None');'held';[Console]::In.ReadLine()`], { stdio: ['pipe', 'pipe', 'inherit'] });
    await new Promise((r) => holder.stdout.once('data', r));
    v = await new Veil().started();
    let s = await v.state();
    check('bookmarks and settings survive a restart', s.bookmarks[0]?.url === 'https://example.com/' && s.settings.search === 'brave' && !fs.readdirSync(data).some((f) => f.includes('unreadable')), s.bookmarks);
    check('starts even if another app holds an old download, and says so', !!(await until(() => v.ui(`/still open in another app/.test(document.getElementById('message').textContent)`), 5000)));
    check('other leftovers are deleted anyway', !fs.existsSync(path.join(dir, 'free.txt')) && fs.existsSync(path.join(dir, 'held.txt')));
    const second = spawn(EXE, [], { env: { ...process.env, VEIL_DATA: data }, stdio: 'ignore' });
    const code = await Promise.race([new Promise((r) => second.on('exit', r)), sleep(6000).then(() => 'still running')]);
    if (code === 'still running') second.kill();
    check('a second copy steps aside for the first', code === 0 && (await v.state()).bookmarks.length === 1, String(code));
    await v.close();
    check('closing warns about the file still open', v.alerts.some((a) => /still open/.test(a)), v.alerts);
    holder.stdin.end('\n'); await new Promise((r) => holder.on('exit', r));
    v = await new Veil().started();
    check('old download deleted once it is free', !fs.existsSync(path.join(data, 'temp-rust', 'old')));
  },

  async idle() {
    // Judged from the engine's own complete network log, not by watching from outside.
    const file = path.join(data, 'net.json');
    // With the update notice off, as shipped otherwise.
    v = await new Veil().started(); await v.command('setting', { name: 'updates', value: false }); await v.close();
    v = await new Veil({ VEIL_NETLOG: file, VEIL_TEST_UPDATE: 'real' }).started();
    await v.command('minimize');
    await sleep(45000);
    if ((await v.state()).history.length) throw new Error('someone used the test window, so this run says nothing: run it again');
    const opened = Date.now();
    await v.open('https://example.com/');
    check('closes cleanly after idling', (await v.close()) === 0);
    const { events, contacts, requests } = require('./netlog.js')(file);
    fs.rmSync(file);
    const quad9 = (a) => /^(9\.9\.9\.9|149\.112\.112\.112):443$/.test(a);
    // The engine tests whether IPv6 works by opening, but never using, a socket to a well-known address.
    const silent = (c) => c.how === 'UDP_CONNECT' && !events.some((e) => e.id === c.id && e.type === 'UDP_BYTES_SENT');
    const idle = contacts.filter((c) => c.at < opened && !silent(c));
    const list = (l) => [...new Set(l.map((c) => c.to))].join(', ') || 'nothing';
    check('nothing contacted while idle, except the encrypted DNS service', contacts.length > 0 && idle.every((c) => quad9(c.to)), list(idle));
    check('no web requests of its own while idle', requests.filter((r) => r.at < opened).every((r) => /^https:\/\/(9\.9\.9\.9|149\.112\.112\.112)\/dns-query/.test(r.url)), requests);
    check('no unencrypted name lookups at any time', !contacts.some((c) => /:53$/.test(c.to)), list(contacts));
    check('Google is never contacted', !events.some((e) => /google\.com/.test(JSON.stringify(e.params)) && /CONTROLLER|REQUEST_START|CONNECT_JOB/.test(e.type)));
    check('the log does see real visits', contacts.some((c) => c.at >= opened && !silent(c) && !quad9(c.to)) && requests.some((r) => r.url === 'https://example.com/'), list(contacts));
    // With the notice on, GitHub is the only addition.
    v = await new Veil().started(); await v.command('setting', { name: 'updates', value: true }); await v.close();
    v = await new Veil({ VEIL_NETLOG: file, VEIL_TEST_UPDATE: 'real' }).started();
    await v.command('minimize'); await sleep(14000); await v.close();
    const on = require('./netlog.js')(file).requests.map((r) => r.url).filter((u) => !/^https:\/\/(9\.9\.9\.9|149\.112\.112\.112)\/dns-query/.test(u));
    fs.rmSync(file);
    check('with the update notice on, only GitHub is asked', on.length >= 1 && on.every((u) => u === 'https://api.github.com/repos/xmosamyx/veil/releases/latest'), on);
    note(`idle: ${list(idle)}; with example.com: ${list(contacts.filter((c) => !silent(c)))}`);
  },
};

(async () => {
  const timer = setTimeout(() => { console.log(`FAIL  ${group}: timed out`); v?.child.kill(); process.exit(1); }, 125000);
  try { await groups[group](); } catch (e) { failed++; console.log(`FAIL  ${group}: ${e.stack}`); }
  if (v && v.code === undefined) { const c = await v.close(); check('closes cleanly', c === 0, String(c)); }
  const hits = marked();
  check('no visited data left on disk after closing', !hits.length, hits.join(', '));
  // The engine holds its (empty) log file open until the very end; the next start removes it.
  const left = [...files(path.join(data, 'temp-rust')), ...files(path.join(data, 'engine-rust'))].filter((f) => !(f.endsWith('chrome_debug.log') && fs.statSync(f).size === 0));
  if (group !== 'restart') check('no temporary downloads or engine files left after closing', !left.length, left.map((f) => path.relative(data, f)).join(', '));
  try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp folder */ }
  clearTimeout(timer);
  process.exit(failed ? 1 : 0);
})();

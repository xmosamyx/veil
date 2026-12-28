'use strict';
const $ = (id) => document.getElementById(id);
let state;
let panel = '';
let editing = false;

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k in e) e[k] = v; else e.setAttribute(k, v);
  }
  e.append(...kids);
  return e;
}
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  const u = document.createElementNS(ns, 'use');
  u.setAttribute('href', `#i-${name}`);
  s.setAttribute('aria-hidden', 'true');
  s.append(u);
  return s;
}
async function send(cmd, arg) {
  try {
    const r = await veil.send(cmd, arg);
    if (typeof r === 'string' && r) say(r);
    return r;
  } catch { say('That did not work. Please try again.'); }
}

let sayTimer;
function say(text) {
  // Web pages draw on top of this window, so the message takes its own strip.
  $('message').textContent = text;
  $('message').hidden = false;
  $('body').style.marginTop = `${$('message').offsetHeight + 12}px`;
  sendBounds();
  clearTimeout(sayTimer);
  sayTimer = setTimeout(() => { $('message').hidden = true; $('body').style.marginTop = ''; sendBounds(); }, 4500);
}

function sendBounds() {
  const r = $('content').getBoundingClientRect();
  const d = devicePixelRatio;
  veil.send('bounds', { x: r.x * d, y: r.y * d, width: r.width * d, height: r.height * d });
  $('message').style.top = `${document.querySelector('header').offsetHeight + 6}px`;
}
new ResizeObserver(sendBounds).observe($('content'));
new ResizeObserver(sendBounds).observe(document.querySelector('header'));

const tab = () => state.tabs.find((t) => t.id === state.activeId);
const host = (u) => { try { return new URL(u).host; } catch { return u; } };

// ---- Drawing ---------------------------------------------------------------
function drawTabs() {
  const focused = document.activeElement?.closest?.('.tab')?.dataset.id;
  $('tabs').replaceChildren(...state.tabs.map((t) => {
    const on = t.id === state.activeId;
    const name = t.url ? t.title || host(t.url) : 'New tab';
    const pick = el('button', { className: 'pick', role: 'tab', title: name, onclick: () => send('selectTab', t.id) },
      t.icon ? el('img', { src: t.icon, alt: '' }) : icon(t.url ? 'globe' : 'shield'), el('span', { textContent: name }));
    pick.setAttribute('aria-selected', on);
    const x = el('button', { className: 'icon x', onclick: () => send('closeTab', t.id) }, icon('x'));
    x.setAttribute('aria-label', `Close ${name}`);
    const box = el('div', { className: `tab${on ? ' on' : ''}${t.loading ? ' loading' : ''}`, onauxclick: (e) => { if (e.button === 1) send('closeTab', t.id); } }, pick, x);
    box.dataset.id = t.id;
    return box;
  }));
  if (focused) $('tabs').querySelector(`[data-id="${focused}"] .pick`)?.focus();
}

function drawBar(t) {
  $('back').disabled = !t.back;
  $('forward').disabled = !t.forward;
  $('reload').disabled = !t.url;
  $('reload').querySelector('use').setAttribute('href', t.loading ? '#i-x' : '#i-reload');
  $('reload').setAttribute('aria-label', t.loading ? 'Stop' : 'Reload');
  if (!editing) $('address').value = t.url;
  const secure = t.url.startsWith('https:') && !t.error;
  $('lock').setAttribute('class', !t.url ? '' : secure ? 'safe' : 'unsafe');
  $('lock').querySelector('use').setAttribute('href', !t.url ? '#i-search' : secure ? '#i-lock' : '#i-open');
  $('star').hidden = !t.url;
  $('star').setAttribute('aria-pressed', state.bookmarks.some((b) => b.url === t.url));
  $('count').textContent = t.blocked;
  document.title = t.url ? `${t.title} - Veil` : 'Veil';
}

function drawAsk(t) {
  if ($('ask').hidden === !t.ask) return;
  $('ask').hidden = !t.ask;
  $('ask-text').textContent = t.ask ? t.ask : '';
  sendBounds();
}

const ERRORS = {
  ERR_NAME_NOT_RESOLVED: ['Site not found', 'Check the address for typing mistakes. It may also have been refused as a known malicious site.'],
  ERR_INTERNET_DISCONNECTED: ['No internet connection', 'Check your Wi-Fi or cable, then try again.'],
  ERR_CONNECTION_REFUSED: ['Secure connection refused', 'The site did not accept an encrypted connection.'],
  ERR_TOO_MANY_REDIRECTS: ['This site keeps redirecting', 'It may not support encrypted connections.'],
  ERR_CONNECTION_TIMED_OUT: ['The site took too long to answer', 'It may be busy, or it may not support encrypted connections.'],
  PAGE_CRASHED: ['This page stopped working', 'Try loading it again.'],
};
function drawContent(t) {
  $('error').hidden = !t.error;
  $('start').hidden = !!t.url || !!t.error;
  if (t.error) {
    const cert = /CERT/.test(t.error.desc);
    const dns = /DNS|NAME_NOT_RESOLVED/.test(t.error.desc) && state.settings.encryptedDns;
    const [title, text] = cert
      ? ['This connection is not safe', "The site's security certificate is not valid. Someone could be intercepting it, so Veil will not open it."]
      : ERRORS[t.error.desc] || ['This page could not be opened', 'The site did not answer correctly.'];
    $('error-title').textContent = title;
    $('error-text').textContent = text + (dns ? ' If no sites open, your network may be blocking encrypted DNS, which you can turn off under Protection.' : '');
    $('error-code').textContent = `${t.error.host} ${t.error.desc}`;
    $('use-http').hidden = !t.error.canUseHttp;
  }
  const links = state.bookmarks.slice(0, 8).map((b) => el('button', { textContent: b.title, title: b.url, onclick: () => send('go', b.url) }));
  $('start-links').replaceChildren(...links);
}

// ---- Update notice -----------------------------------------------------------
let later = ''; // the version the user chose to put off, until Veil is opened again
function drawUpdate() {
  const { state: s, newest, version } = state.update;
  $('update').hidden = s !== 'new' || later === newest;
  const text = `Veil ${newest} is available. You have ${version}.`;
  if ($('update-text').textContent !== text) $('update-text').textContent = text;
}
const updateHint = () => {
  const { state: s, newest, version } = state.update;
  if (s === 'new') return `Veil ${newest} is available. You have ${version}.`;
  if (s === 'newest') return `You have ${version}, the newest version.`;
  if (s === 'failed') return `The last check did not work. You have ${version}.`;
  return `You have ${version}.`;
};
$('update-later').onclick = () => { later = state.update.newest; drawUpdate(); };
$('update-open').onclick = () => { later = state.update.newest; drawUpdate(); send('openUpdate'); };

const TOGGLES = [
  ['blockTrackers', 'Block trackers and ads', ''],
  ['httpsOnly', 'Encrypted connections only', ''],
  ['encryptedDns', 'Encrypted DNS', 'Hides site lookups from your network'],
  ['reduceFingerprint', 'Reduce fingerprinting', 'Applies to tabs you open from now on'],
  ['blockDevices', 'Block camera, mic, location', ''],
  ['blockScreenshots', 'Block screenshots', 'Hides this window from capture tools'],
];
const SEARCHES = [['duckduckgo', 'DuckDuckGo'], ['startpage', 'Startpage'], ['brave', 'Brave Search']];
const size = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);

const PANELS = {
  protection: ['Protection', () => {
    const s = state.settings;
    const n = tab().blocked;
    const toggle = ([key, label, hint]) => {
      const box = el('input', { type: 'checkbox', id: `s-${key}`, checked: s[key], onchange: (e) => send('setting', { name: key, value: e.target.checked }) });
      return el('div', { className: 'row' }, el('label', { htmlFor: `s-${key}` }, label, ...(hint ? [el('small', { textContent: hint })] : [])), box);
    };
    const rows = TOGGLES.map(toggle);
    const pick = el('select', { id: 's-search', onchange: (e) => send('setting', { name: 'search', value: e.target.value }) },
      ...SEARCHES.map(([value, textContent]) => el('option', { value, textContent, selected: s.search === value })));
    return [
      el('p', { className: 'note', textContent: `${n} ${n === 1 ? 'tracker' : 'trackers'} blocked on this page.` }),
      ...rows,
      el('div', { className: 'row' }, el('div', { className: 'what', textContent: 'Block third-party cookies' }), el('span', { className: 'fixed', textContent: 'Always on' })),
      el('div', { className: 'row' }, el('div', { className: 'what' }, 'AI and bot lock', el('small', { textContent: 'Remote control is switched off' })), el('span', { className: 'fixed', textContent: 'Always on' })),
      el('div', { className: 'row' }, el('label', { htmlFor: 's-search', textContent: 'Search with' }), pick),
      toggle(['suggest', 'Search suggestions', `Sends what you type to ${SEARCHES.find(([n]) => n === s.search)[1]} as you type it`]),
      toggle(['updates', 'Tell me about new versions', `Asks GitHub when Veil opens, then daily. ${updateHint()}`]),
      ...engineRow(),
      eraseButton(),
    ];
  }],
  downloads: ['Temporary downloads', () => [
    el('p', { className: 'note', textContent: 'Encrypted on this PC and erased when you close. Keep a file to save it normally.' }),
    ...(state.downloads.length ? state.downloads.map((f) => {
      const info = { downloading: `Downloading ${size(f.got)}${f.total ? ` of ${size(f.total)}` : ''}`, encrypting: 'Encrypting', encrypted: f.risky ? 'Encrypted. Only keep programs you trust.' : 'Encrypted', failed: 'Download failed' }[f.state];
      const acts = [];
      if (f.state === 'encrypted') {
        if (!f.risky) acts.push(el('button', { textContent: 'Open', onclick: () => send('openFile', f.id) }));
        acts.push(el('button', { textContent: 'Keep', onclick: () => send('keepFile', f.id) }));
      }
      acts.push(el('button', { className: 'danger', textContent: f.state === 'downloading' ? 'Cancel' : 'Delete', onclick: () => send('removeFile', f.id) }));
      return el('div', { className: 'file' }, el('span', { className: 'name', textContent: f.name }), el('br'), el('small', { textContent: info }), el('div', {}, ...acts));
    }) : [el('p', { className: 'note', textContent: 'No downloads yet.' })]),
  ]],
  history: ['History', () => [
    el('p', { className: 'note', textContent: 'Kept in memory only, until you erase or close.' }),
    ...state.history.map((h) => el('div', { className: 'row' }, link(h))),
  ]],
  bookmarks: ['Bookmarks', () => [
    el('p', { className: 'note', textContent: state.bookmarks.length ? 'Saved encrypted on this PC.' : 'No bookmarks yet. Press the star in the address bar to add one.' }),
    ...state.bookmarks.map((b) => {
      const x = el('button', { className: 'icon', onclick: () => send('removeBookmark', b.url) }, icon('x'));
      x.setAttribute('aria-label', `Remove ${b.title}`);
      return el('div', { className: 'row' }, link(b), x);
    }),
  ]],
};
const link = (p) => el('button', { className: 'link', title: p.url, onclick: () => send('go', p.url) }, el('span', { textContent: p.title }), el('small', { textContent: host(p.url) }));
// Two presses, because the session cannot come back.
let sure = false;
const engineRow = () => {
  if (!state.canSwitch) return [];
  const other = state.engine === 'Rust' ? 'JavaScript' : 'Rust';
  const b = el('button', { id: 's-engine', textContent: sure ? 'Erase and switch' : `Switch to ${other}`, onclick: () => {
    if (sure) { sure = false; send('switchEngine'); return; }
    sure = true; drawPanel(true); $('s-engine').focus();
  } });
  if (sure) b.className = 'danger';
  const hint = sure ? 'Your tabs, history and temporary downloads will be erased. Settings and bookmarks stay.'
    : other === 'Rust' ? 'The Rust version plays fewer videos' : 'The JavaScript version plays more videos';
  return [el('div', { className: 'row' }, el('div', { className: 'what' }, `Running: ${state.engine}`, el('small', { textContent: hint })), b)];
};
const eraseButton = () => el('button', { className: 'wide danger', textContent: 'Erase everything now', onclick: () => send('erase') });

let lastPanel = '';
function drawPanel(force) {
  if ($('panel').hidden === !!panel) { $('panel').hidden = !panel; sendBounds(); }
  document.querySelectorAll('.panel-btn').forEach((b) => b.setAttribute('aria-expanded', b.dataset.panel === panel));
  if (!panel) { lastPanel = ''; return; }
  const key = JSON.stringify([panel, state.settings, state.downloads, state.history, state.bookmarks, state.update, tab().blocked]);
  if (!force && key === lastPanel) return; // keep focus and open menus steady
  lastPanel = key;
  const id = document.activeElement?.id;
  $('panel-title').textContent = PANELS[panel][0];
  $('panel-body').replaceChildren(...PANELS[panel][1]());
  if (id?.startsWith('s-')) $(id)?.focus();
}

function draw(s) {
  const switched = state && state.activeId !== s.activeId;
  state = s;
  if (switched) { editing = false; $('find').hidden = true; }
  drawTabs(); drawBar(tab()); drawAsk(tab()); drawContent(tab()); drawUpdate(); drawPanel();
}

// ---- Window ----------------------------------------------------------------
$('ask-block').onclick = () => send('answer', false);
$('ask-allow').onclick = () => send('answer', true);
$('win-min').onclick = () => send('minimize');
$('win-max').onclick = () => send('maximize');
$('win-close').onclick = () => send('close');
$('strip').onmousedown = (e) => {
  if (e.button !== 0 || e.target.closest('button, .tab')) return;
  if (e.detail === 2) send('maximize'); else send('drag', e.clientY < 5 ? 'top' : 'move');
};

// ---- Actions ---------------------------------------------------------------
$('bar').onsubmit = (e) => {
  e.preventDefault();
  const v = $('address').value.trim();
  if (!v) return;
  editing = false; $('address').blur(); send('go', v);
};
$('address').onfocus = () => { editing = true; $('address').select(); };
$('address').onblur = () => { editing = false; if (state) $('address').value = tab().url; };
$('address').onkeydown = (e) => { if (e.key === 'Escape') $('address').blur(); };
$('start-form').onsubmit = (e) => { e.preventDefault(); const v = $('start-input').value.trim(); $('start-input').value = ''; if (v) send('go', v); };
for (const [id, cmd] of [['new-tab', 'newTab'], ['back', 'back'], ['forward', 'forward'], ['home', 'home'], ['star', 'bookmark'], ['erase', 'erase'], ['use-http', 'useHttp'], ['retry', 'reload']]) $(id).onclick = () => send(cmd);
$('reload').onclick = () => send(tab().loading ? 'stop' : 'reload');
document.querySelectorAll('.panel-btn').forEach((b) => { b.onclick = () => { sure = false; panel = panel === b.dataset.panel ? '' : b.dataset.panel; drawPanel(true); }; });
$('panel-close').onclick = () => { panel = ''; drawPanel(); };

// ---- Search suggestions ------------------------------------------------------
// Off unless the user turns it on. The rules for what may be sent are checked again outside this window.
const FIELDS = { address: 'bar', 'start-input': 'start-form' };
let picks = [];
let pick = -1;
let typed = '';
let asked = 0;
let askTimer;
function closeSuggest() {
  clearTimeout(askTimer);
  asked++; picks = []; pick = -1;
  $('suggest').hidden = true;
  $('suggest').replaceChildren();
  for (const id of Object.keys(FIELDS)) { $(id).setAttribute('aria-expanded', 'false'); $(id).removeAttribute('aria-activedescendant'); }
}
function showSuggest(field, list) {
  picks = list; pick = -1;
  $(FIELDS[field.id]).after($('suggest')); // in the flow, because web pages draw on top of this window
  $('suggest').replaceChildren(...list.map((t, i) => {
    const row = el('div', { id: `pick-${i}`, role: 'option', title: t, onmousedown: (e) => e.preventDefault(), onclick: () => { closeSuggest(); field.value = t; $(FIELDS[field.id]).requestSubmit(); } }, icon('search'), el('span', { textContent: t }));
    row.setAttribute('aria-selected', 'false');
    return row;
  }));
  $('suggest').hidden = false;
  field.setAttribute('aria-expanded', 'true');
}
for (const [id, form] of Object.entries(FIELDS)) {
  const f = $(id);
  // Pasted text is never sent, not even after typing more: it may be a password or a private link.
  // The same goes for text that was dropped in, or brought back by undo. Only typing is known to be typing.
  let pasted = false;
  f.addEventListener('input', (e) => {
    closeSuggest();
    typed = f.value;
    if (!f.value || f.value === e.data) pasted = false; // nothing older is left
    if (!/^(insertText|insertCompositionText|delete)/.test(e.inputType)) pasted = true;
    if (!state?.settings.suggest || pasted) return;
    const n = asked;
    askTimer = setTimeout(async () => {
      const list = await veil.send('suggest', typed).catch(() => []);
      if (n === asked && document.activeElement === f && Array.isArray(list) && list.length) showSuggest(f, list);
    }, 200);
  });
  f.addEventListener('keydown', (e) => {
    if (!picks.length) return;
    if (e.key === 'Escape') { e.stopImmediatePropagation(); f.value = typed; closeSuggest(); return; }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    pick = ((pick + 1 + step + picks.length + 1) % (picks.length + 1)) - 1; // -1 is what the user typed
    f.value = pick < 0 ? typed : picks[pick];
    [...$('suggest').children].forEach((r, i) => r.setAttribute('aria-selected', i === pick));
    if (pick < 0) f.removeAttribute('aria-activedescendant'); else f.setAttribute('aria-activedescendant', `pick-${pick}`);
  }, true);
  f.addEventListener('blur', closeSuggest);
  $(form).addEventListener('submit', closeSuggest);
}

const closeFind = () => { $('find').hidden = true; $('find-count').textContent = ''; send('find', { text: '' }); };
$('find').onsubmit = (e) => { e.preventDefault(); send('find', { text: $('find-text').value, next: true }); };
$('find-text').oninput = () => { $('find-count').textContent = ''; send('find', { text: $('find-text').value }); };
$('find-text').onkeydown = (e) => { if (e.key === 'Escape') closeFind(); };
$('find-close').onclick = closeFind;

veil.onState(draw);
veil.onSignal((name, arg) => {
  if (name === 'focus-address') { const f = tab()?.url ? $('address') : $('start-input'); f.focus(); f.select(); }
  if (name === 'find') { $('find').hidden = false; $('find-text').focus(); $('find-text').select(); }
  if (name === 'found') $('find-count').textContent = arg.of ? `${arg.at} of ${arg.of}` : 'No matches';
  if (name === 'message') say(arg);
  if (name === 'download') { panel = 'downloads'; if (state) drawPanel(true); }
});
veil.send('ready').then((s) => { draw(s); $('start-input').focus(); });

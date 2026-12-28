'use strict';
// Network rules for a browsing session: HTTPS only, tracker blocking,
// third-party cookie removal and tracking-parameter stripping.
const fs = require('fs');
const path = require('path');
const { FiltersEngine, Request } = require('@ghostery/adblocker');
const { getDomain, getHostname } = require('tldts');

let engine;
function loadEngine() {
  if (!engine) {
    engine = FiltersEngine.deserialize(fs.readFileSync(path.join(__dirname, '..', 'lists', 'engine.bin')));
  }
  return engine;
}

const TYPES = {
  mainFrame: 'main_frame', subFrame: 'sub_frame', stylesheet: 'stylesheet', script: 'script',
  image: 'image', font: 'font', object: 'object', xhr: 'xmlhttprequest', ping: 'ping',
  cspReport: 'csp_report', media: 'media', webSocket: 'websocket', other: 'other',
};
const TRACKING_PARAMS = /^(utm_\w+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|twclid|ttclid|yclid|igshid|mc_eid|mc_cid|_hsenc|_hsmi|mkt_tok|vero_id|oly_anon_id|oly_enc_id)$/i;

// Hosts on this computer have no certificate, and their traffic never leaves it.
const isLocal = (host) => host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]';
// Registrable domain, falling back to the host for IP addresses and localhost.
const siteOf = (url) => getDomain(url, { allowPrivateDomains: true }) || getHostname(url) || '';

function stripParams(u) {
  const drop = [...u.searchParams.keys()].filter((k) => TRACKING_PARAMS.test(k));
  drop.forEach((k) => u.searchParams.delete(k));
  return drop.length > 0;
}

function dropHeader(headers, name) {
  for (const k of Object.keys(headers)) if (k.toLowerCase() === name) delete headers[k];
}

/**
 * ctx: { settings(), topUrl(webContentsId), setTop(webContentsId, url),
 *        blocked(webContentsId), insecureAllowed(host) }
 */
function install(ses, ctx) {
  const topOf = (d) => {
    if (d.resourceType === 'mainFrame') return d.url;
    return ctx.topUrl(d.webContentsId) || d.referrer || '';
  };

  ses.webRequest.onBeforeRequest((d, cb) => {
    let u;
    try { u = new URL(d.url); } catch { return cb({ cancel: true }); }
    if (!/^(https?|wss?):$/.test(u.protocol)) return cb({});
    const s = ctx.settings();
    const main = d.resourceType === 'mainFrame';

    if (s.blockTrackers && !main) {
      const { match } = loadEngine().match(Request.fromRawDetails({
        url: d.url, type: TYPES[d.resourceType] || 'other', sourceUrl: topOf(d),
      }));
      if (match) {
        ctx.blocked(d.webContentsId);
        return cb({ cancel: true });
      }
    }

    let changed = false;
    if (s.httpsOnly && !isLocal(u.hostname) && !ctx.insecureAllowed(u.hostname)) {
      if (u.protocol === 'http:') { u.protocol = 'https:'; changed = true; }
      if (u.protocol === 'ws:') { u.protocol = 'wss:'; changed = true; }
    }
    if (main && s.blockTrackers && d.method === 'GET' && stripParams(u)) changed = true;
    if (main) ctx.setTop(d.webContentsId, u.href);
    cb(changed ? { redirectURL: u.href } : {});
  });

  const thirdParty = (d) => {
    if (d.resourceType === 'mainFrame') return false;
    const top = topOf(d);
    // Unknown origin (for example a background worker): treat as third party.
    return !top || siteOf(top) !== siteOf(d.url);
  };

  ses.webRequest.onBeforeSendHeaders((d, cb) => {
    const h = d.requestHeaders;
    if (thirdParty(d)) dropHeader(h, 'cookie');
    if (ctx.settings().blockTrackers) h['Sec-GPC'] = '1';
    cb({ requestHeaders: h });
  });

  ses.webRequest.onHeadersReceived((d, cb) => {
    const h = d.responseHeaders || {};
    if (thirdParty(d)) {
      dropHeader(h, 'set-cookie');
      return cb({ responseHeaders: h });
    }
    cb({});
  });
}

function hidingCss(url) {
  const hostname = getHostname(url) || '';
  const { styles } = loadEngine().getCosmeticsFilters({ url, hostname, domain: getDomain(url) || '' });
  return styles;
}

module.exports = { install, hidingCss, loadEngine, isLocal, siteOf };

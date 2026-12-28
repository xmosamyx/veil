'use strict';
// Reads the engine's own network log. Lists every outside address contacted (TCP and UDP) and every web request started.
const fs = require('fs');
module.exports = (file) => {
  let t = fs.readFileSync(file, 'utf8').trim();
  let log;
  try { log = JSON.parse(t); } catch { log = JSON.parse(`${t.replace(/,\s*$/, '')}]}`); }
  const names = Object.fromEntries(Object.entries(log.constants.logEventTypes).map(([k, n]) => [n, k]));
  const sources = Object.fromEntries(Object.entries(log.constants.logSourceType).map(([k, n]) => [n, k]));
  const start = +log.constants.timeTickOffset;
  const events = log.events.map((e) => ({ at: start + +e.time, type: names[e.type], source: sources[e.source.type], id: e.source.id, params: e.params || {} }));
  const contacts = [];
  for (const e of events) {
    // Every connection attempt names its target here, whether or not it succeeds.
    if (['TCP_CONNECT_ATTEMPT', 'UDP_CONNECT'].includes(e.type) && e.params.address) contacts.push({ id: e.id, at: e.at, how: e.type, to: e.params.address });
  }
  const requests = events.filter((e) => e.type === 'URL_REQUEST_START_JOB' && e.params.url).map((e) => ({ at: e.at, url: e.params.url }));
  return { events, contacts, requests };
};
if (require.main === module) {
  const { events, contacts, requests } = module.exports(process.argv[2]);
  const tally = (l) => Object.entries(l.reduce((o, x) => ({ ...o, [x]: (o[x] || 0) + 1 }), {})).map(([k, n]) => `${n} ${k}`).join('\n');
  console.log(events.length, 'events\n-- contacts\n' + tally(contacts.map((c) => `${c.how} ${c.to}`)) + '\n-- requests\n' + tally(requests.map((r) => r.url)));
  console.log('-- mentions of google');
  for (const e of events) { const p = JSON.stringify(e.params); if (/google/i.test(p)) console.log(e.source, e.id, e.type, p.slice(0, 260)); }
}

'use strict';
// Compiles the blocklists into lists/engine.bin. Add --update to download fresh lists first.
const fs = require('fs');
const path = require('path');
const { FiltersEngine } = require('@ghostery/adblocker');

const dir = path.join(__dirname, '..', 'lists');
const LISTS = {
  'easylist.txt': 'https://easylist.to/easylist/easylist.txt',
  'easyprivacy.txt': 'https://easylist.to/easylist/easyprivacy.txt',
};

(async () => {
  if (process.argv.includes('--update')) {
    await Promise.all(Object.entries(LISTS).map(async ([name, url]) => {
      const r = await fetch(url);
      const text = await r.text();
      if (!r.ok || !text.startsWith('[Adblock') || text.length < 500000) throw new Error(`Bad download: ${url}`);
      fs.writeFileSync(path.join(dir, name), text);
    }));
  }
  const text = Object.keys(LISTS).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')).join('\n');
  const bin = FiltersEngine.parse(text, { enableCompression: false }).serialize();
  fs.writeFileSync(path.join(dir, 'engine.bin'), bin);
  console.log(`engine.bin: ${(bin.length / 1048576).toFixed(1)} MB`);
})().catch((e) => { console.error(e); process.exit(1); });

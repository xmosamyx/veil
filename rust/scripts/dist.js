'use strict';
// Puts a runnable Veil together. Usage: node scripts/dist.js <debug|release> <folder>
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const [kind, out] = [process.argv[2], path.resolve(process.argv[3])];
const cef = path.join(root, 'cef', fs.readdirSync(path.join(root, 'cef'))[0], 'cef_windows_x86_64');
fs.mkdirSync(path.join(out, 'locales'), { recursive: true });
for (const f of fs.readdirSync(cef)) {
  if (/\.(dll|pak|bin|dat|json)$/.test(f) && f !== 'archive.json') fs.cpSync(path.join(cef, f), path.join(out, f), { force: true });
}
for (const f of ['LICENSE.txt', 'CREDITS.html']) if (fs.existsSync(path.join(cef, f))) fs.cpSync(path.join(cef, f), path.join(out, f));
fs.cpSync(path.join(cef, 'locales/en-US.pak'), path.join(out, 'locales/en-US.pak'));
// Sets up the sandbox, then runs Veil.dll. Only its icon and name are changed.
const { NtExecutable, NtExecutableResource, Resource, Data } = require('../../node_modules/resedit/dist/index.js');
const exe = NtExecutable.from(fs.readFileSync(path.join(cef, 'bootstrap.exe')), { ignoreCert: true });
const res = NtExecutableResource.from(exe);
for (const g of Resource.IconGroupEntry.fromEntries(res.entries)) res.entries = res.entries.filter((e) => !(e.type === 14 && e.id === g.id));
Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, Data.IconFile.from(fs.readFileSync(path.join(root, 'ui/veil.ico'))).icons.map((i) => i.data));
res.entries = res.entries.filter((e) => e.type !== 16);
const info = Resource.VersionInfo.createEmpty();
info.setFileVersion(2, 0, 0, 0, 1033); info.setProductVersion(2, 0, 0, 0, 1033);
info.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName: 'Veil', FileDescription: 'Veil', FileVersion: '2.0.0', ProductVersion: '2.0.0', OriginalFilename: 'Veil.exe' });
info.outputToResourceEntries(res.entries);
res.outputResource(exe);
fs.writeFileSync(path.join(out, 'Veil.exe'), Buffer.from(exe.generate()));
fs.cpSync(path.join(process.env.CARGO_TARGET_DIR || path.join(root, 'target'), kind, 'veil.dll'), path.join(out, 'Veil.dll'));
console.log(`Ready: ${path.join(out, 'Veil.exe')}`);

'use strict';
// Builds the one app that holds both versions: combined/Veil, and the ZIP next to it.
// Usage (Git Bash): source rust/env.sh && node scripts/bundle.js
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const version = require('../package.json').version;
const home = path.join(root, 'combined');
const out = path.join(home, 'Veil');
// Compilers write folder names into programs. This keeps the builder's account name out of them.
const cargoHome = process.env.CARGO_HOME || path.join(require('os').homedir(), '.cargo');
const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: [`--remap-path-prefix=${cargoHome}=cargo`, `--remap-path-prefix=${root}=veil`].join('\x1f'), CARGO_TARGET_DIR: path.join(root, 'rust', 'target-bundle') };
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, env, stdio: ['ignore', 'inherit', 'inherit'] });

if (fs.existsSync(path.join(out, 'data'))) throw new Error('combined/Veil has been used and holds data. Move it away first.');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'licenses'), { recursive: true });

run('cargo', ['build', '--release', '--locked'], path.join(root, 'rust'));
run('cargo', ['build', '--release'], path.join(root, 'launcher'));
run('node', ['scripts/package.js', path.join(out, 'js')], root);
run('node', ['scripts/dist.js', 'release', path.join(out, 'rust')], path.join(root, 'rust'));

// The starter, with Veil's icon and name.
const { NtExecutable, NtExecutableResource, Resource, Data } = require('../node_modules/resedit/dist/index.js');
const exe = NtExecutable.from(fs.readFileSync(path.join(env.CARGO_TARGET_DIR, 'release', 'veil-starter.exe')));
const res = NtExecutableResource.from(exe);
Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, Data.IconFile.from(fs.readFileSync(path.join(root, 'src/ui/veil.ico'))).icons.map((i) => i.data));
const info = Resource.VersionInfo.createEmpty();
const v = version.split('.').map(Number);
info.setFileVersion(...v, 0, 1033); info.setProductVersion(...v, 0, 1033);
info.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName: 'Veil', FileDescription: 'Veil', FileVersion: version, ProductVersion: version, OriginalFilename: 'Veil.exe' });
info.outputToResourceEntries(res.entries);
res.outputResource(exe);
fs.writeFileSync(path.join(out, 'Veil.exe'), Buffer.from(exe.generate()));

// Licences of everything inside.
const parts = [];
// Some packages, and the engine itself, come without their licence text. Those are kept in scripts/licences.
const kept = { cef: 'cef-rs', 'cef-dll-sys': 'cef-rs', 'download-cef': 'cef-rs', flatbuffers: 'flatbuffers', seahash: 'seahash' };
const spare = (name) => fs.readFileSync(path.join(root, 'scripts', 'licences', `${name}.txt`), 'utf8').trim();
const texts = (dir) => fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice|unlicense)/i.test(f) && fs.statSync(path.join(dir, f)).isFile()).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim());
const add = (name, licence, text) => {
  if (!text) throw new Error(`No licence text for ${name}. Put one in scripts/licences.`);
  parts.push(`${'='.repeat(78)}\n${name}\nLicence: ${licence || 'see text'}\n\n${text}\n`);
};
add('Chromium Embedded Framework (CEF)  https://github.com/chromiumembedded/cef', 'BSD-3-Clause', spare('CEF'));
const meta = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', 'x86_64-pc-windows-msvc'], { cwd: path.join(root, 'rust'), env, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }));
for (const p of meta.packages) if (p.source) add(`${p.name} ${p.version} (Rust)  ${p.repository || ''}`, p.license, texts(path.dirname(p.manifest_path)).join('\n\n') || (kept[p.name] && spare(kept[p.name])));
const lock = require('../package-lock.json').packages;
for (const [dir, p] of Object.entries(lock)) if (dir && !p.dev && fs.existsSync(path.join(root, dir))) add(`${dir.replace(/^.*node_modules\//, '')} ${p.version} (JavaScript)`, p.license, texts(path.join(root, dir)).join('\n\n'));
fs.writeFileSync(path.join(out, 'licenses', 'libraries.txt'), parts.join('\n'));
fs.cpSync(path.join(root, 'THIRD-PARTY.md'), path.join(out, 'licenses', 'THIRD-PARTY.txt'));
fs.cpSync(path.join(root, 'scripts', 'README.txt'), path.join(out, 'README.txt'));
fs.cpSync(path.join(root, 'LICENSE'), path.join(out, 'LICENSE.txt'));
// As plain text, because Windows has no program that opens .md files.
fs.writeFileSync(path.join(out, 'PRIVACY.txt'), fs.readFileSync(path.join(root, 'PRIVACY.md'), 'utf8').replace(/^#+ /gm, '').replace(/\*\*|`/g, ''));

// Stop if anything personal got in.
const secrets = [require('os').userInfo().username, 'signing-key', 'BEGIN PRIVATE KEY', 'BEGIN RSA PRIVATE KEY'];
for (const f of fs.readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())) {
  const file = path.join(f.parentPath, f.name);
  const b = fs.readFileSync(file);
  for (const s of secrets) if (b.includes(s) || b.includes(Buffer.from(s, 'utf16le'))) throw new Error(`"${s}" is inside ${path.relative(out, file)}`);
}

const zip = path.join(home, `Veil-${version}-windows-x64.zip`);
fs.rmSync(zip, { force: true });
execFileSync('C:/Windows/System32/tar.exe', ['-a', '-c', '-f', zip, '-C', home, 'Veil'], { stdio: 'inherit' });
console.log(`Ready: ${zip}  ${(fs.statSync(zip).size / 1048576).toFixed(0)} MB`);

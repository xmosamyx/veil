'use strict';
// Builds the finished app into app/ and locks its engine down.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
(async () => {
  const { packager } = await import('@electron/packager');
  const { flipFuses, FuseVersion, FuseV1Options: F } = await import('@electron/fuses');
  const [out] = await packager({
    dir: root, out: path.join(root, 'build'), overwrite: true, platform: 'win32', arch: 'x64', name: 'Veil',
    icon: path.join(root, 'src/ui/veil.ico'), asar: true, prune: true, quiet: true,
    electronZipDir: process.env.VEIL_ELECTRON_ZIP || undefined,
    // Only what is named here goes in. Everything else in this folder, such as the signing key, stays out.
    ignore: (p) => !!p && (!/^\/(package\.json|src|lists|node_modules)($|\/)/.test(p) || /^\/lists\/.*\.txt$|\.map$|\.d\.ts$/.test(p)),
  });
  await flipFuses(path.join(out, 'Veil.exe'), {
    version: FuseVersion.V1,
    [F.RunAsNode]: false,
    [F.EnableCookieEncryption]: true,
    [F.EnableNodeOptionsEnvironmentVariable]: false,
    [F.EnableNodeCliInspectArguments]: false,
    [F.EnableEmbeddedAsarIntegrityValidation]: true,
    [F.OnlyLoadAppFromAsar]: true,
    [F.GrantFileProtocolExtraPrivileges]: false,
  });
  const app = path.resolve(process.argv[2] || path.join(root, 'app'));
  fs.rmSync(app, { recursive: true, force: true });
  fs.renameSync(out, app);
  fs.rmSync(path.join(root, 'build'), { recursive: true, force: true });
  console.log(`Ready: ${path.join(app, 'Veil.exe')}`);
})().catch((e) => { console.error(e); process.exit(1); });

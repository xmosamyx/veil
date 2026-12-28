'use strict';
// Checks the finished app: takeover attempts must fail, a normal start must work.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
// VEIL_APP: another finished app to check, such as the one that holds both versions.
const exe = path.join(process.env.VEIL_APP || path.join(__dirname, '..', 'app'), 'Veil.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (n, ok, x = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${n}  ${x}`); };
const start = (args, extra = {}) => {
  const env = { ...process.env, ...extra };
  if (!extra.ELECTRON_RUN_AS_NODE) delete env.ELECTRON_RUN_AS_NODE;
  const c = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  c.out = ''; c.stdout.on('data', (d) => { c.out += d; }); c.stderr.on('data', (d) => { c.out += d; });
  c.done = new Promise((r) => c.on('exit', (code) => r(code)));
  return c;
};
const portOpen = (p) => new Promise((r) => { const s = net.connect(p, '127.0.0.1'); s.on('connect', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
const ps = (code) => execFileSync('powershell', ['-NoProfile', '-Command', code], { encoding: 'utf8' }).trim();

(async () => {
  let n = 9400;
  await Promise.all(['--remote-debugging-port=', '--inspect=', '--remote-debugging-pipe', '--user-data-dir=C:/x', '--load-extension=C:/x'].map(async (a) => {
    const port = ++n;
    const c = start([a.endsWith('=') ? a + port : a]);
    let opened = false;
    const watch = (async () => { while (c.exitCode === null) { opened ||= await portOpen(port); await sleep(50); } })();
    const code = await Promise.race([c.done, sleep(8000).then(() => 'still running')]);
    if (code === 'still running') c.kill();
    await watch;
    check(`refuses to start with ${a}`, code === 3 && !opened, `exit ${code}`);
  }));

  // If this worked, the app would act as a plain script runner and print the mark.
  const c = start(['-e', 'console.log("TAKEN"+"OVER")'], { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--inspect=9499' });
  await sleep(6000);
  check('cannot be used as a script runner', !c.out.includes('TAKENOVER') && !(await portOpen(9499)));
  check('starts normally', c.exitCode === null, c.exitCode === null ? '' : c.out);
  const info = JSON.parse(ps(`
    Add-Type 'using System;using System.Runtime.InteropServices;public class W{[DllImport("user32.dll")]public static extern bool GetWindowDisplayAffinity(IntPtr h,out uint a);}'
    $p = Get-Process -Id ${c.pid}; $a = [uint32]0; [void][W]::GetWindowDisplayAffinity($p.MainWindowHandle, [ref]$a)
    $ids = @(Get-CimInstance Win32_Process -Filter "Name='Veil.exe'" | Select-Object -Expand ProcessId)
    $l = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess }).Count
    @{ title = $p.MainWindowTitle; affinity = $a; listening = $l } | ConvertTo-Json -Compress; [void]$p.CloseMainWindow()`));
  check('window is hidden from capture tools', info.affinity === 17, `affinity ${info.affinity}, title "${info.title}"`);
  check('no open doors: nothing listens for connections', info.listening === 0);
  const code = await Promise.race([c.done, sleep(8000).then(() => 'still running')]);
  if (code === 'still running') c.kill();
  check('closes cleanly', code === 0, `exit ${code}`);
  const temp = path.join(path.dirname(exe), '..', 'data', 'temp');
  check('temporary folder empty after closing', fs.readdirSync(temp, { recursive: true }).length === 0);
  process.exit(failed ? 1 : 0);
})();

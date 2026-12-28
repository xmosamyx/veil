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
  const c = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  c.out = ''; c.stdout.on('data', (d) => { c.out += d; }); c.stderr.on('data', (d) => { c.out += d; });
  c.done = new Promise((r) => c.on('exit', (code) => r(code)));
  return c;
};
const portOpen = (p) => new Promise((r) => { const s = net.connect(p, '127.0.0.1'); s.on('connect', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
const ps = (code) => execFileSync('powershell', ['-NoProfile', '-Command', code], { encoding: 'utf8' }).trim();

(async () => {
  let n = 9400;
  await Promise.all(['--remote-debugging-port=', '--inspect=', '--remote-debugging-pipe', '--user-data-dir=C:/x', '--load-extension=C:/x', '--module=libcef', '--no-sandbox'].map(async (a) => {
    const port = ++n;
    const c = start([a.endsWith('=') ? a + port : a]);
    let opened = false;
    const watch = (async () => { while (c.exitCode === null) { opened ||= await portOpen(port); await sleep(50); } })();
    const code = await Promise.race([c.done, sleep(8000).then(() => 'still running')]);
    if (code === 'still running') c.kill();
    await watch;
    check(`refuses to start with ${a}`, code === 3 && !opened, `exit ${code}`);
  }));

  // Pretending to be one of the engine's own helpers must not open a browser.
  for (const type of ['renderer', 'nonsense']) {
    const port = ++n;
    const c = start([`--type=${type}`, `--remote-debugging-port=${port}`]);
    const code = await Promise.race([c.done, sleep(4000).then(() => 'still running')]);
    const opened = await portOpen(port);
    const window = code === 'still running' ? ps(`(Get-Process -Id ${c.pid}).MainWindowHandle`) : '0';
    if (code === 'still running') c.kill();
    check(`posing as an engine helper (${type}) opens nothing`, window === '0' && !opened, `exit ${code}`);
  }
  const dll = fs.readFileSync(path.join(path.dirname(exe), 'Veil.dll'));
  check('the test control channel is not in the finished app', !['VEIL_DATA', 'VEIL_TEST_DNS', 'VEIL_NETLOG', 'VEIL_TEST_SUGGEST', 'VEIL_TEST_UPDATE', 'unknown op'].some((m) => dll.includes(m)));

  // These settings would make the engine write its encryption keys or logs to a file.
  const keys = path.join(require('os').tmpdir(), `veil-keys-${process.pid}.txt`);
  const c = start([], { SSLKEYLOGFILE: keys, CHROME_LOG_FILE: `${keys}.log`, VEIL_DATA: path.join(require('os').tmpdir(), 'veil-nowhere') });
  await sleep(6000);
  check('starts normally', c.exitCode === null, c.exitCode === null ? '' : c.out);
  const sandbox = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'procs.ps1'), 'Veil.exe', String(c.pid)], { encoding: 'utf8' });
  check('page processes are sandboxed', / renderer : integrity 0x0 restricted/.test(sandbox) && !/NO-SANDBOX/.test(sandbox), sandbox.trim());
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
  check('encryption keys cannot be logged', !fs.existsSync(keys) && !fs.existsSync(`${keys}.log`));
  const temp = path.join(path.dirname(exe), '..', 'data', 'temp-rust');
  check('temporary folder empty after closing', fs.readdirSync(temp, { recursive: true }).length === 0);
  process.exit(failed ? 1 : 0);
})();

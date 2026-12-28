# Veil in Rust

The same browser as the current Veil, written in Rust around Chromium 158 (through CEF).

- Run it: `app\Veil.exe`. It keeps its own data in `rust\data`, apart from the current Veil.
- `src\`: window, tabs, commands and engine rules. `core\`: addresses, blocking, encryption. `ui\`: what you see.
- `src\driver.rs` is a test-only control channel. It is compiled only with `--features testing`; `test\lock.js` checks that the finished app does not contain it.

## Build (Git Bash)

    source env.sh
    cargo build --release && node scripts/dist.js release app
    cargo build --features testing && node scripts/dist.js debug test-app

## Check

    (cd core && cargo test)
    node test/run.js <tracking|network|dns|storage|window|suggest|update|restart|idle>
    node test/lock.js

Update blocklists: download new lists with the current Veil's `scripts/build-lists.js --update`, then
`(cd core && cargo run --release --bin lists -- D:/Veil/lists D:/Veil/rust/lists/engine.bin)` and build again.

## Known limits

- H.264 and AAC are missing from this engine, so many videos on news and social sites and most live streams do not play. YouTube uses formats that do work. Paid services such as Netflix do not play (no Widevine).
- Tracker sockets are blocked in pages, but not when a background worker opens them.
- Fingerprint changes do not reach background workers.
- The engine only gets security fixes when Veil is rebuilt with a newer CEF. There is no automatic update.
- Even while idle, Veil contacts Quad9 (encrypted DNS) and asks GitHub for the newest version number: when it opens, then daily, or hourly if a check fails. You can turn the GitHub check off under Protection. Nothing else is contacted: `node test/run.js idle` checks this from the engine's own network log, shortly after Veil opens.
- A proxy set by hand in Windows is used, but automatic proxy search is not, so a network that relies on it needs the proxy entered in Windows settings.
- Software already running on this computer with your permissions can still read the screen or memory in other ways. The lock stops the usual ways AI tools and bots take over a browser.

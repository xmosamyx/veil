# Veil

A private browser for Windows 10 and 11 (64-bit) that forgets everything when you close it.

- **Nothing kept:** tabs, cookies, history and site data stay in memory. Downloads are encrypted and erased when you close, unless you keep them.
- **Less tracking:** blocks trackers and ads, uses encrypted connections and encrypted DNS, and makes your computer harder to recognise.
- **No remote control:** refuses the switches that bots and AI agents use to take over a browser, and hides its window from screen capture.

## Start

Download the ZIP from Releases, extract all of it, and open `Veil.exe`. Windows may warn you, because Veil is not signed by a registered company.

## Search suggestions

Off until you turn them on under **Protection**. While on, what you type in the address bar goes to your chosen search engine as you type it, without cookies. Veil holds back pasted text, whole addresses, e-mail addresses and long codes. But it can send the start of an address or code while you are still typing it.

## Update notice

Veil asks GitHub for the newest version number when it opens and once a day after that (hourly if a check fails), and shows a notice if there is one. It never downloads or installs anything by itself. GitHub sees your IP address, but no cookies. Turn it off under **Protection**.

The check only works while this repository is public.

## Two versions in one app

Open **Protection** (the shield) and press **Switch** to change between them. Settings and bookmarks stay; the session is erased.

| | JavaScript | Rust |
|---|---|---|
| Engine | Chromium, through Electron | Chromium, through CEF |
| Videos | Nearly all | Many on news and social sites, and most live streams, do not play |
| Trackers in background workers | Blocked | Requests are blocked, but sockets are not |

`launcher` is the small `Veil.exe` that starts the chosen version. It opens the other one only after the first has ended and deleted its temporary files. Both keep settings and bookmarks in one encrypted file, `data/vault.bin`.

| Folder | What it holds |
|---|---|
| `launcher` | The starter that changes between the versions |
| `rust` | The Rust version, with its own README |
| `data` | Encrypted bookmarks and settings, plus temporary files while Veil is open |
| `src` | The JavaScript version |
| `lists` | Tracker blocklists (EasyList and EasyPrivacy) |
| `test` | Tests, run against the real browser |

## Commands

- `source rust/env.sh && node scripts/bundle.js`: build the app with both versions, and its ZIP, into `combined`. The Rust part needs the setup in `rust/README.md`
- `test/switch.ps1 -App <folder>`: check changing between the versions in a finished app
- `npm start`: run the JavaScript version from source
- `npm run lists`: download fresh blocklists
- `npm run package`: build only the JavaScript version into `app` (close Veil first)
- `npm run test:tracking`, `test:network`, `test:storage`, `test:window`, `test:suggest`, `test:update`, `test:restart`, `test:idle`, `test:lock`

## Updating the engine

Security fixes come from Electron. Run `npm install --save-dev --save-exact electron@latest`,
then `npm run lists`, `npm run package` and the tests.

## Known limits

- Websites still see your IP address, and sites you sign in to know who you are.
- A download is briefly unencrypted while it arrives, and is encrypted when it finishes.
  If Veil is killed part-way, the remains are deleted the next time it starts.
- Opening a download makes a decrypted copy, deleted when you erase or close. If another app
  still has it open, Windows blocks that; Veil warns you and deletes it at the next erase or start.
- Windows can move memory to its page file. Full-disk encryption covers that.
- Fingerprinting is reduced, not eliminated.
- A proxy is used only if it is set up in Windows when Veil opens, so restart Veil after setting one up. Automatic proxy
  search is not used otherwise, so a network that relies on it needs the proxy entered in Windows settings.
- Pop-up windows open as tabs, so some "sign in with..." windows will not work.
- Veil tells you about new versions but does not install them. Old engines have known security holes, so get new releases.

## Licence and privacy

Veil's own code is © 2026 xmosamyx, under the [Mozilla Public License 2.0](LICENSE). You may use, change and share it. If you share a changed version, you must also share your changes to Veil's files under the same licence. Parts made by others, including the blocklists in `lists` and `rust/lists`, keep their own licences: see [THIRD-PARTY.md](THIRD-PARTY.md).

For every other file here, this notice applies:

> This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

[PRIVACY.md](PRIVACY.md) explains what Veil sends, what it saves, and how to report a security problem.

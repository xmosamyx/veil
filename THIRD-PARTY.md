# Software and lists inside Veil

Veil's own code is under the Mozilla Public License 2.0. These parts were made by others and keep their own licences.

| Part | Used for | Licence |
|---|---|---|
| Electron and Chromium | Engine of the JavaScript version | MIT, BSD and others: see `js/LICENSE` and `js/LICENSES.chromium.html` |
| Chromium Embedded Framework (CEF) and Chromium | Engine of the Rust version | CEF is BSD: see `licenses/libraries.txt`. Chromium is BSD and others: see `rust/CREDITS.html` |
| Ghostery adblocker (`@ghostery/adblocker`) | Blocking in the JavaScript version | MPL-2.0. Source: https://github.com/ghostery/adblocker |
| Brave's `adblock` | Blocking in the Rust version | MPL-2.0. Source: https://github.com/brave/adblock-rust |
| EasyList and EasyPrivacy | Tracker and ad lists | By the EasyList authors: https://easylist.to. Offered under GPL-3.0 or CC BY-SA 3.0; Veil uses them under CC BY-SA 3.0: https://creativecommons.org/licenses/by-sa/3.0/. Converted to each blocker's own format, otherwise unchanged. The converted lists stay under that licence |

The licences of all other libraries are in `licenses/libraries.txt` in the download.
Veil is not made or endorsed by any of these projects.

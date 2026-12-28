VEIL
A private browser for Windows 10 and 11 (64-bit) that forgets everything when you close it.

START
Extract the whole ZIP to a folder you own, such as Documents. Then open Veil.exe.
Windows may say it protected your PC, because Veil is not signed by a registered company.
If you trust where you got it, choose "More info", then "Run anyway".

TWO VERSIONS IN ONE APP
Veil holds a JavaScript version and a Rust version. To change over, open Protection (the shield)
and press the Switch button. Your settings and bookmarks stay. Tabs, history and temporary
downloads are erased.
  JavaScript: plays nearly all videos. Used the first time you start Veil.
  Rust:       many videos on news and social sites, and most live streams, do not play.

SEARCH SUGGESTIONS
Off until you turn them on: open Protection and tick "Search suggestions". While on, what you type in
the address bar goes to your chosen search engine as you type it. Veil holds back pasted text, whole
addresses, e-mail addresses and long codes. But it can send the start of an address or code while you
are still typing it.

NEW VERSIONS
Veil asks GitHub for the newest version number when it opens and then daily, and tells you if there is
one. It never installs anything by itself. GitHub sees your IP address, but no cookies. You can turn
this off under Protection. To update, close Veil, unpack the new ZIP, and copy the "data" folder from
your old Veil folder into the new one.

PRIVACY
Veil has no accounts, ads or usage statistics. PRIVACY.txt explains what it sends and what it saves.

LICENCE
Veil is free to use, change and share under the Mozilla Public License 2.0: see LICENSE.txt. The source
code is at https://github.com/xmosamyx/veil. Parts made by others keep their own licences: see the
"licenses" folder.

REMOVE
Close Veil and delete its folder. Everything Veil saves is in the "data" folder inside it, except files
you kept and a few engine settings that the Rust version writes to the Windows registry, under
HKEY_CURRENT_USER\Software\Chromium. They do not name the sites you visited.

LIMITS
Websites still see your IP address; only a VPN or Tor hides that.
Veil uses a proxy only if one is set up in Windows when it opens, so restart Veil after setting one up.
Veil does not install updates itself. Get new releases, because old engines have known security holes.

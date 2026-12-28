# Privacy

This page describes the version of Veil for Windows that it came with. Last changed: 28 December 2026.

**In short:** Veil has no accounts, ads, usage statistics or crash reports. It sends nothing about you
to its maker. When you close it, your tabs, cookies, history and temporary downloads are gone.

## What leaves your computer

Everyone Veil connects to sees your IP address, as with any browser.

- **Websites you open**, and other companies those sites use, see what you do there. Veil blocks many
  trackers, but not all of them.
- **Your search engine** gets your searches. That is DuckDuckGo, unless you choose Startpage or Brave
  Search. If you turn on search suggestions, it also gets what you type, as you type it. Veil holds
  back pasted text and whole addresses, but it can send the start of an address while you are still
  typing it.
- **Quad9** gets the names of the sites you open, because Veil asks it where to find them. This is
  encrypted. If you turn off Encrypted DNS, Veil asks your own network instead, usually without
  encryption.
- **GitHub** is asked for Veil's newest version number when Veil opens and then daily, or hourly if
  that fails. You can turn this off under Protection. GitHub tells Veil's maker how often each version
  was downloaded, but not by whom.
- **Certificate companies:** if a site's security certificate is incomplete, Veil gets the missing
  part from the company that issued it. Neither that request nor the look-up of the company's address
  is encrypted.
- **Your network or internet provider** cannot read encrypted pages, but can often see which sites you
  connect to.
- **Proxies:** if a proxy is set up in Windows, Veil uses it, and it sees the names of the sites you
  open. Veil checks for one when it opens, so restart Veil after you set one up. With a proxy set up,
  Veil may also ask your network for one, if Windows is set to detect proxies automatically. Someone
  who controls the network could answer and see those names too.
- **Location services:** sites cannot use your camera, microphone or location unless you turn that
  protection off and then allow the site. If you allow location, Windows or an online service may work
  out where you are, for example from nearby Wi-Fi networks.

These services have privacy pages of their own:

- Quad9: https://quad9.net/privacy/policy/
- DuckDuckGo: https://duckduckgo.com/privacy
- Startpage: https://www.startpage.com/en/privacy-policy/
- Brave Search: https://search.brave.com/help/privacy-policy
- GitHub: https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement

## What stays on your computer

- **Bookmarks and settings** are saved, encrypted, in Veil's `data` folder. Windows guards the key for
  your account, so other programs you run could still get at them.
- **Temporary downloads** are encrypted too, except while they arrive and after you open one. Veil
  deletes them when you erase or close. After a crash or power cut, they can stay on the disk until you
  next open Veil. Recovery tools can sometimes bring back an unencrypted copy.
- **Files you keep** become normal files. Veil no longer encrypts or deletes them.
- **Engine files:** the `data` folder also holds the engine's own working files, and a note of which
  version you used last. The Rust version's engine writes a few settings to the Windows registry too,
  under `HKEY_CURRENT_USER\Software\Chromium`. None of this names the sites you visit.
- **Windows and other apps** keep records of their own that Veil cannot erase, such as the names of
  files you open or keep, crash reports, and parts of memory in the page file.

Deleting Veil's folder removes what Veil saved, except those registry settings and the files you kept.

## What Veil cannot do

It does not hide your IP address; only a VPN or Tor does. Sites you sign in to know who you are. It
makes your computer harder to recognise, not impossible. No independent security expert has checked
Veil yet.

## Security problems and questions

**Found a security problem?** Please do not post it in public. On Veil's GitHub page, open **Security**
and choose **Report a vulnerability**: https://github.com/xmosamyx/veil/security. Your report goes to
Veil's maker only. Only the newest version of Veil gets fixes.

**Other questions** are welcome at https://github.com/xmosamyx/veil/issues, where everyone can read them.

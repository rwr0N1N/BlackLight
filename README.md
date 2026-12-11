<p align="center">
  <img src="cpzd/blacklight-256.png" width="96" alt="BlackLight icon">
</p>

<h1 align="center">BlackLight for CardputerZero</h1>

<p align="center">
  <b>Your phone or PC as a companion for the M5Stack CardputerZero.</b><br>
  Store · live screen and keyboard · terminal · ESP32 flasher · chat · files. All in the browser, nothing to install.
</p>

<p align="center">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-8f6bff">
  <img alt="Version" src="https://img.shields.io/badge/version-0.7.1-c9ff5c?labelColor=0d0b14">
  <img alt="Platform" src="https://img.shields.io/badge/CardputerZero-arm64-8f6bff">
  <a href="https://ko-fi.com/rwr0n1n"><img alt="Ko-fi" src="https://img.shields.io/badge/Ko--fi-support-ff5c8a?logo=ko-fi&logoColor=white"></a>
</p>

Open BlackLight on the CPZ, scan the QR code (or type its short code on a PC), done.

<table>
  <tr>
    <td width="50%"><img src="screenshots/readme/01-store.png" alt="The CPZ app store, in your pocket"></td>
    <td width="50%"><img src="screenshots/readme/02-screen.png" alt="Remote screen and keyboard"></td>
  </tr>
  <tr>
    <td width="50%"><img src="screenshots/readme/06-terminal.png" alt="A real terminal in your browser"></td>
    <td width="50%"><img src="screenshots/readme/07-install-deb.png" alt="Install a .deb from your phone"></td>
  </tr>
  <tr>
    <td width="50%"><img src="screenshots/readme/08-record.png" alt="Record the CPZ screen"></td>
    <td width="50%"><img src="screenshots/readme/03-chat.png" alt="Chat with the community"></td>
  </tr>
  <tr>
    <td width="50%"><img src="screenshots/readme/04-dashboard.png" alt="Your CPZ at a glance"></td>
    <td width="50%"><img src="screenshots/readme/05-pair.png" alt="Pair by scanning the QR code"></td>
  </tr>
</table>

## Features
- **Store**: the official CardputerZero catalogue with screenshots, categories, search,
  *Trending* and *Most installed* (real download counts from GitHub), one-tap install and updates; you can also **install a .deb file** from your phone or PC, and
  BlackLight warns you before installing an app that needs a camera your CPZ doesn't have
- **Remote screen**: the CPZ screen live in the browser with sharp upscaling, sound from the
  CPZ speaker, and a full replica of the CPZ keyboard (Fn / Sym / Shift, double tap to lock).
  On a PC you can just type on your own keyboard. **Screenshots and video recording** can be saved
  on your phone or PC, on the CPZ, or both
  **Paste text** sends text or code from your phone to the CPZ, typed key by key at a speed you choose
- **Terminal**: a real shell on the CPZ, like SSH, with copyable output, a key row for Esc / Tab /
  Ctrl / arrows, and sessions that survive your phone going to sleep. **Off until you turn it on**
- **ESP32**: plug a Cardputer ADV or any other ESP32 into the CPZ over USB and flash it from your
  phone. It detects the chip, lets you browse the Launcher Hub firmware catalogue (search, filter by
  device, newest version first), downloads the firmware only when you ask (a named copy is kept in
  `~/Firmwares` on the CPZ), and flashes it with live progress. Optional full backup of the ESP32
  flash, kept only on the CPZ, which you can restore from the same tab. On a Cardputer ADV running the
  [Launcher](https://github.com/bmorcelli/Launcher) it can also **send firmware to the ADV's SD card
  over Wi-Fi** through the Launcher WebUI (asked only the first time; the login stays on the CPZ).
  Security tools are hidden unless you turn them on. Needs `esptool` on the CPZ (`sudo apt install esptool`)
- **Chat**: URC rooms and private messages in a Discord-style view, with `/msg`, `/r`, `/profile`
  and `/clear`. If URC isn't installed, the tab installs it for you (it also shows up in the CPZ
  menu as a standalone app)
- **Files**: upload and download files to and from the CPZ
- **Device**: battery, CPU, memory, storage, Wi-Fi networks, live logs, reboot and power off
- **9 languages** (English, Português PT/BR, Español, Français, Deutsch, Italiano, 中文, 日本語),
  picked from your phone or PC language; light and dark themes

## How it works
The CPZ runs `cpzd`, a small server written with the Python standard library only
(its own HTTP + WebSocket code). It serves the web app and talks to it over a WebSocket.
Everything stays on your local network and access needs the pairing code shown in the QR.
To connect a PC without scanning, `blacklight-url` (and the BlackLight screen on the CPZ) also shows a short code like `ABCD-EFGH`.

- The service runs as the CPZ user (uid 1000), **never as root**.
- Root is only needed to install or remove apps, change Wi-Fi and power off. For that
  BlackLight uses the system's normal `sudo` and, if it asks for a password, the browser
  asks you for it. The password is kept **in memory for 10 minutes** and never written to disk.
  The package adds no sudoers rules.
- The **terminal** gives full access to the CPZ as that same user, to anyone who has the pairing
  code. For that reason it is disabled by default; turn it on in *More > Terminal* (and off again
  there, which also closes the open sessions).
- Too many wrong pairing tokens from one address (10 in a minute) block that address for 2 minutes,
  and requests that come from another website are refused.
- The **short pairing code** is 8 characters, works once and expires after 10 minutes. Wrong guesses
  are limited per address, and 20 wrong guesses from anywhere delete the code. The long token still works.
- The ESP32 tab runs `esptool` as the CPZ user (the service has access to the serial port through the
  `dialout` group). Firmware files are fetched on demand from the catalogue and never mirrored.
- Apps from the store are checked against the SHA-256 published in the catalogue before installing.
- The remote keyboard writes key events straight into the CPZ keyboard device, so it
  works in every app, with or without a text box.

## Install
From the CardputerZero Store (search for **BlackLight** or code **BLKL**), or build it:

```bash
git clone https://github.com/rwr0N1N/blacklight && cd blacklight
packaging/build-deb.sh
sudo dpkg -i build/blacklight_*_arm64.deb
```

Then open **BlackLight** in the CPZ menu and scan the QR with your phone,
or run `blacklight-url` in a terminal to get the address and a QR code.
It also prints a short one-time code (like `ABCD-EFGH`, valid 10 minutes) that you can type on the pairing
screen of a PC or another phone, instead of the long token.

Depends on `python3 (>= 3.11)` and `python3-pil` (only for the QR screen on the LCD).

Tested on the stock CardputerZero image and on [Gh0st OS](https://github.com/therezor/CardPuterZeroOS) 0.7.0 (build c2a7c5d).

## Limitations
- The connection is plain HTTP on your local network, so don't expose BlackLight to the internet
  or forward its port. To use it away from home, use a VPN.
- Anyone who has the pairing code can use everything BlackLight offers, as the CPZ user. That includes
  installing a `.deb`, which runs as root while installing: only install files you trust.
- Video recording happens in your browser and needs the Screen tab to stay open; it is saved as WebM
  (MP4 on Safari), which a CPZ itself may be too slow to play smoothly.
- The remote screen can reach about 25 fps on home Wi-Fi in a worst-case test (the whole screen changing every frame, which doesn't compress). The CPZ itself can encode over 70 fps, so the limit is the network. Measured on one CPZ; your Wi-Fi may differ.
- *Paste text* types key by key, so very long pastes take a while; pick *Slow* if characters get lost.
- ESP32: flashing needs `esptool` and an ESP32 plugged into the CPZ over USB. Sending to the SD card works only with the Launcher's WebUI open on the ADV, on the same Wi-Fi as the CPZ. Always flash firmware you trust, and keep a backup of the flash first.

## Project layout
- `cpzd/` — server on the CPZ (`cpzd.py`, `httpd.py`), ESP32 flashing (`espflash.py`), short pairing code (`pairing.py`), root helper (`cpzd-helper`), LCD pairing screen
- `web/` — the web app (plain ES modules, no build step), served by `cpzd`; `web/vendor/` holds xterm.js (MIT) for the terminal
- `packaging/` — `build-deb.sh`, systemd unit, maintainer scripts, store icon
- `screenshots/` — store screenshots (320×170) and `screenshots/readme/` (1280×680, used here); `tools/make_store_shots.py` builds both (add `--hires` for the large ones)
- `app-builder.json` — store listing
- `CHANGELOG.md` — what changed in each version

## Develop without a CPZ
```bash
python3 cpzd/cpzd.py --dev --dev-registry registry.json --dev-pool path/to/packages/pool/main --port 8765
```
Open `http://localhost:8765/#t=dev`. Dev mode fakes the screen, apps, Wi-Fi, chat and stats.

## Translations
All texts live in `web/i18n/source.tsv` (one column per language, the key is the pt-PT text).
After editing run `python3 tools/build_i18n.py`. pt-BR is kept by hand in `web/i18n/pt-BR.json`.
Corrections from native speakers are very welcome.

## Support
BlackLight is free and open source. It is designed, tested and maintained by **rwr0n1n**
on real CardputerZero hardware, and built with the help of AI coding tools.
If it's useful to you, you can help cover hardware, hosting and AI costs:

[![ko-fi](https://img.shields.io/badge/Ko--fi-buy%20me%20a%20coffee-ff5c8a?logo=ko-fi&logoColor=white)](https://ko-fi.com/rwr0n1n)

A star on GitHub, bug reports and translations help just as much.

## Credits
- QR codes: [QR Code generator library](https://www.nayuki.io/page/qr-code-generator-library) by Project Nayuki (MIT), in `cpzd/qrcodegen.py`
- Terminal: [xterm.js](https://github.com/xtermjs/xterm.js) by the xterm.js authors (MIT), in `web/vendor/`
- Chat: [URC](https://github.com/rwr0N1N/urc-cpz), by rwr0n1n
- ESP32: firmware catalogue from [Launcher Hub](https://api.launcherhub.net) (based on M5Burner, M5Stack). The connection and flashing method follows [Launcher ESP Flasher](https://github.com/bmorcelli/LauncherESPFlasher) by bmorcelli (MIT)

## License
MIT © 2026 rwr0n1n

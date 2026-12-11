# Changelog

## 0.7.1

### New
- **Short pairing code.** Connecting a new browser (PC, another phone) no longer means typing the 24-character token. `blacklight-url` now also prints a short code like `ABCD-EFGH`, and the BlackLight screen on the CPZ shows it under the QR. Type it on the pairing screen of the new browser (upper or lower case, with or without the dash). The code works once and expires after 10 minutes, wrong attempts are limited, and the QR and the full address keep working as before.

## 0.7.0

### New
- **ESP32 tab** (More > ESP32 on the phone): flash an ESP32 plugged into the CPZ over USB, from your phone.
  - Finds the chip (ESP32-S3 over native USB included) and shows chip and flash size.
  - Browse the Launcher Hub firmware catalogue: search, filter by device (Cardputer ADV, Cardputer, T-Deck, …), sort, versions, author and GitHub link. By default only firmware compatible with the detected chip is listed.
  - **Cardputer ADV with the Launcher:** sends any catalogue firmware to the ADV's SD card over Wi-Fi through the Launcher's WebUI. The address and login are asked only the first time you use "Send via WebUI" (they stay on the CPZ).
  - Download (only when you ask) saves a named copy in `~/Firmwares` on the CPZ. Flash with live progress, and an optional full backup of the ESP32 flash that stays on the CPZ. Backups can be restored from the same tab. The page scrolls to the progress panel when a transfer or flash starts.
  - Firmware versions are listed newest first, so the default is the latest release.
  - Security tools are hidden unless you turn them on, and carry a reminder to use them only on your own or authorized networks and devices.
  - The catalogue is cached for a day; firmware files are fetched on demand and never mirrored.
  - Needs `esptool` on the CPZ (`sudo apt install esptool`). Firmware in "app" format also uses the bootloader files of the Launcher ESP Flasher app, if installed.

### Changed
- The Hub catalogue is dropped from RAM after 5 minutes without use (it stays on disk and is reloaded when you open the ESP32 tab), which frees several MB on the CPZ.
- Dialogs with many buttons now wrap on small screens.

### Fixed
- The pairing screen showed the command `cpzd-url`; the command is `blacklight-url` (#4, thanks @NekoSosu).

### Credits
- Catalogue: Launcher Hub (based on M5Burner, M5Stack). Connection and flashing method follow Launcher ESP Flasher by bmorcelli (MIT).

## 0.6.0

### Changed
- **Remote screen redesign:** screen and CPZ keyboard now sit together in one panel, with a single slim toolbar on top. Size and quality are one-tap buttons that change their label in place, and the frame rate is fixed at 30 fps (the 5/15/30 selector is gone).

### New
- **Install a .deb from your phone or PC** (Installed tab > Install .deb): the file is uploaded, checked with `dpkg-deb` (valid package, arm64 or all), and BlackLight shows its name, version, size and author before you confirm. It then installs through the same sudo step as store apps. Files are removed after install, or after one hour if you cancel. Packages that aren't menu apps show up in the Installed tab as "System package".
- **Screen recording** (Screen tab > Record): records the live screen in the browser as video (3x, sharp pixels, up to 10 minutes), with the CPZ sound if you turned it on.
- **Camera warning**: installing a store app that needs a camera on a CPZ with none now asks first ("Install anyway"), and the app page marks the camera as unavailable.
- **Choose where to save**: screenshots and recordings can go to this device, to the CPZ (`BlackLight` folder, visible in Files) or both. BlackLight asks each time unless you tick "Remember my choice" ("Change destination" appears after saving).
- **Uninstall .deb packages installed from BlackLight.** The trash button now also appears for packages you installed through *Install .deb*. The root helper keeps its own list of those packages (`/var/lib/blacklight/local-installed`), refuses essential packages and BlackLight itself, and refuses removals that would drag other packages along.
- **Visible progress for installs and removals.** A status pill at the top of the Installed list says what is being installed or removed (with a spinner), the trash button of that app greys out, the other action buttons are disabled while a job runs, and repeated clicks are ignored.

## 0.5.4

### Security
- Too many wrong pairing tokens from one address (10 in a minute) now block that address for 2 minutes. Each failed try is recorded in the black box.
- Requests that come from another website (browser `Origin` that doesn't match the CPZ address) are refused, on the API and on the WebSocket.

## 0.5.3

### New
- **Terminal** (More > Terminal): a real shell on the CPZ, running as the service user, like SSH. Copy, select and paste, a key row for Esc, Tab, Ctrl and arrows, adjustable text size, and sessions that survive the phone going to sleep (kept up to 15 minutes without a client). Off by default; enabling it asks for confirmation and is recorded in the black box. Bundles xterm.js (MIT).
- **Paste text** (Screen tab): paste text or code on the phone and BlackLight types it on the CPZ. Speed (slow, normal, fast), optional Enter at the end, progress and stop button. Keys with no CPZ equivalent are skipped and listed; accents are removed.
- **Chat commands**: `/help` popup (also the `/` button) with suggestions while typing, `/r`, `/clear`, plus the server commands `/msg` and `/profile`. Unknown commands are no longer sent to the room; start a message with `//` to send a leading `/`.
- Chat on phones: online count on each room chip and a button to change nick.

### Fixed
- The service stops within seconds (8 s limit and a forced exit) instead of holding up shutdown for up to 90 s.
- The Wi-Fi "signal" label was not translated (reported by pretired).

## 0.5.2

### Fixed
- Installing or updating apps while apt/dpkg is busy no longer fails with "Unable to acquire the dpkg frontend lock": BlackLight waits for the lock (reported by zealicio, #2).
- A slow client can no longer stall broadcasts to the other connected devices.

### New
- Black box: records what BlackLight was doing, plus battery voltage and power flags every 10 s, and whether the previous stop was clean, to help diagnose unexpected reboots (reported by DerkReckel, #1).
- Problem reports include the analysis of the previous stop and the black box tail.

## 0.5.1

### New
- **Report a problem** (Device page): builds a GitHub issue with a short anonymised system report (versions, memory, disk, battery, package system state and recent errors; no tokens, passwords, Wi-Fi names or IP addresses). A "Known issues" link is next to it.
- **Package system check** on the Device page, with a **Repair** button that finishes interrupted installs (`dpkg --configure -a` and `apt-get -f install`).

### Security
- The Wi-Fi password is no longer passed on the command line: it goes through a temporary file readable only by the service and is deleted right after, so `sudo` no longer logs it in the journal.

## 0.5.0
- First public release: store, remote screen with sound and keyboard, chat (URC), files and device page, in 9 languages.


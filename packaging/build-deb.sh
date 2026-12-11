#!/bin/bash
# Constrói o pacote .deb do BlackLight (corre no PC ou no próprio CPZ).
# Uso: packaging/build-deb.sh            -> build/blacklight_<versão>_arm64.deb
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(grep -oP '^VERSION = "\K[^"]+' "$ROOT/cpzd/cpzd.py")"
REV="${REV:-1}"
MAINTAINER="${MAINTAINER:-rwr0n1n <rwr0n1n@users.noreply.github.com>}"
APP=usr/share/APPLaunch/apps/blacklight
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

install -d "$STAGE/DEBIAN" "$STAGE/$APP" "$STAGE/usr/share/APPLaunch/bin" "$STAGE/usr/share/APPLaunch/applications" \
    "$STAGE/usr/share/APPLaunch/share/images" "$STAGE/usr/bin" "$STAGE/usr/lib/systemd/system"
install -m 644 "$ROOT/packaging/debian/blacklight.service" "$STAGE/usr/lib/systemd/system/blacklight.service"
cp -r "$ROOT/cpzd" "$ROOT/web" "$STAGE/$APP/"
find "$STAGE/$APP" -name __pycache__ -prune -exec rm -rf {} +
rm -f "$STAGE/$APP/cpzd/blacklight-256.png"
mv "$STAGE/$APP/cpzd/blacklight-48.png" "$STAGE/usr/share/APPLaunch/share/images/blacklight.png"
chmod 755 "$STAGE/$APP/cpzd/cpzd.py" "$STAGE/$APP/cpzd/cpzd-helper" "$STAGE/$APP/cpzd/blacklight-pair.py"

cat > "$STAGE/usr/share/APPLaunch/bin/blacklight" <<'W'
#!/bin/sh
# Ecrã de emparelhamento (QR) no LCD do CPZ
exec /usr/bin/python3 /usr/share/APPLaunch/apps/blacklight/cpzd/blacklight-pair.py --port "$(cat /etc/blacklight/port 2>/dev/null || echo 8780)"
W
cat > "$STAGE/usr/bin/blacklight-url" <<'W'
#!/bin/sh
# Mostra o QR e o endereço do BlackLight no terminal
exec /usr/bin/python3 /usr/share/APPLaunch/apps/blacklight/cpzd/cpzd.py --port "$(cat /etc/blacklight/port 2>/dev/null || echo 8780)" --print-url --qr
W
chmod 755 "$STAGE/usr/share/APPLaunch/bin/blacklight" "$STAGE/usr/bin/blacklight-url"
cat > "$STAGE/usr/share/APPLaunch/applications/blacklight.desktop" <<'W'
[Desktop Entry]
Name=BlackLight
Exec=/usr/share/APPLaunch/bin/blacklight
Terminal=false
Icon=share/images/blacklight.png
Type=Application
W

SIZE="$(du -sk "$STAGE" | cut -f1)"
cat > "$STAGE/DEBIAN/control" <<C
Package: blacklight
Version: $VERSION-$REV
Architecture: arm64
Maintainer: $MAINTAINER
Section: APPLaunch
Priority: optional
Installed-Size: $SIZE
Depends: python3 (>= 3.11), python3-pil, systemd
Description: BlackLight - phone and PC companion for CardputerZero
 App store with screenshots, search and categories, remote screen with
 the CPZ keyboard, files, logs, Wi-Fi and power, from any browser.
C
install -m 755 "$ROOT/packaging/debian/postinst" "$ROOT/packaging/debian/prerm" "$ROOT/packaging/debian/postrm" "$STAGE/DEBIAN/"

mkdir -p "$ROOT/build"
OUT="$ROOT/build/blacklight_${VERSION}-${REV}_arm64.deb"
dpkg-deb --root-owner-group -Zxz --build "$STAGE" "$OUT" >/dev/null
echo "$OUT"

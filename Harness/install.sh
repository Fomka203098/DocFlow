#!/bin/bash
set -eu
root="$(cd -- "$(dirname -- "$0")" && pwd -P)"
cd "$root"
if [ ! -x node_modules/electron/dist/electron ]; then
  npm ci --no-audit --no-fund
  node_modules/.bin/electron --version
fi
# Ubuntu can restrict unprivileged user namespaces for applications launched from the desktop.
# Prefer a system-installed Chromium helper with its original ownership and permissions.
helper=node_modules/electron/dist/chrome-sandbox
if [ -f "$helper" ] && [ ! -u "$helper" ] && [ ! -L "$helper" ] && [ ! -e "$helper.bundled" ]; then
  for system_helper in /usr/lib/chromium/chrome-sandbox /opt/google/chrome/chrome-sandbox; do
    if [ -x "$system_helper" ] && [ "$(stat -Lc '%u:%a' "$system_helper")" = 0:4755 ]; then
      mv "$helper" "$helper.bundled"
      ln -s "$system_helper" "$helper"
      break
    fi
  done
fi
apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p outputs "$apps"
cat > outputs/harness.desktop <<DESKTOP
[Desktop Entry]
Type=Application
Name=Fomka Harness
Comment=Локальные проекты и чаты с ИИ
Exec="$root/node_modules/electron/dist/electron" --class=Harness --name=Harness "$root"
Path=$root
Icon=$root/src/icon.png
Terminal=false
StartupWMClass=Harness
Categories=Development;
DESKTOP
chmod +x outputs/harness.desktop
install -m 755 outputs/harness.desktop "$apps/harness.desktop"
if command -v update-desktop-database >/dev/null; then update-desktop-database "$apps"; fi

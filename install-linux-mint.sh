#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"

echo "===================================================="
echo " Baan Krob PhotoBooth - Linux Mint Setup"
echo "===================================================="

chmod +x "$APP_DIR/start-booth.sh" "$APP_DIR/stop-booth.sh" "$APP_DIR/check-system.sh" "$APP_DIR/install-linux-mint.sh"

MISSING_APT=()
command -v node >/dev/null 2>&1 || MISSING_APT+=(nodejs npm)
command -v lp >/dev/null 2>&1 || MISSING_APT+=(cups system-config-printer)

HAS_BROWSER=0
for B in google-chrome chromium chromium-browser microsoft-edge brave-browser firefox; do
  if command -v "$B" >/dev/null 2>&1; then HAS_BROWSER=1; break; fi
done
if [ "$HAS_BROWSER" -eq 0 ]; then
  MISSING_APT+=(chromium)
fi

if [ "${#MISSING_APT[@]}" -gt 0 ]; then
  echo "[SETUP] System packages missing: ${MISSING_APT[*]}"
  echo "Run: sudo apt update && sudo apt install -y ${MISSING_APT[*]}"
  if command -v sudo >/dev/null 2>&1; then
    read -r -p "Install missing system packages with sudo now? [Y/n] " ANS || ANS="n"
    if [[ "${ANS:-Y}" =~ ^[Yy]$ ]]; then
      sudo apt update && sudo apt install -y "${MISSING_APT[@]}"
    fi
  fi
fi

if command -v usermod >/dev/null 2>&1 && [ -n "${USER:-}" ]; then
  echo "[TIP] Ensuring user '$USER' belongs to video & lpadmin groups (for webcam & CUPS printer)..."
  sudo usermod -aG video,lpadmin "$USER" >/dev/null 2>&1 || true
fi

if command -v npm >/dev/null 2>&1; then
  if [ ! -d "node_modules/express" ]; then
    echo "[SETUP] Installing npm packages..."
    npm install
  elif ! node -e "require('sharp')" >/dev/null 2>&1; then
    echo "[SETUP] Rebuilding native sharp binary for Linux..."
    npm rebuild sharp || npm install
  fi
fi

DESKTOP_DIR="${HOME}/Desktop"
mkdir -p "$DESKTOP_DIR"
cat > "${DESKTOP_DIR}/BaanKrob-PhotoBooth.desktop" <<EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=Baan Krob PhotoBooth
Comment=Start Baan Krob PhotoBooth Kiosk
Exec=${APP_DIR}/start-booth.sh
Path=${APP_DIR}
Icon=camera-photo
Terminal=false
Categories=Graphics;Photography;
EOF
chmod +x "${DESKTOP_DIR}/BaanKrob-PhotoBooth.desktop"

echo ""
echo "[OK] Created Desktop shortcut: ${DESKTOP_DIR}/BaanKrob-PhotoBooth.desktop"
echo "[CHECK] Running full preflight check..."
node scripts/preflight.js || true

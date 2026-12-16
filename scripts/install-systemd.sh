#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE_NAME="baan-krob-photobooth"
TARGET_USER="${SUDO_USER:-$USER}"
NODE_BIN="$(command -v node || echo /usr/bin/node)"

if [ ! -f "$APP_DIR/scripts/baan-krob-photobooth.service" ]; then
  echo "[ERROR] Template service file not found in $APP_DIR/scripts/"
  exit 1
fi

TMP_UNIT="$(mktemp)"
sed \
  -e "s|/opt/baan-krob-photobooth|${APP_DIR}|g" \
  -e "s|/usr/bin/node|${NODE_BIN}|g" \
  "$APP_DIR/scripts/baan-krob-photobooth.service" > "$TMP_UNIT"

if ! grep -q '^User=' "$TMP_UNIT"; then
  sed -i "/^\[Service\]/a User=${TARGET_USER}" "$TMP_UNIT"
fi

echo "[SYSTEMD] Installing ${SERVICE_NAME}.service for ${APP_DIR} (User=${TARGET_USER})..."
sudo cp "$TMP_UNIT" "/etc/systemd/system/${SERVICE_NAME}.service"
rm -f "$TMP_UNIT"
sudo systemctl daemon-reload
sudo systemctl enable "${SERVICE_NAME}"
sudo systemctl restart "${SERVICE_NAME}"

echo "[OK] Installed & started ${SERVICE_NAME}.service"
echo "     Check status: sudo systemctl status ${SERVICE_NAME}"
echo "     Follow logs : journalctl -u ${SERVICE_NAME} -f"

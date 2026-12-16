#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"

mkdir -p data/kiosk-profile

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js 18+ is required."
  exit 1
fi
NODE_MAJOR="$(node -e "console.log((process.versions.node||'0').split('.')[0])" 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "[ERROR] Node.js v${NODE_MAJOR} detected; Node.js 18+ LTS is required."
  echo "Run ./install-linux-mint.sh to install Node 20 LTS."
  exit 1
fi

if [ ! -d "node_modules/express" ]; then
  echo "[SETUP] Installing npm dependencies (first run)..."
  npm install
fi

if ! node -e "require('sharp')" >/dev/null 2>&1; then
  echo "[SETUP] Rebuilding native image module (sharp) for Linux..."
  npm rebuild sharp || npm install
fi

echo "[CHECK] Running system preflight..."
if ! node scripts/preflight.js --quick; then
  echo "[ERROR] Preflight check failed. Fix [MISSING] items above and try again."
  exit 1
fi

PB_PORT="$(node -e "try{console.log(JSON.parse(require('fs').readFileSync('config.json','utf8')).port||3000)}catch{console.log(3000)}")"
mkdir -p data

is_healthy() {
  node -e "fetch('http://127.0.0.1:${PB_PORT}/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
}

if ! is_healthy; then
  echo "[START] Launching Baan Krob PhotoBooth server on port ${PB_PORT}..."
  nohup node src/server.js > data/server.log 2>&1 &
  SERVER_PID=$!
  echo "$SERVER_PID" > data/server.pid

  READY=0
  for _ in $(seq 1 20); do
    if is_healthy; then
      READY=1
      break
    fi
    sleep 1
  done
  if [ "$READY" -ne 1 ]; then
    echo "[ERROR] Server failed to start. Check data/server.log"
    exit 1
  fi
else
  echo "[INFO] PhotoBooth server is already running on port ${PB_PORT}."
fi

KIOSK_URL="http://localhost:${PB_PORT}"
echo "[READY] Kiosk: ${KIOSK_URL} | Admin: ${KIOSK_URL}/admin"

for BROWSER in google-chrome chromium chromium-browser microsoft-edge brave-browser; do
  if command -v "$BROWSER" >/dev/null 2>&1; then
    echo "[KIOSK] Opening fullscreen Kiosk via ${BROWSER}..."
    nohup "$BROWSER" --kiosk "$KIOSK_URL" --no-first-run --noerrdialogs --disable-session-crashed-bubble --disable-infobars --autoplay-policy=no-user-gesture-required --disable-pinch --overscroll-history-navigation=0 --user-data-dir="${APP_DIR}/data/kiosk-profile" >/dev/null 2>&1 &
    exit 0
  fi
done

if command -v firefox >/dev/null 2>&1; then
  echo "[KIOSK] Opening Kiosk via Firefox..."
  nohup firefox --kiosk "$KIOSK_URL" >/dev/null 2>&1 &
  exit 0
fi

if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$KIOSK_URL" >/dev/null 2>&1 &
else
  echo "Open in browser: ${KIOSK_URL}"
fi

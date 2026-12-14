#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "=================================================="
echo "  บ้านกรอบ อาร์ต แอนด์ เฟรม — Photo Booth Launcher"
echo "=================================================="

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] ไม่พบ Node.js ในเครื่อง กรุณาติดตั้ง Node.js 18+"
  exit 1
fi

echo "[OK] พบ Node.js เวอร์ชัน $(node -v)"

if [ ! -d "node_modules" ]; then
  echo "[INFO] กำลังติดตั้งแพ็กเกจ Node.js (npm install)..."
  npm install
fi

shopt -s nullglob
FRAME_FILES=(data/frames/*.png)
shopt -u nullglob
if [ ${#FRAME_FILES[@]} -eq 0 ]; then
  echo "[INFO] กำลังสร้างกรอบรูปเริ่มต้นใน data/frames ..."
  node scripts/generate-starter-frames.js
fi

PORT="${PORT:-}"
if [ -z "$PORT" ]; then
  PORT="$(node -e "try{const c=require('./config.json');console.log(c.port||3000)}catch{console.log(3000)}")"
fi

SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    echo ""
    echo "[INFO] กำลังปิดเซิร์ฟเวอร์ (PID $SERVER_PID)..."
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

echo "[INFO] กำลังเริ่มเซิร์ฟเวอร์ Photo Booth บนพอร์ต $PORT ..."
node src/server.js &
SERVER_PID=$!

HEALTH_JSON=""
for _ in $(seq 1 30); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "[ERROR] เซิร์ฟเวอร์หยุดทำงานก่อนพร้อมใช้งาน"
    exit 1
  fi
  if HEALTH_JSON="$(node -e "fetch('http://localhost:${PORT}/api/health').then(r=>r.ok?r.text():Promise.reject()).then(t=>process.stdout.write(t)).catch(()=>process.exit(1))" 2>/dev/null)"; then
    break
  fi
  sleep 1
done

if [ -z "$HEALTH_JSON" ]; then
  echo "[ERROR] เซิร์ฟเวอร์ไม่ตอบสนองที่ http://localhost:${PORT}/api/health"
  exit 1
fi

ADMIN_LAN_URL="$(node -e "const d=JSON.parse(process.argv[1]);console.log('http://'+d.lanIp+':'+d.port+'/admin')" "$HEALTH_JSON")"

echo ""
echo "[READY] เซิร์ฟเวอร์พร้อมใช้งานแล้ว!"
echo "  - หน้าจอตู้ลูกค้า (Kiosk) : http://localhost:${PORT}"
echo "  - หน้าควบคุมพนักงาน (Admin): ${ADMIN_LAN_URL}"
echo ""

KIOSK_FLAGS=(
  "--kiosk"
  "http://localhost:${PORT}"
  "--autoplay-policy=no-user-gesture-required"
  "--disable-pinch"
  "--overscroll-history-navigation=0"
)

BROWSER_BIN=""
for candidate in google-chrome chromium-browser chromium; do
  if command -v "$candidate" >/dev/null 2>&1; then
    BROWSER_BIN="$candidate"
    break
  fi
done

if [ -n "$BROWSER_BIN" ]; then
  echo "[INFO] กำลังเปิดเบราว์เซอร์โหมด Kiosk: $BROWSER_BIN"
  "$BROWSER_BIN" "${KIOSK_FLAGS[@]}"
else
  echo "[WARN] ไม่พบ google-chrome / chromium-browser / chromium"
  echo "กรุณาเปิด http://localhost:${PORT} ด้วยเบราว์เซอร์ (กด Ctrl+C เพื่อหยุดเซิร์ฟเวอร์)"
  wait "$SERVER_PID"
fi

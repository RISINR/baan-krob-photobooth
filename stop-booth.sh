#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
echo "[STOP] Stopping Baan Krob PhotoBooth..."

if [ -f "data/server.pid" ]; then
  PID="$(cat data/server.pid || true)"
  if [ -n "$PID" ] && kill -0 "$PID" >/dev/null 2>&1; then
    kill "$PID" >/dev/null 2>&1 || true
    sleep 1
    kill -9 "$PID" >/dev/null 2>&1 || true
  fi
  rm -f data/server.pid
fi

pkill -f "node src/server.js" >/dev/null 2>&1 || true
echo "[OK] Server stopped."

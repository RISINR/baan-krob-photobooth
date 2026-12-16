#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[MISSING] Node.js is not installed!"
  echo "Install on Linux Mint / Ubuntu:"
  echo "  sudo apt update && sudo apt install -y nodejs npm"
  exit 1
fi

if [ ! -d "node_modules/express" ]; then
  echo "[INFO] Installing npm dependencies..."
  npm install
fi

node scripts/preflight.js || true
echo ""
read -r -p "Press Enter to close..." _ || true

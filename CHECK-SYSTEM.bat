@echo off
setlocal
cd /d "%~dp0"
title Baan Krob PhotoBooth - System Check

where node >nul 2>&1
if errorlevel 1 (
  echo [MISSING] Node.js is not installed!
  echo Install Node.js LTS from: https://nodejs.org
  echo Or run in PowerShell: winget install OpenJS.NodeJS.LTS
  pause
  exit /b 1
)

if not exist "node_modules\express" (
  echo [INFO] Installing dependencies first...
  call npm.cmd install
)

node scripts/preflight.js
echo.
pause

@echo off
setlocal
cd /d "%~dp0"
title Baan Krob PhotoBooth Watchdog

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js 18+ is required.
  pause
  exit /b 1
)

if not exist "node_modules\express" call npm.cmd install
node scripts\preflight.js --quick
if errorlevel 1 (
  echo [ERROR] Preflight failed. Fix issues above before launching watchdog.
  pause
  exit /b 1
)

echo [WATCHDOG] Launching Kiosk browser watcher once...
start "" /b node scripts\open-kiosk.js

:loop
echo [%DATE% %TIME%] [WATCHDOG] Starting Baan Krob PhotoBooth server...
node src\server.js
set "EC=%ERRORLEVEL%"
if "%EC%"=="0" (
  echo [%DATE% %TIME%] [WATCHDOG] Server exited cleanly ^(0^). Stopping watchdog.
  exit /b 0
)
echo [%DATE% %TIME%] [WATCHDOG] Server crashed with exit code %EC%. Restarting in 3 seconds...
timeout /t 3 /nobreak >nul
goto :loop

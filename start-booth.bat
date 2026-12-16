@echo off
setlocal
cd /d "%~dp0"
title Baan Krob PhotoBooth Launcher

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js is required but not found!
  echo Please install Node.js 18+ LTS from: https://nodejs.org
  echo Or open PowerShell and run: winget install OpenJS.NodeJS.LTS
  pause
  exit /b 1
)

if not exist "node_modules\express" (
  echo [SETUP] Installing dependencies ^(first time only^)...
  call npm.cmd install
  if errorlevel 1 (
    echo [ERROR] npm install failed. Check network connection or node installation.
    pause
    exit /b 1
  )
)

node -e "try{require('sharp')}catch(e){process.exit(1)}"
if errorlevel 1 (
  echo [SETUP] Rebuilding native image module ^(sharp^) for Windows...
  call npm.cmd rebuild sharp
)

echo [CHECK] Running quick system check...
node scripts/preflight.js --quick
if errorlevel 1 (
  echo.
  echo [ERROR] Preflight check failed. Fix [MISSING] items above and retry.
  pause
  exit /b 1
)

set "PB_PORT=3000"
if exist "config.json" (
  for /f "usebackq delims=" %%P in (`node -e "try{console.log(JSON.parse(require('fs').readFileSync('config.json','utf8')).port||3000)}catch{console.log(3000)}"`) do set "PB_PORT=%%P"
)

powershell -NoProfile -NonInteractive -Command "try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 http://127.0.0.1:%PB_PORT%/api/health; exit 0 } catch { exit 1 }"
if errorlevel 1 (
  echo [START] Starting PhotoBooth server on port %PB_PORT%...
  start "BaanKrobPhotoBoothServer" /min cmd /c "node src\server.js"
  set /a TRIES=0
  :wait_loop
  timeout /t 1 /nobreak >nul
  powershell -NoProfile -NonInteractive -Command "try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 http://127.0.0.1:%PB_PORT%/api/health; exit 0 } catch { exit 1 }"
  if errorlevel 1 (
    set /a TRIES+=1
    if %TRIES% lss 20 goto wait_loop
    echo [ERROR] Server did not respond within 20s on port %PB_PORT%.
    pause
    exit /b 1
  )
) else (
  echo [INFO] PhotoBooth server is already running on port %PB_PORT%.
)

set "KIOSK_URL=http://localhost:%PB_PORT%"
set "ADMIN_URL=http://localhost:%PB_PORT%/admin"
echo [READY] Kiosk: %KIOSK_URL%
echo [READY] Admin: %ADMIN_URL%

set "BROWSER_EXE="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "BROWSER_EXE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER_EXE if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "BROWSER_EXE=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER_EXE if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "BROWSER_EXE=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER_EXE if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "BROWSER_EXE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER_EXE if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "BROWSER_EXE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"

if defined BROWSER_EXE (
  echo [KIOSK] Opening fullscreen Kiosk browser...
  start "" "%BROWSER_EXE%" --kiosk "%KIOSK_URL%" --no-first-run --disable-pinch --overscroll-history-navigation=0
) else (
  echo [WARN] Chrome/Edge not found in default folder. Opening default browser...
  start "" "%KIOSK_URL%"
)

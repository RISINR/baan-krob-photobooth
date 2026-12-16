@echo off
setlocal
cd /d "%~dp0"
title Baan Krob PhotoBooth Launcher

where node >nul 2>&1
if errorlevel 1 goto :no_node

if not exist "node_modules\express" goto :install_deps
:after_deps

node -e "try{require('sharp')}catch(e){process.exit(1)}"
if errorlevel 1 goto :rebuild_sharp
:after_sharp

echo [CHECK] Running quick system check...
node scripts\preflight.js --quick
if errorlevel 1 goto :preflight_fail

node scripts\open-kiosk.js --check-running
if not errorlevel 1 goto :already_running

echo [START] Starting Baan Krob PhotoBooth server...
echo         (Full-screen Kiosk will open automatically in a moment)
start "" /b node scripts\open-kiosk.js
node src\server.js
echo.
echo [STOPPED] Server exited. Press any key to close...
pause
exit /b 0

:already_running
echo [INFO] PhotoBooth server is already running. Opening Kiosk...
node scripts\open-kiosk.js
echo [TIP] If you need to stop the running server, double-click STOP-BOOTH.bat
pause
exit /b 0

:install_deps
echo [SETUP] Installing dependencies ^(first time only^)...
call npm.cmd install
if errorlevel 1 goto :install_fail
goto :after_deps

:install_fail
echo [ERROR] npm install failed. Check network connection or Node.js setup.
pause
exit /b 1

:rebuild_sharp
echo [SETUP] Rebuilding native image module ^(sharp^) for Windows...
call npm.cmd rebuild sharp
if errorlevel 1 goto :install_fail
goto :after_sharp

:no_node
echo [ERROR] Node.js is required but not found!
echo Please install Node.js 18+ LTS from: https://nodejs.org
echo Or open PowerShell and run: winget install OpenJS.NodeJS.LTS
pause
exit /b 1

:preflight_fail
echo.
echo [ERROR] Preflight check failed. Fix [MISSING] items above and retry.
pause
exit /b 1

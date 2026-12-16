@echo off
setlocal
cd /d "%~dp0"
echo [STOP] Stopping Baan Krob PhotoBooth server...

if exist "data\server.pid" (
  for /f "usebackq delims=" %%P in ("data\server.pid") do (
    taskkill /PID %%P /T /F >nul 2>&1
  )
  del /q "data\server.pid" >nul 2>&1
)

taskkill /FI "WINDOWTITLE eq Baan Krob PhotoBooth Launcher*" /T /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq BaanKrobPhotoBoothServer*" /T /F >nul 2>&1
echo [OK] Stop command completed.
timeout /t 2 >nul

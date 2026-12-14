@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

cd /d "%~dp0"

echo ==================================================
echo   บ้านกรอบ อาร์ต แอนด์ เฟรม — Photo Booth Launcher
echo ==================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] ไม่พบ Node.js ในเครื่อง กรุณาติดตั้ง Node.js 18+ จาก https://nodejs.org
  pause
  exit /b 1
)

for /f "tokens=*" %%v in ('node -v') do set "NODE_VER=%%v"
echo [OK] พบ Node.js เวอร์ชัน %NODE_VER%

if not exist "node_modules" (
  echo [INFO] กำลังติดตั้งแพ็กเกจ Node.js ^(npm install^)...
  call npm install
  if errorlevel 1 (
    echo [ERROR] ติดตั้ง npm install ไม่สำเร็จ
    pause
    exit /b 1
  )
)

set "HAS_FRAMES=0"
if exist "data\frames\*.png" set "HAS_FRAMES=1"
if "%HAS_FRAMES%"=="0" (
  echo [INFO] กำลังสร้างกรอบรูปเริ่มต้นใน data\frames ...
  node scripts/generate-starter-frames.js
  if errorlevel 1 (
    echo [ERROR] สร้างกรอบรูปเริ่มต้นไม่สำเร็จ
    pause
    exit /b 1
  )
)

set "PORT=3000"
for /f "usebackq tokens=*" %%p in (`powershell -NoProfile -Command "if ($env:PORT) { $env:PORT } elseif (Test-Path 'config.json') { (Get-Content 'config.json' -Raw | ConvertFrom-Json).port } else { 3000 }"`) do (
  if not "%%p"=="" set "PORT=%%p"
)

echo [INFO] กำลังเริ่มเซิร์ฟเวอร์ Photo Booth บนพอร์ต %PORT% ...
start "BaanKrob PhotoBooth Server" /min cmd /c "node src/server.js"

set "READY=0"
for /l %%i in (1,1,30) do (
  if "!READY!"=="0" (
    powershell -NoProfile -Command "try { $r = Invoke-RestMethod -Uri 'http://localhost:%PORT%/api/health' -TimeoutSec 2; if ($r.ok) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
    if not errorlevel 1 (
      set "READY=1"
    ) else (
      timeout /t 1 /nobreak >nul
    )
  )
)

if "%READY%"=="0" (
  echo [ERROR] เซิร์ฟเวอร์ไม่ตอบสนองที่ http://localhost:%PORT%/api/health
  pause
  exit /b 1
)

for /f "usebackq tokens=*" %%a in (`powershell -NoProfile -Command "$r = Invoke-RestMethod -Uri 'http://localhost:%PORT%/api/health'; Write-Output ('http://' + $r.lanIp + ':' + $r.port + '/admin')"`) do (
  set "ADMIN_LAN_URL=%%a"
)

echo.
echo [READY] เซิร์ฟเวอร์พร้อมใช้งานแล้ว!
echo   - หน้าจอตู้ลูกค้า (Kiosk) : http://localhost:%PORT%
echo   - หน้าควบคุมพนักงาน (Admin): %ADMIN_LAN_URL%
echo.

set "BROWSER_EXE="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "BROWSER_EXE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER_EXE if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "BROWSER_EXE=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER_EXE if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "BROWSER_EXE=%LocalAppData%\Google\Chrome\Application\chrome.exe"

if not defined BROWSER_EXE (
  where chrome >nul 2>&1
  if not errorlevel 1 set "BROWSER_EXE=chrome"
)

if not defined BROWSER_EXE (
  if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "BROWSER_EXE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  if not defined BROWSER_EXE if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "BROWSER_EXE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
  if not defined BROWSER_EXE (
    where msedge >nul 2>&1
    if not errorlevel 1 set "BROWSER_EXE=msedge"
  )
)

if defined BROWSER_EXE (
  echo [INFO] กำลังเปิดเบราว์เซอร์โหมด Kiosk: "%BROWSER_EXE%"
  start "" "%BROWSER_EXE%" --kiosk "http://localhost:%PORT%" --autoplay-policy=no-user-gesture-required --disable-pinch --overscroll-history-navigation=0
) else (
  echo [WARN] ไม่พบ Google Chrome หรือ Microsoft Edge กรุณาเปิด http://localhost:%PORT% ด้วยตนเอง
)

echo.
echo กดปิดหน้าต่างนี้ได้เมื่อเปิดหน้าจอตู้เรียบร้อยแล้ว (หน้าต่าง Server จะทำงานต่อเนื่อง)
exit /b 0

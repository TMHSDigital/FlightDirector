@echo off
rem Double-click to start FlightDirector from this repo: builds it, then opens the app.
rem Needs Node.js 22.22.2, 24.15, or 26 and later, and pnpm on PATH. See README.md.
setlocal
cd /d "%~dp0"

where pnpm >nul 2>nul
if errorlevel 1 (
  echo pnpm was not found on PATH. Install Node.js 22.22.2, 24.15, or 26 and later, then run: corepack enable
  echo On Node 25 and later, run npm install -g corepack first.
  pause
  exit /b 1
)

rem Install on every start, not only when node_modules is missing: a pull can change
rem pnpm-lock.yaml (#438). When nothing changed, pnpm only checks and is done in a moment.
echo Checking dependencies...
call pnpm install --frozen-lockfile
if errorlevel 1 goto :failed

echo Building FlightDirector...
call pnpm build >"%TEMP%\flightdirector-build.log" 2>&1
if errorlevel 1 (
  type "%TEMP%\flightdirector-build.log"
  goto :failed
)

rem Run the built UI, not the Vite dev server, and never as plain Node.
set "FD_UI_URL="
set "ELECTRON_RUN_AS_NODE="
start "" "%~dp0apps\desktop\node_modules\electron\dist\electron.exe" "%~dp0apps\desktop"
exit /b 0

:failed
echo.
echo FlightDirector could not be built. See the errors above.
pause
exit /b 1

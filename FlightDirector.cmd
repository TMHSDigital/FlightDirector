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

rem Every time, not only when node_modules is missing: after a pull that changed pnpm-lock.yaml
rem the build must not run on the old dependencies. Quick when nothing changed.
echo Checking dependencies...
call pnpm install --frozen-lockfile
if errorlevel 1 goto :failed

echo Building FlightDirector...
call pnpm build >"%TEMP%\flightdirector-build.log" 2>&1
if errorlevel 1 (
  type "%TEMP%\flightdirector-build.log"
  goto :failed
)

rem Run the built UI, not the Vite dev server, never as plain Node, and with no dev flights.
rem FD_PROFILE is kept: it is how this build runs beside the installed app (docs/DEVELOPING.md).
set "FD_UI_URL="
set "FD_DEV_CWD="
set "ELECTRON_RUN_AS_NODE="
start "" "%~dp0apps\desktop\node_modules\electron\dist\electron.exe" "%~dp0apps\desktop"
exit /b 0

:failed
echo.
echo FlightDirector could not be built. See the errors above.
pause
exit /b 1

# Starts an isolated FlightDirector for the demo harness and prints the Electron process id.
# It has its own data folder (so it never touches %APPDATA%\FlightDirector or a running app), a
# DevTools port for the scripts that drive it, and the stand-in claude (scripts\demo\bin) first
# on PATH. This is the only place the stand-in is put on PATH.
# Run by the scripts in this folder (lib.mjs, startDemo) after `pnpm build`.
param(
  [Parameter(Mandatory = $true)][string]$DataDir,
  [Parameter(Mandatory = $true)][int]$Port
)
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$app = Join-Path $repo 'apps\desktop'
$electron = Join-Path $app 'node_modules\electron\dist\electron.exe'
# Electron downloads its binary the first time it is asked for, not at pnpm install, so a fresh
# clone (CI included) has none yet: fetch it with Electron's own installer.
if (-not (Test-Path $electron)) {
  $installer = Join-Path $app 'node_modules\electron\install.js'
  if (-not (Test-Path $installer)) { throw "Electron is not installed. Run pnpm install." }
  & node $installer
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $electron)) { throw "Could not download Electron." }
}
foreach ($built in (Join-Path $app 'dist\main.js'), (Join-Path $repo 'apps\ui\dist\index.html')) {
  if (-not (Test-Path $built)) { throw "$built is missing. Run pnpm build first." }
}

$env:PATH = "$(Join-Path $PSScriptRoot 'bin');$env:PATH"
# The stand-in keeps its transcripts here, in the demo's own data folder, so the board's token
# counts have something to read and the user's own Claude Code folder is never touched.
$env:CLAUDE_CONFIG_DIR = Join-Path $DataDir 'claude-config'
# Settings of a dev shell that would point the app at a dev server or another data folder.
foreach ($name in 'FD_UI_URL', 'FD_DEV_CWD', 'FD_PROFILE', 'ELECTRON_RUN_AS_NODE') {
  Remove-Item "Env:$name" -ErrorAction SilentlyContinue
}

$p = Start-Process -PassThru -FilePath $electron -ArgumentList @(
  "`"$app`"",
  "--user-data-dir=`"$DataDir`"",
  "--remote-debugging-port=$Port"
)
$p.Id

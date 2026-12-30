@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 22.12 or newer, then run this file again.
  pause
  exit /b 1
)
if not exist "node_modules\pyodide\package.json" (
  call npm.cmd ci
  if errorlevel 1 goto failed
)
if not exist "dist\Wirelude.html" (
  call npm.cmd run build
  if errorlevel 1 goto failed
)
node scripts/open.mjs
if errorlevel 1 goto failed
exit /b 0
:failed
echo Unable to start Wirelude. Check the error above.
pause
exit /b 1

@echo off
cd /d "%~dp0"
if not exist node_modules\ws (
  echo Installing WebSocket dependency...
  call npm install
)
start "Mushi Jinja Online" http://localhost:4173/online.html
npm start
pause

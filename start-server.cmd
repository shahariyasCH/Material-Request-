@echo off
rem Starts Material Requests for everyone on this Wi-Fi: http://<this PC's IP>:3000 and https://<this PC's IP>:3443
cd /d "%~dp0"
if not exist logs mkdir logs
rem Secure address for phones (GPS needs https): https://<this PC's IP>:3443 - started once, survives app updates.
if exist data\certs\server.crt (
  netstat -ano | findstr ":3443 " | findstr LISTENING >nul || start "Material Requests HTTPS" /min cmd /c "node scripts\https-proxy.mjs >> logs\https.log 2>&1"
)
npm start >> logs\server.log 2>&1

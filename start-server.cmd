@echo off
rem Starts Material Requests for everyone on this Wi-Fi: http://<this PC's IP>:3000
cd /d "%~dp0"
if not exist logs mkdir logs
npm start >> logs\server.log 2>&1

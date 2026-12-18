@echo off
rem Puts a new version live with only a few seconds' downtime.
rem 1. Build the new version next to the running one:   set NEXT_DIST_DIR=.next-build ^&^& npm run build
rem 2. Run this file: it stops the app, swaps in the new build (keeping the old one as .next-old) and starts it again.
cd /d "%~dp0"
if not exist .next-build ( echo No new build in .next-build - nothing to update. & exit /b 1 )
call "%~dp0stop-server.cmd"
if exist .next-old rmdir /s /q .next-old
if exist .next move .next .next-old >nul
move .next-build .next >nul
start "Material Requests" /min cmd /c ""%~dp0start-server.cmd""
echo Material Requests updated and starting.

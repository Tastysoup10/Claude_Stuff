@echo off
rem Starts Nova Browser. The first run installs what it needs, which takes a few minutes.
rem (No parentheses in the messages below: inside an if block, cmd reads them as the end of the block.)
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto nonode
if exist node_modules\electron\dist\electron.exe goto run
echo Installing Nova Browser for the first time... this downloads about 200 MB and takes a few minutes.
call npm install --no-audit --no-fund
node node_modules\electron\install.js
:run
start "" "node_modules\electron\dist\electron.exe" .
exit /b

:nonode
echo Nova Browser needs Node.js. Install it from https://nodejs.org, then double-click this file again.
pause

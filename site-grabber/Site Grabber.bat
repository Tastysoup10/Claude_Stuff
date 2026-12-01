@echo off
rem Opens Site Grabber in your browser. Keep this window open while you use it; close it to quit.
rem (No brackets in messages below: inside an if block, cmd would read them as the end of the block.)
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto nonode
if exist node_modules\puppeteer-core goto run
echo Installing what Site Grabber needs - only the first time...
call npm install --no-audit --no-fund
:run
node gui.mjs
pause
exit /b

:nonode
echo Site Grabber needs Node.js. Install it from https://nodejs.org, then double-click this file again.
pause

@echo off
rem Starts the RNDS-Stream Windows server. Close this window (or press Ctrl+C) to stop it.
cd /d "%~dp0"
".venv\Scripts\python.exe" server.py %*
pause

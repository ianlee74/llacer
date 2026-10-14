@echo off
rem Starts llacer (llacer serve + the web app) and redeploys it as the code changes.
rem See scripts/start.ts. Options pass through, e.g. "Start llacer.cmd" --no-pull --port 4900
title llacer
cd /d "%~dp0"
node scripts/start.ts %*
if errorlevel 1 pause

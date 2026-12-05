@echo off
REM Portside - double-click to launch (installs and builds on first run)
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 22.13+ is required: https://nodejs.org & pause & exit /b 1)
node scripts\launch.js %*
if errorlevel 1 pause

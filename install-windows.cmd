@echo off
rem Installs Claude Desktop Accounts for the current Windows user (needs Node.js 18+).
setlocal
where node >nul 2>nul
if errorlevel 1 (
  echo Can cai Node.js 18 tro len truoc: https://nodejs.org
  pause
  exit /b 1
)
node "%~dp0app\server.js" install
if errorlevel 1 pause

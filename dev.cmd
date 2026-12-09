@echo off
title YT Digest dev
cd /d "%~dp0"
rem Only one dev session can run at a time: close a leftover one (its web server and app window) first.
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*ytdigest\node_modules*' -or $_.ExecutablePath -like '*ytdigest\src-tauri\target\debug\ytdigest.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
npm run tauri dev

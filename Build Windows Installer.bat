@echo off
rem Builds SayScript-Pro-Plus-Setup.exe (Electron). Needs internet. Run once.
cd /d "%~dp0"
where npm >nul 2>nul
if not errorlevel 1 goto build
echo Node.js is not installed. Installing it with winget...
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
echo.
echo Node.js was installed. Close this window and run this file again.
pause
exit /b 1

:build
echo [1/2] Installing components (this takes a few minutes)...
call npm install
if errorlevel 1 goto failed
echo [2/2] Building the installer...
call npm run dist
if errorlevel 1 goto failed
echo.
echo DONE. Your installer is in the "dist" folder: SayScript-Pro-Plus-Setup.exe
explorer dist
pause
exit /b 0

:failed
echo.
echo Something went wrong. Scroll up to see the error.
pause
exit /b 1

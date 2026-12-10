@echo off
setlocal
cd /d "%~dp0"

set PORT=8123
set "DL=%USERPROFILE%\Downloads"
if "%USERPROFILE%"=="" set "DL=%~dp0Downloads"

echo ============================================================
echo   --------- HK (WMS-Barcode) - Barcode Generator
echo ============================================================
echo.

where node >nul 2>nul
if errorlevel 1 goto NONODE

rem Create the download folder if it does not exist yet.
rem Normally this is the Windows Downloads folder of the signed-in
rem user (%USERPROFILE%\Downloads). If that is not available we fall
rem back to a Downloads folder next to this file.
if not exist "%DL%" mkdir "%DL%" 2>nul
if exist "%DL%" goto READY
set "DL=%~dp0Downloads"
mkdir "%DL%" 2>nul

:READY
echo Starting local server on port %PORT% ...
echo.
echo   Barcode files will be saved directly to:
echo     %DL%
echo   (The folder is created automatically if missing.)
echo   No "Save As" dialog will appear.
echo.
echo   The browser will open automatically in a few seconds.
echo   To stop: press Ctrl+C, or just close this window.
echo.

start "" /min cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:%PORT%/Huh-BarCode.html"

node "tools\serve.cjs" %PORT% --download-dir "%DL%"

echo.
echo Server stopped.
pause
exit /b 0

:NONODE
echo [ERROR] Node.js not found on this computer.
echo.
echo This launcher needs Node.js so that barcode files can be
echo written straight into the Downloads folder without any
echo "Save As" dialog.
echo.
echo Please install Node.js (free) from:
echo     https://nodejs.org/
echo.
echo Then double-click this file again.
echo.
echo Alternative: you can still use the tool by opening
echo     Huh-BarCode.html
echo directly, but then the browser decides where files go.
echo.
pause
exit /b 1

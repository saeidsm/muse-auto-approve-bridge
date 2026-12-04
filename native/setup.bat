@echo off
setlocal
title Muse Review - Native Messaging setup

rem Double-click this once. It registers the helper that lets the extension
rem start and stop the local bridge from its own settings page.

set "HERE=%~dp0"

where python >nul 2>nul
if %ERRORLEVEL%==0 (
    python "%HERE%install_native.py" %*
    goto done
)

where py >nul 2>nul
if %ERRORLEVEL%==0 (
    py -3 "%HERE%install_native.py" %*
    goto done
)

echo.
echo Python was not found on PATH.
echo Install Python 3.9+ from https://www.python.org/downloads/windows/
echo and tick "Add python.exe to PATH" during setup, then run this again.
echo.

:done
echo.
pause

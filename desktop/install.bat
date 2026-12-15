@echo off
cd /d "%~dp0"
set "PY="
where py >nul 2>nul && py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
if not defined PY where python >nul 2>nul && python -c "import sys" >nul 2>nul && set "PY=python"
if not defined PY (
  echo SpineWall needs Python 3.10 or newer. Opening the download page...
  start "" https://www.python.org/downloads/
  echo Install it ^(tick "Add python.exe to PATH"^), then double-click install.bat again.
  pause
  exit /b 1
)
%PY% tools\install.py %*

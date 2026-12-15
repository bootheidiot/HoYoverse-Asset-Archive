@echo off
rem Builds dist\SpineWall\SpineWall.exe (a folder you can zip up or put in Program Files), with the extension's icon (icon.ico, refreshed by sync_engine.py).
rem Installs everything it needs first (requirements-build.txt), so just double-click it. Needs Python 3.10+ (python.org, tick "Add python.exe to PATH").
rem It builds inside its own clean virtual environment (.venv-build), so other Python packages installed on this PC can't end up in the exe or in its license list.
cd /d "%~dp0"
set "PY="
where py >nul 2>nul && py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
if not defined PY where python >nul 2>nul && python -c "import sys" >nul 2>nul && set "PY=python"
if not defined PY (
  echo SpineWall needs Python 3.10 or newer. Opening the download page...
  start "" https://www.python.org/downloads/
  echo Install it ^(tick "Add python.exe to PATH"^), then run build_exe.bat again.
  pause
  exit /b 1
)
if not exist ".venv-build\Scripts\python.exe" (
  echo Creating a clean build environment...
  %PY% -m venv .venv-build || exit /b 1
)
set "BPY=.venv-build\Scripts\python.exe"
echo Installing build requirements...
"%BPY%" -m pip install --disable-pip-version-check -r requirements-build.txt || exit /b 1
"%BPY%" tools\sync_engine.py || exit /b 1
rem SpineWall uses the WebView2 backend only: keep the Qt bindings (and numpy) out of the exe even if they get installed
"%BPY%" -m PyInstaller --noconfirm --clean --noconsole --icon icon.ico --name SpineWall --add-data "player;player" --add-data "manager;manager" --collect-all webview --exclude-module PyQt5 --exclude-module PyQt6 --exclude-module PySide2 --exclude-module PySide6 --exclude-module qtpy --exclude-module numpy run_spinewall.py || exit /b 1
rem licences that must travel with the build: the third-party notices (incl. the Spine Runtimes License) and the Python packages' own texts
copy /y "..\THIRD_PARTY_NOTICES.md" "dist\SpineWall\THIRD_PARTY_NOTICES.md" >nul
"%BPY%" -m piplicenses --from=mixed --format=plain-vertical --with-license-file --no-license-path --ignore-packages pyinstaller pyinstaller-hooks-contrib altgraph pefile pywin32-ctypes pip-licenses prettytable wcwidth setuptools packaging pip --output-file "dist\SpineWall\THIRD_PARTY_PYTHON_LICENSES.txt" || echo WARNING: could not write THIRD_PARTY_PYTHON_LICENSES.txt: add it by hand before you distribute the build.
echo.
echo Done: dist\SpineWall\SpineWall.exe

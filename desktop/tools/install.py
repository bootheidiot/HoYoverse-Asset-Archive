"""Per-user install of SpineWall (no admin rights): dependencies, the spinewall:// link and browser launch host Spine Studio uses to start the app, and a first launch.
Keep this folder where it is afterwards: Windows is told to start SpineWall from here."""
from __future__ import annotations
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent


def main() -> int:
    print(f"Installing SpineWall from {HERE}\nusing Python {sys.version.split()[0]} ({sys.executable})\n")
    if sys.version_info < (3, 10):
        print("SpineWall needs Python 3.10 or newer: https://www.python.org/downloads/")
        return 1
    low = str(HERE).lower()
    if any(x in low for x in ("\\temp\\", "\\downloads\\", "\\appdata\\local\\temp")):
        print("Note: this folder looks temporary (Downloads / Temp). Move it somewhere permanent first (e.g. C:\\Users\\you\\SpineWall-app) and run install.bat again.\n")
    try:
        subprocess.check_call([sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "-r", str(HERE / "requirements.txt")])
    except subprocess.CalledProcessError:
        print("\nInstalling the requirements failed (see above).")
        return 1
    sys.path.insert(0, str(HERE))
    from spinewall import autostart, nativehost, protocol
    protocol.register()
    print("\nRegistered the spinewall:// link (Spine Studio can now start SpineWall).")
    ids = [a.split("=", 1)[1] for a in sys.argv[1:] if a.startswith("--extension-id=")] + [b for a, b in zip(sys.argv[1:], sys.argv[2:]) if a == "--extension-id"]
    allowed = nativehost.register(ids)
    print(f"Registered the browser launch host for {len(allowed)} extension ID(s): Studio can start SpineWall with no 'Open app?' prompt.\n"
          "If your copy of the extension has a different ID (chrome://extensions, Developer mode), run install.bat --extension-id <that ID>.")
    if input("Start SpineWall when Windows starts? [Y/n] ").strip().lower() in ("", "y", "yes"):
        autostart.set_enabled(True)
        print("Will start with Windows (change it in the SpineWall window).")
    exe = Path(sys.executable)
    pyw = exe.with_name("pythonw.exe")
    flags = (0x00000008 | 0x00000200) if sys.platform == "win32" else 0        # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    subprocess.Popen([str(pyw if pyw.exists() else exe), str(HERE / "run_spinewall.py")], cwd=str(HERE), creationflags=flags, close_fds=True)
    print("\nSpineWall is starting: look for its icon in the tray. In Spine Studio, click “Export to desktop app”.")
    return 0


if __name__ == "__main__":
    code = main()
    if sys.platform == "win32" and not os.environ.get("SPINEWALL_NO_PAUSE"):
        input("\nPress Enter to close this window.")
    sys.exit(code)

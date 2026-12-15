"""The spinewall:// link: lets Spine Studio start the app (Roblox-style). Registered per user (HKCU), no admin rights.
Re-registered on every start so a moved install keeps working."""
from __future__ import annotations
import sys

from . import launcher

SCHEME = "spinewall"
KEY = "Software\\Classes\\" + SCHEME
CMD_KEY = KEY + "\\shell\\open\\command"


def is_registered() -> bool:
    if sys.platform != "win32":
        return False
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, CMD_KEY) as k:
            return winreg.QueryValueEx(k, "")[0] == launcher.command('--uri "%1"')
    except OSError:
        return False


def register() -> None:
    if sys.platform != "win32":
        return
    import winreg
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, KEY) as k:
        winreg.SetValueEx(k, "", 0, winreg.REG_SZ, "URL:SpineWall")
        winreg.SetValueEx(k, "URL Protocol", 0, winreg.REG_SZ, "")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, CMD_KEY) as k:
        winreg.SetValueEx(k, "", 0, winreg.REG_SZ, launcher.command('--uri "%1"'))


def unregister() -> None:
    if sys.platform != "win32":
        return
    import winreg
    for sub in ("\\shell\\open\\command", "\\shell\\open", "\\shell", ""):
        try:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, KEY + sub)
        except OSError:
            pass


def action(uri: str) -> str:
    """spinewall://start -> "start", spinewall://open/ -> "open" (anything else -> "start": launching the app is always harmless)."""
    rest = uri.split("://", 1)[-1].strip("/").split("?")[0].split("/")[0].lower()
    return rest if rest in ("start", "open") else "start"

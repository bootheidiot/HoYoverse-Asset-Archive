"""Browser native messaging: lets Spine Studio (the Web Archiver extension) start SpineWall without the browser's "Open <app>?" prompt.

Chrome / Edge / Brave start the registered host (`run_spinewall.py --native-host`, wrapped in a small .bat), send it one JSON message and read one back:
    {"cmd": "ping"}   -> {"ok": true, "app": "spinewall-native", "version": 1}
    {"cmd": "start"}  -> {"ok": true, "started": true}      (SpineWall is launched detached; a copy that is already running just ignores it)
Only the extension IDs listed in the host manifest's allowed_origins may talk to it (the browser enforces that). Registered per user (HKCU), no admin rights.
This module must stay standard-library only and quick to import: the host process runs it with none of SpineWall's dependencies loaded."""
from __future__ import annotations
import base64
import hashlib
import json
import os
import struct
import subprocess
import sys
from pathlib import Path

from . import launcher, paths

HOST_NAME = "com.webarchiver.spinewall"
VERSION = 1
# The ID the extension gets from the "key" in extension/manifest.json (every copy of it, unpacked or packed as a .crx with the matching private key, has this ID).
# Hard-coded because a built SpineWall.exe has no extension/ folder to read it from. If you ever change the key, change this too (a test checks they match).
# Another ID can still be allowed with: install.bat --extension-id <id>
DEFAULT_IDS = ("kgcogiibnbongccnlhfmbafefjpmkfmk",)
# per-user registry locations of the Chromium family: HKCU\<key>\<HOST_NAME> = path of the manifest
REG_BASES = (
    r"Software\Google\Chrome\NativeMessagingHosts",
    r"Software\Chromium\NativeMessagingHosts",
    r"Software\Microsoft\Edge\NativeMessagingHosts",
    r"Software\BraveSoftware\Brave-Browser\NativeMessagingHosts",
)
MAX_MESSAGE = 1024 * 1024


def host_dir() -> Path:
    return paths.data_root() / "native"


def manifest_path() -> Path:
    return host_dir() / (HOST_NAME + ".json")


def bat_path() -> Path:
    return host_dir() / "spinewall_host.bat"


# ------------------------------------------------------------------ extension IDs
def id_from_key(key_b64: str) -> str:
    """A manifest "key" (base64 of the public key) -> the extension ID Chrome derives from it (first 128 bits of SHA-256, hex digits shown as a-p)."""
    digest = hashlib.sha256(base64.b64decode(key_b64)).digest()[:16]
    return "".join(chr(ord("a") + (b >> 4)) + chr(ord("a") + (b & 15)) for b in digest)


def _valid_id(x: str) -> bool:
    return len(x) == 32 and all("a" <= c <= "p" for c in x)


def _sibling_manifest_id() -> str | None:
    try:
        m = json.loads((paths.app_root().parent / "extension" / "manifest.json").read_text(encoding="utf-8"))
        return id_from_key(m["key"]) if m.get("key") else None
    except Exception:
        return None


def _existing_ids() -> list[str]:
    try:
        o = json.loads(manifest_path().read_text(encoding="utf-8")).get("allowed_origins", [])
        return [x[len("chrome-extension://"):].strip("/") for x in o if isinstance(x, str) and x.startswith("chrome-extension://")]
    except Exception:
        return []


def extension_ids(extra=()) -> list[str]:
    """Everything allowed so far (so a later start of the app never forgets an ID you passed once) + the defaults + the manifest's key + extras."""
    out: list[str] = []
    for x in [*_existing_ids(), *DEFAULT_IDS, _sibling_manifest_id(), *extra]:
        if x and _valid_id(x) and x not in out:
            out.append(x)
    return out


# ------------------------------------------------------------------ registering
def host_path() -> Path:
    """What the browser runs. A built SpineWall.exe is run directly (a .bat would return before a windowed exe finishes, and the browser would think the host died; the
    exe recognises the origin argument the browser adds). From source it is the .bat, which runs python.exe so there is a real stdin/stdout."""
    return Path(sys.executable) if getattr(sys, "frozen", False) else bat_path()


def _manifest(ids: list[str]) -> dict:
    return {"name": HOST_NAME, "description": "Starts the SpineWall desktop app for the Web Archiver extension", "path": str(host_path()), "type": "stdio",
            "allowed_origins": [f"chrome-extension://{i}/" for i in ids]}


def is_registered() -> bool:
    if sys.platform != "win32":
        return False
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, REG_BASES[0] + "\\" + HOST_NAME) as k:
            return Path(winreg.QueryValueEx(k, "")[0]) == manifest_path() and manifest_path().exists()
    except OSError:
        return False


def register(extra_ids=()) -> list[str]:
    """Write the host manifest + .bat (rewritten on every start so a moved install keeps working) and point each browser at it. Returns the allowed IDs."""
    ids = extension_ids(extra_ids)
    host_dir().mkdir(parents=True, exist_ok=True)
    bat_path().write_text("@echo off\r\n" + launcher.command("--native-host", console=True) + "\r\n", encoding="utf-8")
    manifest_path().write_text(json.dumps(_manifest(ids), indent=2), encoding="utf-8")
    if sys.platform == "win32":
        import winreg
        for base in REG_BASES:
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, base + "\\" + HOST_NAME) as k:
                winreg.SetValueEx(k, "", 0, winreg.REG_SZ, str(manifest_path()))
    return ids


def unregister() -> None:
    if sys.platform == "win32":
        import winreg
        for base in REG_BASES:
            try:
                winreg.DeleteKey(winreg.HKEY_CURRENT_USER, base + "\\" + HOST_NAME)
            except OSError:
                pass
    for f in (manifest_path(), bat_path()):
        try:
            f.unlink()
        except OSError:
            pass


# ------------------------------------------------------------------ the host itself
def read_message(stream):
    """One native-messaging frame (4-byte little-endian length + UTF-8 JSON) or None at end of input."""
    head = stream.read(4)
    if len(head) < 4:
        return None
    (n,) = struct.unpack("<I", head)
    if n > MAX_MESSAGE:
        raise ValueError("message too large")
    body = stream.read(n)
    if len(body) < n:
        return None
    return json.loads(body.decode("utf-8"))


def write_message(stream, obj) -> None:
    data = json.dumps(obj, separators=(",", ":")).encode("utf-8")
    stream.write(struct.pack("<I", len(data)) + data)
    stream.flush()


def start_app() -> None:
    """Launch SpineWall detached from the browser (a copy that is already running just hands focus to itself and exits, see __main__)."""
    args = launcher.argv(["--uri", "spinewall://start"])
    flags = 0
    if sys.platform == "win32":
        flags = 0x00000008 | 0x00000200        # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        try:                                    # leave the browser's job object if it lets us, so closing the host never takes the app with it
            subprocess.Popen(args, creationflags=flags | 0x01000000, close_fds=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return
        except OSError:
            pass
    subprocess.Popen(args, creationflags=flags, close_fds=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def handle(msg) -> dict:
    cmd = msg.get("cmd") if isinstance(msg, dict) else None
    if cmd == "ping":
        return {"ok": True, "app": "spinewall-native", "version": VERSION}
    if cmd == "start":
        try:
            start_app()
        except Exception as e:
            return {"ok": False, "error": f"could not start SpineWall: {e}"}
        return {"ok": True, "started": True}
    return {"ok": False, "error": "unknown command"}


def _std_streams():
    """stdin/stdout as binary streams. A windowed (PyInstaller --noconsole) exe has sys.stdin = None, so take the inherited Windows handles directly."""
    if sys.stdin is not None and sys.stdout is not None:
        return sys.stdin.buffer, sys.stdout.buffer
    import ctypes
    import msvcrt
    k32 = ctypes.windll.kernel32
    k32.GetStdHandle.restype = ctypes.c_void_p
    fds = [msvcrt.open_osfhandle(k32.GetStdHandle(h), os.O_BINARY) for h in (-10, -11)]
    return os.fdopen(fds[0], "rb", closefd=False), os.fdopen(fds[1], "wb", closefd=False)


def run() -> int:
    fin, fout = _std_streams()
    while True:
        try:
            msg = read_message(fin)
        except Exception:
            return 1
        if msg is None:
            return 0
        write_message(fout, handle(msg))

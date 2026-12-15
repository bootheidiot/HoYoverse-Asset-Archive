"""Where things live. Everything the user touches is under ~/SpineWall (override with SPINEWALL_HOME)."""
from __future__ import annotations
import os
import sys
from pathlib import Path


def app_root() -> Path:
    """Folder holding player/ and manager/ (the PyInstaller bundle when frozen)."""
    base = getattr(sys, "_MEIPASS", None)
    return Path(base) if base else Path(__file__).resolve().parent.parent


def data_root() -> Path:
    env = os.environ.get("SPINEWALL_HOME")
    return Path(env) if env else Path.home() / "SpineWall"


def default_library_dir() -> Path:
    return data_root() / "library"


def library_dir(custom: str | None = None) -> Path:
    """The folder .spinewall files live in: --library / SPINEWALL_LIBRARY wins, then the folder chosen in the settings, then ~/SpineWall/library."""
    env = os.environ.get("SPINEWALL_LIBRARY")
    if env:
        return Path(env)
    return Path(custom).expanduser() if custom else default_library_dir()


def program_dir() -> Path:
    """The folder the program lives in: next to SpineWall.exe when frozen, otherwise the desktop/ folder."""
    return Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else app_root()


def default_download_dir() -> Path:
    """Where fetched archive wallpapers go unless the person picks a folder: next to the program."""
    return program_dir() / "Downloaded Wallpapers"


def fallback_download_dir() -> Path:     # used only when the program's own folder is read-only (e.g. installed under Program Files)
    return data_root() / "Downloaded Wallpapers"


def cache_dir() -> Path:     # unpacked packages and thumbnails (safe to delete)
    return data_root() / ".cache"


def settings_file() -> Path:
    return data_root() / "settings.json"


def log_file() -> Path:
    return data_root() / "spinewall.log"


def ensure_dirs() -> None:
    for d in (data_root(), cache_dir()):          # the library folder is created by Library (it may be somewhere the person chose)
        d.mkdir(parents=True, exist_ok=True)

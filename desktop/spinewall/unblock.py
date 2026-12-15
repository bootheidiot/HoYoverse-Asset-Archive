"""Windows tags every file extracted from a downloaded zip with a "Zone.Identifier" stream ("Mark of the Web", i.e. "this came from the internet").
.NET Framework refuses to load a DLL carrying that mark, and SpineWall's web view (pythonnet -> Python.Runtime.dll) is one, so a build extracted with Explorer's
"Extract All" would die at start-up with "Failed to resolve Python.Runtime.Loader.Initialize". We remove the mark from our own files before anything loads.
Standard library only; does nothing off Windows or when running from source."""
from __future__ import annotations
import os
import sys
from pathlib import Path


def unblock_own_files(root: Path | None = None) -> int:
    """Delete the Zone.Identifier stream of every file under the app's folder. Returns how many marks were removed."""
    if sys.platform != "win32" or not (getattr(sys, "frozen", False) or root):
        return 0
    base = Path(root) if root else Path(sys.executable).resolve().parent
    n = 0
    for dirpath, _dirs, files in os.walk(base):
        for f in files:
            try:
                os.remove(os.path.join(dirpath, f) + ":Zone.Identifier")
                n += 1
            except OSError:           # no mark on this file (the usual case), or not an NTFS volume
                pass
    return n

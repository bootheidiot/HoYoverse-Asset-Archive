"""How Windows starts SpineWall (Run key, spinewall:// links): the exe when frozen, otherwise pythonw + the launcher script by absolute path
(a bare `-m spinewall` only works from one particular working directory, which autostart and protocol launches don't have)."""
from __future__ import annotations
import sys

from . import paths


def command(args: str = "", console: bool = False) -> str:
    """console=True keeps python.exe (the browser's native-messaging host needs real stdin/stdout; pythonw has none)."""
    if getattr(sys, "frozen", False):
        base = f'"{sys.executable}"'
    else:
        py = sys.executable
        if not console and py.lower().endswith("python.exe"):
            py = py[: -len("python.exe")] + "pythonw.exe"      # no console window
        base = f'"{py}" "{paths.app_root() / "run_spinewall.py"}"'
    return f"{base} {args}".strip()


def argv(args: list[str] | None = None) -> list[str]:
    """The same launch as command(), as an argument list (for subprocess.Popen without a shell)."""
    if getattr(sys, "frozen", False):
        base = [sys.executable]
    else:
        py = sys.executable
        if py.lower().endswith("python.exe"):
            py = py[: -len("python.exe")] + "pythonw.exe"
        base = [py, str(paths.app_root() / "run_spinewall.py")]
    return base + list(args or [])

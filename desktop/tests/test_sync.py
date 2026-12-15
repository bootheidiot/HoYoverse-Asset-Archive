import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_player_uses_the_extensions_renderer():
    """The player must run byte-identical engine code to Studio (skipped when the extension folder isn't next to desktop/)."""
    if not (ROOT.parent / "extension" / "engine.js").exists():
        return
    r = subprocess.run([sys.executable, str(ROOT / "tools" / "sync_engine.py"), "--check"], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout

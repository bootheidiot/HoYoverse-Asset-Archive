import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_install_script_steps_in_order(monkeypatch, tmp_path):
    """No real pip / registry here: check it installs requirements, registers the link, then starts the app detached."""
    sys.path.insert(0, str(ROOT / "tools"))
    import install
    calls = []
    monkeypatch.setattr(install.subprocess, "check_call", lambda cmd, **k: calls.append(("pip", cmd)))
    monkeypatch.setattr(install.subprocess, "Popen", lambda cmd, **k: calls.append(("start", cmd)))
    import spinewall.protocol as protocol, spinewall.autostart as autostart, spinewall.nativehost as nativehost
    monkeypatch.setattr(protocol, "register", lambda: calls.append(("register",)))
    monkeypatch.setattr(nativehost, "register", lambda ids=(): calls.append(("native",)) or ["a" * 32])
    monkeypatch.setattr(autostart, "set_enabled", lambda on: calls.append(("autostart", on)))
    monkeypatch.setattr("builtins.input", lambda *a: "y")
    assert install.main() == 0
    assert [c[0] for c in calls] == ["pip", "register", "native", "autostart", "start"]
    assert calls[0][1][1:4] == ["-m", "pip", "install"] and str(calls[4][1][-1]).endswith("run_spinewall.py")

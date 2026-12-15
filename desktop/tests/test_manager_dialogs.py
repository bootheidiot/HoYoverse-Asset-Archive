"""The manager asks and warns with its own in-page dialogs (the browser's confirm()/alert() are headed "127.0.0.1:<port> says" and can't be changed)."""
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
MANAGER = HERE / "manager" / "index.html"
SHARED = HERE.parent / "dialog.js"            # the extension's copy (Studio uses it directly)


def test_manager_uses_no_native_dialogs():
    src = MANAGER.read_text(encoding="utf-8")
    code = re.sub(r"//[^\n]*", "", src)         # comments may mention them
    assert not re.search(r"(?<![\w.$])(confirm|alert|prompt)\s*\(", code)


def test_manager_carries_the_same_dialog_code_as_studio():
    if not SHARED.exists():
        return                                   # installed without the extension next to it: nothing to compare with
    assert SHARED.read_text(encoding="utf-8").rstrip("\n") in MANAGER.read_text(encoding="utf-8")

"""Copy the renderer files from the Spine Studio extension into player/ so the desktop player runs the *same* code Studio does.
Run after changing anything in the extension's engine.js / fx.js / layout.js / timeline.js / particles.js.   --check: only report differences.
Also keeps the app's icon the same as the extension's: manager/icon.png (tray + manager) is copied from the extension's icons/icon-128.png, and icon.ico (the exe's icon,
used by build_exe.bat) is rebuilt from the extension's icons when Pillow is installed."""
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
EXT = HERE.parent / "extension"        # the extension is the sibling folder of desktop/
FILES = ["engine.js", "fx.js", "layout.js", "timeline.js", "particles.js", "lib/spine-webgl.min.js"]
PAIRS = [(f, "player/" + f) for f in FILES] + [("icons/icon-128.png", "manager/icon.png")]      # (file in the extension, its copy in desktop/)


def make_ico() -> None:
    """desktop/icon.ico from the extension's icon PNGs (16, 32, 48, 128): the icon of SpineWall.exe."""
    try:
        from PIL import Image
    except ImportError:
        print("Pillow isn't installed: keeping the existing icon.ico.")
        return
    base = Image.open(EXT / "icons" / "icon-128.png").convert("RGBA")
    base.save(HERE / "icon.ico", format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128)])
    print("rebuilt icon.ico from the extension's icon")


def main() -> int:
    check = "--check" in sys.argv
    if not (EXT / "engine.js").exists():
        print("The extension folder isn't next to desktop/; nothing to sync (using the copies already in player/).")
        return 0
    bad = 0
    for f, dest in PAIRS:
        src, dst = EXT / f, HERE / dest
        same = dst.exists() and src.read_bytes() == dst.read_bytes()
        if not same:
            bad += 1
            print(("differs: " if check else "updated: ") + dest)
            if not check:
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(src, dst)
    if not bad:
        print("player/ and the icon already match the extension.")
    if not check:
        make_ico()
    return 1 if (check and bad) else 0


if __name__ == "__main__":
    sys.exit(main())

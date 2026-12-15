from __future__ import annotations
import argparse
import logging
import logging.handlers
import os
import sys


def main() -> int:
    if any(x.startswith("chrome-extension://") for x in sys.argv[1:]):     # the browser starts a native-messaging host with the caller's origin as an argument (a manifest can't carry flags)
        from . import nativehost
        return nativehost.run()
    ap = argparse.ArgumentParser(prog="spinewall", description="Play Spine Studio live-wallpaper packages on the desktop.")
    ap.add_argument("--tray", action="store_true", help="start quietly in the tray (used by 'start with Windows')")
    ap.add_argument("--windowed", action="store_true", help="show the wallpaper in an ordinary window instead of behind the desktop icons (also works off Windows)")
    ap.add_argument("--embed", choices=["auto", "workerw", "progman", "window"], help="how to attach to the desktop (default auto; if the wallpaper doesn't show, try workerw, progman or window)")
    ap.add_argument("--library", help="use this folder as the library (default ~/SpineWall/library)")
    ap.add_argument("--debug", action="store_true", help="WebView dev tools + verbose log")
    ap.add_argument("--probe", action="store_true", help="log frame-pacing stats every 5 s to ~/SpineWall/probe.csv")
    ap.add_argument("--probe-gpu", action="store_true", help="with --probe: also log NVIDIA GPU load via nvidia-smi (off by default; polling the driver can cause tiny hitches itself)")
    ap.add_argument("--lean-gl", action="store_true", help="experimental: create the wallpaper's WebGL context without frame preservation, MSAA and depth/stencil buffers (less GPU work per frame; same frame rate)")
    ap.add_argument("--gpu-priority", choices=["normal", "above", "high", "realtime"], help="experimental: ask Windows to give the wallpaper's WebView2 processes this GPU scheduling priority (realtime needs administrator); the log says whether it was accepted")
    ap.add_argument("--uri", help="a spinewall:// link (how Spine Studio starts the app)")
    ap.add_argument("--native-host", action="store_true", help="run as the browser's native-messaging host (started by Chrome/Edge for Spine Studio, not by hand)")
    ap.add_argument("--extension-id", action="append", default=[], help="with --register: also allow this Web Archiver extension ID to start SpineWall (repeatable)")
    ap.add_argument("--register", action="store_true", help="register the spinewall:// link and exit")
    ap.add_argument("--unregister", action="store_true", help="remove the spinewall:// link and the start-with-Windows entry, then exit")
    a = ap.parse_args()
    if a.native_host:                                          # before anything heavy: this runs on every "Export to desktop app" click
        from . import nativehost
        return nativehost.run()
    try:
        from . import unblock
        unblock.unblock_own_files()                            # a build extracted from a downloaded zip is marked "from the internet", which stops .NET loading its DLLs
    except Exception:
        pass
    if a.library:
        os.environ["SPINEWALL_LIBRARY"] = a.library

    missing = []
    for mod, pkg in (("webview", "pywebview"), ("pystray", "pystray"), ("PIL", "Pillow")):
        try:
            __import__(mod)
        except ImportError:
            missing.append(pkg)
    if missing:
        msg = (f"SpineWall is missing: {', '.join(missing)}\n\nInstall them for THIS Python (the one running SpineWall):\n"
               f'    "{sys.executable}" -m pip install -r requirements.txt\n\n'
               "(Plain `pip install` may belong to a different Python install.)")
        print(msg, file=sys.stderr)
        try:
            import ctypes
            ctypes.windll.user32.MessageBoxW(0, msg, "SpineWall", 0x10)       # visible even under pythonw / the exe
        except Exception:
            pass
        return 1

    from . import paths, winwall
    paths.ensure_dirs()
    handlers = [logging.handlers.RotatingFileHandler(paths.log_file(), maxBytes=512_000, backupCount=2, encoding="utf-8")]
    if sys.stderr:
        handlers.append(logging.StreamHandler())
    logging.basicConfig(level=logging.DEBUG if a.debug else logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s", handlers=handlers)

    from . import autostart, protocol
    if a.register or a.unregister:
        from . import nativehost
        if a.unregister:
            protocol.unregister(); nativehost.unregister(); autostart.set_enabled(False)
        else:
            protocol.register(); nativehost.register(a.extension_id)
        print("spinewall:// link and browser launch host " + ("removed" if a.unregister else "registered"))
        return 0
    if not winwall.single_instance():
        if not a.uri or protocol.action(a.uri) == "open":
            (paths.data_root() / ".show_manager").touch()      # the running copy opens its window
        return 0
    try:
        protocol.register()                                    # so Spine Studio can start us next time
    except Exception:
        logging.getLogger("spinewall").exception("could not register the spinewall:// link")
    try:
        from . import nativehost
        nativehost.register()                                  # so Studio can start us with no browser prompt (keeps any extension IDs registered earlier)
    except Exception:
        logging.getLogger("spinewall").exception("could not register the browser launch host")
    winwall.set_dpi_aware()
    # WebView2 must keep rendering when it believes it is covered (the wallpaper is always "behind" something) and must not throttle timers/rAF
    os.environ.setdefault("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", " ".join([
        "--disable-features=CalculateNativeWinOcclusion", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
        "--disable-background-timer-throttling", "--autoplay-policy=no-user-gesture-required", "--ignore-gpu-blocklist"]))
    from .app import App
    App(windowed=a.windowed, tray=not a.windowed, debug=a.debug, embed=a.embed, probe=a.probe or a.probe_gpu, probe_gpu=a.probe_gpu, lean_gl=a.lean_gl, gpu_priority=a.gpu_priority).run()
    return 0


if __name__ == "__main__":
    sys.exit(main())

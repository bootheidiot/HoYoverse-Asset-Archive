"""SpineWall: one wallpaper window per monitor (each a WebView2 page running player/), the tray icon, the manager window and the housekeeping threads."""
from __future__ import annotations
import copy
import logging
import os
import shutil
import threading
import time
import urllib.parse
from pathlib import Path

from . import __version__, autostart, paths, winwall
from .archive import ACCOUNT_URL, Archive, ArchiveError, Fetcher
from .library import Library, LibraryError, _read_manifest, slug
from .server import DISCOVERY_PORTS, ApiError, Server
from .settings import Settings
from .videos import VIDEO_EXTS, VideoError, VideoLibrary, is_video

log = logging.getLogger("spinewall")

PLAYBACK_KEYS = ("fps_cap", "render_scale", "fit")        # fps_cap belongs to the monitor; render_scale and fit to the wallpaper on that monitor
GPU_SETTING = ("off", "above", "high")
FOLDER_LIMIT = 2000          # most videos taken from one dropped folder (a safety net against dropping a whole drive)


def clean_setting(key: str, value):
    """Validate / normalise a setting value (raises ValueError for nonsense)."""
    if key == "fps_cap":
        return max(0, min(240, int(value)))
    if key == "render_scale":
        return max(0.25, min(2.0, float(value)))
    if key == "fit":
        if value not in ("fill", "fit", "stretch"):
            raise ValueError("bad fit")
        return value
    if key in ("pause_fullscreen", "pause_battery", "autostart", "intro_after_signin"):
        return bool(value)
    if key == "embed":
        if value not in ("auto", "workerw", "progman", "window"):
            raise ValueError("bad embed mode")
        return value
    if key == "gpu_priority":
        if value not in GPU_SETTING:
            raise ValueError("bad GPU priority")
        return value
    return value


class Screen:
    """The wallpaper window on one monitor."""

    def __init__(self, name: str, title: str, wid: str):
        self.name, self.title, self.wid = name, title, wid
        self.win = None
        self.hwnd = 0
        self.geom: tuple | None = None          # where the window was last placed: (x, y, w, h)
        self.status = "starting"
        self.auto_paused = False
        self.applied_pause: bool | None = None
        self.gen = 0                            # bumped on every page load, so an older _watch_ready gives up
        self.held = False                       # the page was loaded with its intro on hold (see App._hold_loop)


class App:
    def __init__(self, windowed: bool = False, tray: bool = True, debug: bool = False, embed: str | None = None, probe: bool = False, probe_gpu: bool = False, lean_gl: bool = False, gpu_priority: str | None = None):
        paths.ensure_dirs()
        self.windowed, self.use_tray, self.debug = windowed, tray, debug
        self.probe, self.probe_gpu, self.lean_gl = probe, probe_gpu, lean_gl
        self._prio_cli, self._prio_done, self._prio_level, self._prio_next = gpu_priority, {}, None, 0.0     # --gpu-priority wins over the setting
        self.settings = Settings(paths.settings_file())
        if embed:
            self.settings.data["embed"] = embed
        self.lib = Library(self.library_path(), paths.cache_dir())
        self.videos = VideoLibrary(self.settings)       # video wallpapers: paths to files that stay where they are
        self.archive = Archive()                        # the HoYoverse Asset Archive: idle (no thread, no request) until the person opens its tab
        self.fetcher = Fetcher(self.archive, self.download_path, self.import_downloaded)
        self._dl_default: Path | None = None
        self.incoming: list[dict] = []                  # files dropped on the window / picked with Import, waiting for the person to name them
        self._in_lock = threading.Lock()
        self._drop_bound = False
        root = paths.app_root()
        self.pending: dict[str, dict] = {}          # browsers waiting for the person to approve them: origin -> {client, event, allow}
        self._pend_lock = threading.Lock()
        self.server = Server({"player": root / "player", "manager": root / "manager", "pkg": paths.cache_dir() / "pkg", "thumb": paths.cache_dir() / "thumb"},
                             api=StudioApi(self), ports=DISCOVERY_PORTS, media=self.videos.path_for).start()
        if not self.server.discoverable:
            log.warning("none of the usual ports %s-%s was free: Spine Studio won't find the app automatically (use Import instead)", DISCOVERY_PORTS[0], DISCOVERY_PORTS[-1])
        self.screens: dict[str, Screen] = {}        # monitor name -> its wallpaper window (only monitors that are showing something)
        self.mgr_win = self.icon = None
        self.user_paused = False
        self._gui = False                           # windows are only created once run() has started the GUI (so tests and the API can change settings without any)
        self._sync_lock = threading.RLock()
        self._refresh_lock, self._refresh_pending = threading.Lock(), False
        self._quit = threading.Event()
        self._mon_sig = None
        self.tray_ok = False
        self._migrate_screens()
        self._migrate_fps()
        self._migrate_monitor_ids()

    def _migrate_monitor_ids(self) -> None:
        """Older versions saved everything per monitor under Windows' "DISPLAYn" name, which is handed out in detection order: switching on a TV could renumber the other
        monitors and move their wallpapers. Now settings are saved under the monitor's hardware id (winwall.monitors()["name"]). Convert the old keys, once, using the monitors
        connected right now ("DISPLAYn" is only meaningful for those); keys of monitors that aren't connected can't be told apart any more and are left alone."""
        s = self.settings
        if s.get("monitor_ids"):
            return
        mapping = {m["device"]: m["name"] for m in winwall.monitors() if m.get("device") and m["device"] != m["name"]}
        if mapping:
            def conv(table: dict) -> dict:
                out = {k: v for k, v in table.items() if k not in mapping}          # keys that are already hardware ids (or belong to monitors that aren't here) stay
                for k, v in table.items():
                    if k in mapping:
                        out.setdefault(mapping[k], v)                                # never overwrite a hardware-id entry that already exists
                return out
            s.set("screens", conv(copy.deepcopy(s.get("screens") or {})))
            wall = copy.deepcopy(s.get("wall") or {})
            for cfg in wall.values():
                if isinstance(cfg, dict) and isinstance(cfg.get("monitors"), dict):
                    cfg["monitors"] = conv(cfg["monitors"])
            s.set("wall", wall)
            if s.get("selected_monitor") in mapping:
                s.set("selected_monitor", mapping[s.get("selected_monitor")])
        s.set("monitor_ids", True)

    def _migrate_screens(self) -> None:
        """Older versions had one wallpaper ("current") on one monitor ("monitor"): carry it over to the per-monitor settings, once."""
        s = self.settings
        scr, dirty = copy.deepcopy(s.get("screens") or {}), False
        for cfg in scr.values():
            if "enabled" in cfg:                        # the per-monitor on/off switch is gone: a monitor that was switched off now just has no wallpaper
                if cfg.pop("enabled") is False:
                    cfg["wallpaper"] = None
                dirty = True
        if dirty:
            s.set("screens", scr)
        if scr or not s.get("current"):
            return
        mon = winwall.pick_monitor(s.get("monitor"))
        s.set("screens", {mon["name"]: {"wallpaper": s.get("current")}})
        s.set("selected_monitor", mon["name"])
        s.set("current", None)

    def _migrate_fps(self) -> None:
        """The frame rate used to be saved with the wallpaper: give each monitor the one it is playing at now, then drop the old values."""
        s = self.settings
        walls = copy.deepcopy(s.get("wall") or {})
        if not any("fps_cap" in w for w in walls.values()):
            return
        for name, cfg in (s.get("screens") or {}).items():
            old = (walls.get(cfg.get("wallpaper")) or {}).get("fps_cap")
            if old is not None and "fps_cap" not in cfg:
                self._set_screen(name, fps_cap=old)
        for w in walls.values():
            w.pop("fps_cap", None)
        s.set("wall", walls)

    # ------------------------------------------------------------------ library folder
    def library_path(self) -> Path:
        return paths.library_dir(self.settings.get("library_dir"))

    def library_locked(self) -> bool:
        return bool(os.environ.get("SPINEWALL_LIBRARY"))

    def change_library(self, path: str | None, move: bool = True) -> dict:
        """Use `path` (None = the default) as the library folder, optionally moving the wallpapers across. Returns {"moved": n, "skipped": n}."""
        if self.library_locked():
            raise ValueError("The library folder is fixed by --library / SPINEWALL_LIBRARY.")
        new, old = (Path(path).expanduser() if path else paths.default_library_dir()), self.lib.dir
        try:
            if new.resolve() == old.resolve():
                return {"moved": 0, "skipped": 0}
            new.mkdir(parents=True, exist_ok=True)
            t = new / ".spinewall-write-test"
            t.write_text("x")
            t.unlink()
        except OSError as e:
            raise ValueError(f"Can't use that folder: {e.strerror or e}") from e
        moved = skipped = 0
        if move:
            for f in sorted(old.glob("*.spinewall")):
                dest = new / f.name
                if dest.exists():
                    skipped += 1                        # never overwrite what is already there
                    continue
                try:
                    shutil.move(str(f), str(dest))
                    moved += 1
                except OSError:
                    skipped += 1
                    log.exception("could not move %s", f)
        self.settings.set("library_dir", None if new == paths.default_library_dir() else str(new))
        with self._sync_lock:
            self.lib = Library(new, paths.cache_dir())
        self._prune_missing()                           # a wallpaper left behind in the old folder is no longer on any monitor
        self.sync()
        self.refresh_tray()
        return {"moved": moved, "skipped": skipped}

    # ------------------------------------------------------------------ downloads folder (wallpapers fetched from the archive)
    @staticmethod
    def _writable(d: Path) -> bool:
        try:
            d.mkdir(parents=True, exist_ok=True)
            t = d / ".spinewall-write-test"
            t.write_text("x")
            t.unlink()
            return True
        except OSError:
            return False

    @staticmethod
    def _can_create_in(d: Path) -> bool:
        """Could `d` be created and written to? Tried with a throw-away file in its nearest existing folder, so asking never leaves an empty folder behind."""
        import tempfile
        base = d
        while not base.is_dir() and base != base.parent:
            base = base.parent
        try:
            with tempfile.TemporaryFile(dir=base):
                return True
        except OSError:
            return False

    def default_download_path(self) -> Path:
        """Next to the program; if that folder can't be written to (installed under Program Files, say), a folder under ~/SpineWall instead. Decided once per run."""
        if self._dl_default is None:
            d = paths.default_download_dir()
            self._dl_default = d if self._can_create_in(d) else paths.fallback_download_dir()
        return self._dl_default

    def download_path(self) -> Path:
        custom = self.settings.get("download_dir")
        return Path(custom).expanduser() if custom else self.default_download_path()

    def change_download_dir(self, path: str | None) -> str:
        """Use `path` (None = the default) for fetched wallpapers. Files already downloaded stay where they are (videos are registered by path, so moving them would break them)."""
        if not path:                                        # back to the default: it is only created when something is downloaded
            self.settings.set("download_dir", None)
            return str(self.download_path())
        new = Path(path).expanduser()
        if not self._writable(new):
            raise ValueError("Can't use that folder: SpineWall can't write to it.")
        self.settings.set("download_dir", None if new == self.default_download_path() else str(new))
        return str(self.download_path())

    def import_downloaded(self, path) -> dict:
        """Called for every file the archive fetcher finishes: add it to the library like an imported file (videos and GIFs stay where they were saved,
        packages are copied in). A file that is already in the library is left alone, so fetching again never duplicates it or undoes a rename."""
        p = Path(path)
        c = self.classify(p)
        if not c["ok"]:
            return {"ok": False, "added": False, "error": c["error"]}
        if c["kind"] == "video":
            if self.videos.find(p):
                return {"ok": True, "added": False, "note": "Already in your library"}
        elif (self.lib.dir / (slug(p.stem) + ".spinewall")).exists():
            return {"ok": True, "added": False, "note": "Already in your library"}
        r = self.import_items([{"path": str(p), "name": ""}])[0]
        return {"ok": r["ok"], "added": r["ok"], "error": r["error"]}

    # ------------------------------------------------------------------ wallpaper names
    def wall_name(self, entry: dict) -> str:
        """The name shown for a wallpaper: the one the person gave it here, else the one it was exported with."""
        return self.settings.wall_opt(entry["id"], "name") or entry["name"]

    def walls(self) -> list[dict]:
        return [{**e, "kind": "spine", "name": self.wall_name(e), "orig_name": e["name"]} for e in self.lib.list()]

    def video_walls(self) -> list[dict]:
        return self.videos.list()

    def entry(self, wid: str | None) -> dict | None:
        """The library entry for a wallpaper id, whether it is a Spine scene ("kind": "spine") or a video ("kind": "video")."""
        if not wid:
            return None
        if self.videos.owns(wid):
            return self.videos.get(wid)
        e = self.lib.get(wid)
        return {**e, "kind": "spine"} if e else None

    def name_of(self, entry: dict) -> str:
        return entry["name"] if entry.get("kind") == "video" else self.wall_name(entry)

    def rename_wallpaper(self, wid: str, name: str) -> str:
        """Give a wallpaper a name of your own (an empty name goes back to the original). Only the display name changes: the file, and so everything that refers to the wallpaper, stays."""
        if self.videos.owns(wid):
            try:
                new = self.videos.rename(wid, name)
            except VideoError as e:
                raise ValueError(str(e)) from e
            self.refresh_tray()
            return new
        e = self.lib.get(wid)
        if not e:
            raise ValueError("no such wallpaper")
        name = " ".join("".join(c for c in str(name) if c.isprintable() or c.isspace()).split())[:80]
        self.settings.set_wall_opt(wid, "name", None if not name or name == e["name"] else name)
        self.refresh_tray()
        return self.wall_name(e)

    # ------------------------------------------------------------------ per-monitor settings
    def screen_cfg(self, name: str) -> dict:
        return dict((self.settings.get("screens") or {}).get(name) or {})

    def wallpaper_for(self, name: str) -> str | None:
        return self.screen_cfg(name).get("wallpaper")

    def _set_screen(self, name: str, **kw) -> None:
        scr = copy.deepcopy(self.settings.get("screens") or {})
        scr.setdefault(name, {}).update(kw)
        self.settings.set("screens", scr)

    def selected_monitor(self) -> str:
        ms = winwall.monitors()
        sel = self.settings.get("selected_monitor")
        if any(m["name"] == sel for m in ms):
            return sel
        return next((m["name"] for m in ms if m["primary"]), ms[0]["name"])

    def select_monitor(self, name: str) -> None:
        self._targets(name)                                 # validates it
        self.settings.set("selected_monitor", name)
        self.refresh_tray()

    def _targets(self, monitor) -> list[str]:
        """Which monitors an action applies to: None = the selected one, "all", or one monitor's name."""
        names = [m["name"] for m in winwall.monitors()]
        if monitor == "all":
            return names
        if monitor is None:
            return [self.selected_monitor()]
        if monitor not in names:
            raise ValueError(f"unknown monitor {monitor!r}")
        return [monitor]

    # ------------------------------------------------------------------ urls / wallpaper selection
    def _player_url(self, wid: str | None, monitor: str, hold: bool = False) -> str:
        if not wid:
            return self.server.url("player/idle.html")
        if self.videos.owns(wid):
            fit = self.playback(wid, monitor)["fit"] or "fill"
            q = {"src": f"/media/{wid}", "fit": fit}
            if self.videos.is_gif(wid):
                q["img"] = 1                                # animated GIF: the player shows it with an <img>
            return self.server.url("player/video.html?" + urllib.parse.urlencode(q))
        intro = self.settings.wall_opt(wid, "intro", True)
        pb = self.playback(wid, monitor)
        q = {"pkg": f"/pkg/{wid}/", "fps": pb["fps_cap"] or 0, "scale": pb["render_scale"] or 1, "fit": pb["fit"] or "fill", "intro": 1 if intro else 0}
        if self.lean_gl:
            q["lean"] = 1
        if self.debug:
            q["debug"] = 1                          # the player draws its fps / worst-frame overlay
        if hold and intro:
            q["hold"] = 1                           # load everything, show the first frame, but don't start the intro until wall.release()
        return self.server.url("player/index.html?" + urllib.parse.urlencode(q))

    FRESH_LOGON = 90.0          # seconds after sign-in during which a newly loaded page still counts as "behind the sign-in animation" (the Run-key autostart lands here)

    def _should_hold(self, wid: str | None) -> bool:
        """Keep this page's intro waiting? Only with the setting on, for a Spine wallpaper whose intro is on, and only while the user can't be looking at their desktop yet:
        Windows is locked / signing in, Explorer hasn't put up the desktop, or the session was signed in to only moments ago (autostart runs after sign-in, so the lock check alone never fires at boot)."""
        if not (wid and self.settings.get("intro_after_signin") and not self.videos.owns(wid) and self.settings.wall_opt(wid, "intro", True)):
            return False
        if not winwall.session_interactive():
            why = "Windows is locked / signing in"
        elif not winwall.desktop_ready():
            why = "Explorer's desktop isn't up yet"
        else:
            age = winwall.logon_age()
            why = f"signed in only {age:.0f}s ago" if age is not None and age < self.FRESH_LOGON else ""
        log.info("intro hold for %s: %s", wid, f"holding ({why})" if why else "desktop already in front, playing normally")
        return bool(why)

    def set_wallpaper(self, wid: str | None, monitor: str | None = None) -> None:
        """Show wallpaper `wid` (None = nothing) on the selected monitor, one named monitor, or "all"."""
        names = self._targets(monitor)
        if wid:
            self._prepare(wid)                  # raises LibraryError for a broken package or a video whose file is gone
        for n in names:
            self._set_screen(n, wallpaper=wid)
        self.sync()
        self.refresh_tray()

    def _prepare(self, wid: str) -> None:
        """Get a wallpaper ready to play: unpack a Spine package, or check that a video's file is still where it was left."""
        if self.videos.owns(wid):
            e = self.videos.get(wid)
            if not e or not e["ok"]:
                raise LibraryError((e or {}).get("error") or "no such video")
            return
        self.lib.ensure_unpacked(wid)

    def clear_wallpaper(self, wid: str) -> None:
        """Take `wid` off every monitor that shows it (before it is deleted)."""
        for n, cfg in (self.settings.get("screens") or {}).items():
            if cfg.get("wallpaper") == wid:
                self._set_screen(n, wallpaper=None)
        self.sync()

    def reload(self, wid: str) -> None:
        for sc in list(self.screens.values()):
            if sc.wid == wid and sc.win:
                self._load(sc, wid)

    # ------------------------------------------------------------------ windows: keep them in step with the settings
    def _playable(self, wid: str | None) -> bool:
        e = self.entry(wid)
        return bool(e and e["ok"])

    def sync(self) -> None:
        """Make the open windows match the settings: one per monitor that has a playable wallpaper, on the right wallpaper, in the right place."""
        if not self._gui or self._quit.is_set():
            return
        with self._sync_lock:
            mons = {m["name"]: m for m in winwall.monitors()}
            want: dict[str, str] = {}
            for name in mons:
                wid = self.wallpaper_for(name)
                if self._playable(wid):
                    want[name] = wid
            for name in [n for n in self.screens if n not in want]:
                self._close_screen(name)
            for name, wid in want.items():
                sc, mon = self.screens.get(name), mons[name]
                if sc is None:
                    self._open_screen(mon, wid)
                    continue
                if sc.wid != wid:
                    try:
                        self._prepare(wid)
                        self._load(sc, wid)
                    except LibraryError as e:
                        self.notify("SpineWall couldn't play this wallpaper", str(e))
                self._fit_window(sc, mon)

    def _fit_window(self, sc: Screen, mon: dict) -> None:
        """Put the wallpaper window exactly on its monitor if it isn't. Compares where the window really is with where the monitor is, not with where we last put it: the desktop
        window we live in moves when the virtual desktop's origin does (a TV to the left of everything else switching on or off), which carries our window to another monitor
        without any monitor's own position changing."""
        if not sc.hwnd or self.windowed:
            return
        want = (mon["x"], mon["y"], mon["w"], mon["h"])
        now = winwall.window_rect(sc.hwnd)
        off = now is not None and any(abs(a - b) > 2 for a, b in zip(now, want))
        if sc.geom != want or off:
            if off:
                log.info("wallpaper window for %s was at %s instead of %s: moved back", sc.name, now, want)
            winwall.place(sc.hwnd, mon)
            sc.geom = want

    def _open_screen(self, mon: dict, wid: str) -> None:
        import webview
        try:
            self._prepare(wid)
        except LibraryError as e:
            self.notify("SpineWall couldn't play this wallpaper", str(e))
            return
        name = mon["name"]
        sc = Screen(name, f"SpineWall-Wallpaper-{os.getpid()}-{name}", wid)
        sc.held = self._should_hold(wid)
        kw = dict(width=1280, height=720) if self.windowed else dict(width=mon["w"], height=mon["h"], x=mon["x"], y=mon["y"], frameless=True, easy_drag=False, focus=False)
        title = f"SpineWall (windowed) - display {mon['number']}" if self.windowed else sc.title
        sc.win = webview.create_window(title, self._player_url(wid, name, sc.held), background_color="#000000", **kw)
        self.screens[name] = sc
        threading.Thread(target=self._attach_and_watch, args=(sc, mon), name=f"spinewall-attach-{name}", daemon=True).start()

    def _close_screen(self, name: str) -> None:
        sc = self.screens.pop(name, None)
        if not sc:
            return
        self._ensure_manager()                  # the GUI loop ends with its last window: keep one alive
        try:
            sc.win.destroy()
        except Exception:
            log.debug("closing the window of %s failed", name, exc_info=True)
        self._schedule_refresh()

    def _schedule_refresh(self) -> None:
        """A closed wallpaper window leaves its monitor black until Windows repaints the desktop: ask for that a moment later (once, however many windows closed together)."""
        with self._refresh_lock:
            if self._refresh_pending:
                return
            self._refresh_pending = True

        def go():
            time.sleep(0.5)                                     # let the window finish closing first
            with self._refresh_lock:
                self._refresh_pending = False
            winwall.refresh_desktop()
        threading.Thread(target=go, name="spinewall-refresh", daemon=True).start()

    def _load(self, sc: Screen, wid: str) -> None:
        sc.wid, sc.status, sc.applied_pause = wid, "starting", None
        sc.gen += 1
        sc.held = self._should_hold(wid)
        sc.win.load_url(self._player_url(wid, sc.name, sc.held))
        threading.Thread(target=self._watch_ready, args=(sc, sc.gen), daemon=True).start()

    def _attach_and_watch(self, sc: Screen, mon: dict) -> None:
        if not self.windowed:
            sc.win.events.shown.wait(30)
            for _ in range(50):                             # the native window exists a moment after the event
                sc.hwnd = winwall.find_window(sc.title)
                if sc.hwnd:
                    break
                time.sleep(0.1)
            sc.status = winwall.attach_to_desktop(sc.hwnd, mon, self.settings.get("embed"))
            sc.geom = (mon["x"], mon["y"], mon["w"], mon["h"])
            log.info("wallpaper window for %s: %s (hwnd=%s)", sc.name, sc.status, sc.hwnd)
        self._watch_ready(sc, sc.gen)

    def _watch_ready(self, sc: Screen, gen: int) -> None:
        """After a load, wait for the player to report ready/error, then re-apply the pause state (a fresh page starts running)."""
        deadline = time.time() + 120
        time.sleep(1.0)
        while time.time() < deadline and not self._quit.is_set() and sc.gen == gen and self.screens.get(sc.name) is sc:
            r = self._js_screen(sc, "window.wall ? (wall.state + '|' + (wall.error || '')) : 'loading|'")
            st, _, err = (r or "loading|").partition("|")
            if st == "ready":
                sc.status = "running"
                sc.applied_pause = None
                self._apply_pause(sc)
                return
            if st == "error":
                sc.status = "error: " + err
                log.error("player error on %s: %s", sc.name, err)
                self.notify("SpineWall couldn't play this wallpaper", err)
                return
            time.sleep(0.5)

    def _js_screen(self, sc: Screen, code: str):
        try:
            return sc.win.evaluate_js(code) if sc.win else None
        except Exception as e:      # page not loaded yet, window closing...
            log.debug("evaluate_js failed: %s", e)
            return None

    def js_all(self, code: str) -> dict:
        """Run `code` in every wallpaper page: {monitor name: result}."""
        return {name: self._js_screen(sc, code) for name, sc in list(self.screens.items())}

    # ------------------------------------------------------------------ playback and other settings
    def monitor_fps(self, monitor: str) -> int:
        return self.screen_cfg(monitor).get("fps_cap", self.settings.get("fps_cap"))

    def playback(self, wid: str, monitor: str) -> dict:
        """How `wid` plays on `monitor`: the monitor's fps cap, plus the render scale / fit saved for this wallpaper on this monitor."""
        s = self.settings
        out = {"fps_cap": self.monitor_fps(monitor)}
        for k in ("render_scale", "fit"):
            out[k] = s.wall_monitor_opt(wid, monitor, k, s.wall_opt(wid, k, s.get(k)))
        return out

    def apply_live(self, monitor: str | None = None) -> None:
        """Push playback settings into the open pages (only the one on `monitor`, if given)."""
        for sc in list(self.screens.values()):
            if monitor and sc.name != monitor:
                continue
            p = self.playback(sc.wid, sc.name)
            self._js_screen(sc, f"window.wall && (wall.setFps({int(p['fps_cap'] or 0)}), wall.setScale({float(p['render_scale'] or 1)}), wall.setFit({p['fit']!r}))")

    def set_playback(self, wid: str | None, key: str, value, monitor: str | None = None):
        """Change one playback setting on `monitor` (None = the selected one). The fps cap is the monitor's, so `wid` is ignored for it."""
        if key not in PLAYBACK_KEYS:
            raise ValueError("bad playback setting")
        name = self._targets(monitor)[0] if monitor != "all" else None
        if name is None:
            raise ValueError("pick one monitor")
        if key != "fps_cap" and not self.entry(wid):
            raise ValueError("no such wallpaper")
        value = clean_setting(key, value)
        if key == "fps_cap":
            self._set_screen(name, fps_cap=value)
        else:
            self.settings.set_wall_monitor_opt(wid, name, key, value)
        self.apply_live(name)
        return value

    def apply_playback_to_all(self, monitor: str) -> int:
        """Give the other monitors the same playback settings as `monitor` (render scale / fit go to whatever wallpaper each one is showing). Returns how many monitors were set."""
        self._targets(monitor)
        wid = self.wallpaper_for(monitor)
        if not self.entry(wid):
            raise ValueError("this monitor has no wallpaper")
        vals = self.playback(wid, monitor)
        others = [n for n in self._targets("all") if n != monitor]
        for n in others:
            self._set_screen(n, fps_cap=vals["fps_cap"])
            o = self.wallpaper_for(n)
            if self.entry(o):
                for k in ("render_scale", "fit"):
                    self.settings.set_wall_monitor_opt(o, n, k, vals[k])
        self.apply_live()
        return len(others)

    def set_setting(self, key: str, value):
        value = clean_setting(key, value)
        self.settings.set(key, value)
        if key in PLAYBACK_KEYS:                    # the default for wallpapers without settings of their own
            self.apply_live()
        elif key == "autostart":
            autostart.set_enabled(value)
        return value

    def set_intro(self, wid: str, on: bool) -> None:
        self.settings.set_wall_opt(wid, "intro", bool(on))
        self.reload(wid)

    # ------------------------------------------------------------------ GPU priority
    def prio_level(self) -> str | None:
        """The GPU scheduling priority to use (None = leave Windows' default): --gpu-priority if given, else the setting."""
        if self._prio_cli:
            return self._prio_cli
        v = self.settings.get("gpu_priority")
        return v if v in winwall.GPU_PRIORITY else None

    @property
    def gpu_priority(self) -> str | None:
        return self.prio_level()

    def _gpu_priority_tick(self) -> None:
        """Called from the housekeeping loop: apply the wanted GPU priority to our WebView2 processes (it starts and restarts them over time, so keep looking),
        and when the person changes or switches it off in the settings, act on that straight away."""
        level = self.prio_level()
        if level != self._prio_level:
            if self._prio_level and not level:      # switched off: hand the processes back to normal
                for pid in list(self._prio_done):
                    winwall.set_gpu_priority(pid, "normal")
            self._prio_done.clear()
            self._prio_level, self._prio_next = level, 0.0
        if level and time.time() >= self._prio_next:
            self._prio_next = time.time() + 4
            for line in winwall.apply_gpu_priority(level, self._prio_done):
                log.info(line)

    # ------------------------------------------------------------------ pausing
    @property
    def auto_paused(self) -> bool:
        return bool(self.screens) and all(sc.auto_paused for sc in self.screens.values())

    @property
    def paused(self) -> bool:
        return self.user_paused or self.auto_paused

    def _apply_pause(self, sc: Screen) -> None:
        p = self.user_paused or sc.auto_paused
        if p != sc.applied_pause:
            self._js_screen(sc, "window.wall && wall.%s()" % ("pause" if p else "resume"))
            sc.applied_pause = p
            self.refresh_tray()

    def toggle_pause(self) -> None:
        self.user_paused = not self.user_paused
        for sc in list(self.screens.values()):
            self._apply_pause(sc)

    # ------------------------------------------------------------------ background threads
    def _prune_missing(self) -> None:
        """A wallpaper that vanished from the library (deleted outside the app) comes off the monitors that showed it."""
        scr, changed = copy.deepcopy(self.settings.get("screens") or {}), False
        for cfg in scr.values():
            if cfg.get("wallpaper") and not self.entry(cfg["wallpaper"]):       # (a video whose file is missing still has an entry: it comes back when the file does)
                cfg["wallpaper"], changed = None, True
        if changed:
            self.settings.set("screens", scr)

    def _housekeeping(self) -> None:
        fp, shown_req = (self.lib.fingerprint(), self.videos.fingerprint()), paths.data_root() / ".show_manager"
        last_slow = 0.0
        while not self._quit.wait(1.5):
            try:
                if shown_req.exists():                  # a second launch asked us to show the manager
                    shown_req.unlink(missing_ok=True)
                    self.show_manager()
                now = (self.lib.fingerprint(), self.videos.fingerprint())
                if now != fp:
                    fp = now
                    self._prune_missing()
                    self.sync()
                    self.refresh_tray()
                self._gpu_priority_tick()
                if time.time() - last_slow >= 1.5:
                    last_slow = time.time()
                    mons = winwall.monitors()
                    sig = tuple((m["name"], m["x"], m["y"], m["w"], m["h"]) for m in mons)
                    if sig != self._mon_sig:            # a monitor was plugged in / removed / rearranged: open, close and move windows to match
                        self._mon_sig = sig
                        self.sync()
                        self.refresh_tray()
                    by_name, s = {m["name"]: m for m in mons}, self.settings
                    for name, sc in list(self.screens.items()):
                        mon = by_name.get(name)
                        reason = ""
                        if mon and s.get("pause_fullscreen"):
                            reason = winwall.cover_reason(mon)
                        if mon and not reason and s.get("pause_battery") and winwall.on_battery():
                            reason = "on battery"
                        if bool(reason) != sc.auto_paused:
                            log.info("auto-%s on %s: %s", "pause" if reason else "resume", name, reason or "no longer covered")
                        sc.auto_paused = bool(reason)
                        self._apply_pause(sc)
                        if mon:
                            with self._sync_lock:               # Explorer resizes its desktop window a moment after a monitor change: keep checking that ours is still on its monitor
                                if self.screens.get(name) is sc:
                                    self._fit_window(sc, mon)
            except Exception:
                log.exception("housekeeping")

    HOLD_SETTLE = 2.0           # seconds the user's desktop must have been in front before held intros start (lets the unlock animation finish)

    def _hold_loop(self) -> None:
        since = None
        while not self._quit.wait(0.25):
            try:
                since = self._hold_tick(since, time.monotonic())
            except Exception:
                log.exception("intro hold")

    SHELL_WAIT_MAX = 60.0       # seconds to wait for Explorer's taskbar once the desktop is in front, before giving up (a replacement shell may never create one)
    _shell_wait: float | None = None

    def _hold_tick(self, since: float | None, now: float) -> float | None:
        """Start the intros that were held back: once the user's desktop has been in front for HOLD_SETTLE seconds (`since` = when it got there), or at once if the setting was turned off.
        "In front" = not locked / signing in AND Explorer's taskbar + desktop are up (winwall.desktop_ready). If the desktop is in front but Explorer never shows them, give up after SHELL_WAIT_MAX.
        Costs nothing while no page is holding. Returns the new `since`."""
        held = [sc for sc in list(self.screens.values()) if sc.held]
        if not held:
            self._shell_wait = None
            return None
        if self.settings.get("intro_after_signin"):
            if winwall.desktop_ready():
                self._shell_wait = None
            elif not winwall.session_interactive():             # locked / signing in: wait however long it takes
                self._shell_wait = None
                return None
            else:                                               # unlocked, but no taskbar / desktop yet
                self._shell_wait = now if self._shell_wait is None else self._shell_wait
                if now - self._shell_wait < self.SHELL_WAIT_MAX:
                    return None
                log.warning("Explorer's desktop didn't show within %.0fs of the desktop being in front: playing held intros anyway", self.SHELL_WAIT_MAX)
            since = now if since is None else since
            if now - since < self.HOLD_SETTLE:
                return since
        for sc in held:                                         # (a page that is still loading remembers the release, so this can't be missed)
            if self._js_screen(sc, "window.wall && wall.release ? (wall.release(), 'ok') : 'wait'") == "ok":
                sc.held = False
                log.info("intro on %s released", sc.name)
        return since

    # ------------------------------------------------------------------ tray
    def notify(self, title: str, msg: str) -> None:
        try:
            if self.icon:
                self.icon.notify(msg[:240], title)
        except Exception:
            pass

    def refresh_tray(self) -> None:
        try:
            if self.icon:
                self.icon.update_menu()
        except Exception:
            pass

    def _tray_image(self):
        from PIL import Image, ImageDraw
        try:
            return Image.open(paths.app_root() / "manager" / "icon.png").convert("RGBA")      # the same icon as the extension
        except Exception:
            img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
            d = ImageDraw.Draw(img)
            d.rounded_rectangle((4, 4, 60, 60), 14, fill=(92, 61, 122, 255))
            d.arc((12, 20, 52, 52), 200, 340, fill=(153, 102, 204, 255), width=5)
            d.arc((12, 12, 52, 44), 200, 340, fill=(255, 255, 255, 255), width=4)
            return img

    def _build_tray(self):
        import pystray
        Item, Menu = pystray.MenuItem, pystray.Menu

        def wall_items(name):
            def mk(e):
                return Item(e["name"], (lambda w: lambda icon, item: self._pick(w, name))(e["id"]), checked=(lambda w: lambda item: self.wallpaper_for(name) == w)(e["id"]), radio=True)
            items = [mk(e) for e in self.walls() if e["ok"]]
            vids = [mk(e) for e in self.video_walls() if e["ok"]]
            if items and vids:
                items.append(Menu.SEPARATOR)
            items += vids
            return items or [Item("(no wallpapers yet: export one from Spine Studio)", None, enabled=False)]

        def monitor_items(name):
            def items():
                return [*wall_items(name), Menu.SEPARATOR, Item("None (normal desktop)", lambda icon, item: self._pick(None, name))]
            return items

        def wallpapers():
            ms = winwall.monitors()
            if len(ms) < 2:
                return wall_items(ms[0]["name"]) + [Menu.SEPARATOR, Item("None (normal desktop)", lambda icon, item: self._pick(None, ms[0]["name"]))]
            return [Item(f"Monitor {m['number']} ({m['w']}×{m['h']}{', primary' if m['primary'] else ''})", Menu(monitor_items(m["name"]))) for m in ms]

        return pystray.Icon("SpineWall", self._tray_image(), "SpineWall", Menu(
            Item("Open SpineWall…", lambda icon, item: self.show_manager(), default=True),
            Item("Wallpapers", Menu(lambda: wallpapers())),
            Item("Pause", lambda icon, item: self.toggle_pause(), checked=lambda item: self.paused),
            Item("Import wallpaper…", lambda icon, item: self.import_dialog()),
            Item("Open library folder", lambda icon, item: self.open_library()),
            Menu.SEPARATOR,
            Item("Quit", lambda icon, item: self.quit())))

    def _pick(self, wid: str | None, monitor: str | None = None) -> None:
        try:
            self.set_wallpaper(wid, monitor)
        except (LibraryError, ValueError) as e:
            self.notify("SpineWall", str(e))

    # ------------------------------------------------------------------ manager window + dialogs
    def _make_manager(self, hidden: bool = False):
        import webview
        kw = dict(js_api=Api(self), width=1120, height=740, min_size=(840, 560), background_color="#1a0f2e")
        try:
            self.mgr_win = webview.create_window("SpineWall", self.server.url("manager/index.html"), hidden=hidden, **kw)
        except TypeError:                       # a pywebview too old to know `hidden`
            self.mgr_win = webview.create_window("SpineWall", self.server.url("manager/index.html"), **kw)

        def closing():          # keep it around, just hide: re-opening is then instant (but let it go when quitting)
            if self._quit.is_set():
                return True
            if not self.tray_ok:        # no tray icon to bring it back from: closing the window is how you quit
                threading.Thread(target=self.quit, daemon=True).start()
                return True
            try:
                self.mgr_win.hide()
            except Exception:
                pass
            return False
        self.mgr_win.events.closing += closing
        self._drop_bound = False
        try:
            self.mgr_win.events.loaded += self._bind_drop      # the page must exist before a drop handler can be attached to it
        except Exception:
            log.debug("no 'loaded' event: drag and drop not bound", exc_info=True)
        return self.mgr_win

    def _ensure_manager(self) -> None:
        if self.mgr_win is None:
            self._make_manager(hidden=True)

    def show_manager(self) -> None:
        if self.mgr_win is not None:
            try:
                self.mgr_win.show()
                self.mgr_win.restore()
                return
            except Exception:
                self.mgr_win = None
        self._make_manager()

    def import_dialog(self) -> int:
        """Pick files to import (Spine packages and videos). They are not added yet: the manager shows its import window, where the person names them."""
        import webview
        kind = webview.FileDialog.OPEN if hasattr(webview, "FileDialog") else webview.OPEN_DIALOG
        win = self.mgr_win or next((sc.win for sc in self.screens.values()), None)
        vids = ";".join("*" + e for e in VIDEO_EXTS)
        types = (f"Wallpapers (*.spinewall;{vids})", "SpineWall packages (*.spinewall)", f"Videos ({vids})")
        files = win.create_file_dialog(kind, allow_multiple=True, file_types=types) if win else None
        if files:
            self.queue_import(list(files))
        return len(files or [])

    # ------------------------------------------------------------------ importing: dropped / picked files wait for a name
    def classify(self, path: str | Path) -> dict:
        """What a file is and what to call it by default: {"path", "name", "kind": "spine" | "video" | None, "ok", "error"}."""
        p = Path(path)
        base = {"path": str(p), "name": p.stem, "kind": None, "ok": False, "error": None}
        try:
            if p.is_dir():
                return {**base, "error": "That's a folder, not a wallpaper"}
            if not p.is_file():
                return {**base, "error": "File not found"}
            if is_video(p):
                return {**base, "kind": "video", "ok": True}
            if p.suffix.lower() == ".spinewall":
                try:
                    man = _read_manifest(p)
                except LibraryError as e:
                    return {**base, "kind": "spine", "error": str(e)}
                return {**base, "kind": "spine", "ok": True, "name": man.get("name") or p.stem}
        except OSError as e:
            return {**base, "error": e.strerror or str(e)}
        return {**base, "error": "Not a .spinewall package or a video (" + ", ".join(e.lstrip(".") for e in VIDEO_EXTS) + ")"}

    def classify_folder(self, folder: Path) -> list[dict]:
        """Every video and GIF in a dropped folder, subfolders included (hidden ones skipped), as import rows. Files already in the library are left out and counted
        in one summary row, and a folder with nothing to add says so, so a bulk drop is never silent. Other files in the folder are ignored."""
        found, seen, truncated = [], 0, False
        for root, dirs, names in os.walk(folder):
            dirs[:] = sorted(d for d in dirs if not d.startswith("."))
            for n in sorted(names, key=str.lower):
                if n.startswith(".") or not is_video(n):
                    continue
                if len(found) + seen >= FOLDER_LIMIT:
                    truncated = True
                    break
                p = Path(root) / n
                if self.videos.find(p):
                    seen += 1
                else:
                    found.append(self.classify(p))
            if truncated:
                break
        base = {"path": str(folder), "name": folder.name, "kind": "video", "ok": False}
        rows = list(found)
        if seen:
            rows.append({**base, "error": f"{seen} video{'s were' if seen != 1 else ' was'} already in your library and left out"})
        if truncated:
            rows.append({**base, "error": f"Only the first {FOLDER_LIMIT} videos were taken: drop the rest in a second batch"})
        if not found and not seen:
            rows.append({**base, "error": "No videos or GIFs found in this folder"})
        return rows

    def import_folder_dialog(self) -> int:
        """Pick a folder whose videos and GIFs are all imported (same import window as a drop; the fallback if dropping a folder doesn't work)."""
        import webview
        kind = webview.FileDialog.FOLDER if hasattr(webview, "FileDialog") else webview.FOLDER_DIALOG
        win = self.mgr_win or next((sc.win for sc in self.screens.values()), None)
        res = win.create_file_dialog(kind) if win else None
        if res:
            self.queue_import([res[0]])
        return len(res or [])

    def queue_import(self, files) -> None:
        """Called from the drop handler / file picker (any thread): remember the files and tell the manager window to show its import window.
        A folder stands for all the videos inside it."""
        items = []
        for f in files:
            if not f:
                continue
            items.extend(self.classify_folder(Path(f)) if Path(f).is_dir() else [self.classify(f)])
        if not items:
            return
        with self._in_lock:
            self.incoming.extend(items)
        try:
            self.show_manager()
            if self.mgr_win is not None:
                self.mgr_win.evaluate_js("window.checkIncoming && checkIncoming()")      # don't wait for the next poll
        except Exception:
            log.debug("could not nudge the manager about an import", exc_info=True)

    def take_incoming(self) -> list[dict]:
        with self._in_lock:
            out, self.incoming = self.incoming, []
        return out

    def import_items(self, items) -> list[dict]:
        """Add what the person confirmed in the import window: [{"path", "name"}]. Videos are registered in place; Spine packages are copied into the library (they have to be unpacked from it)."""
        results = []
        for it in items or []:
            path, name = str((it or {}).get("path") or ""), str((it or {}).get("name") or "")
            c = self.classify(path)
            res = {"path": path, "kind": c["kind"], "ok": False, "error": c["error"], "id": None, "existed": False, "name": name}
            try:
                if c["ok"] and c["kind"] == "video":
                    res["id"], res["existed"] = self.videos.add(path, name)
                    res["ok"], res["name"] = True, self.videos.get(res["id"])["name"]
                elif c["ok"] and c["kind"] == "spine":
                    wid = self.lib.import_file(path)
                    e = self.lib.get(wid)
                    if e and name.strip() and name.strip() != e["name"]:
                        self.rename_wallpaper(wid, name)
                    res["id"], res["ok"], res["name"] = wid, True, self.wall_name(self.lib.get(wid))
            except (LibraryError, VideoError, OSError, ValueError) as e:
                res["ok"], res["error"] = False, str(e)
            results.append(res)
        self.refresh_tray()
        return results

    def _bind_drop(self) -> None:
        """Let files be dropped anywhere on the manager window. pywebview (5+) hands the real file path to a Python handler; the page itself never sees paths."""
        if self._drop_bound or self.mgr_win is None:
            return
        try:
            from webview.dom import DOMEventHandler
            self.mgr_win.dom.document.events.drop += DOMEventHandler(self._on_drop, True, True)
            self._drop_bound = True
        except Exception:
            log.warning("drag and drop is unavailable (needs pywebview 5 or newer): use the Import button instead", exc_info=True)

    def _on_drop(self, e) -> None:
        try:
            files = ((e or {}).get("dataTransfer") or {}).get("files") or []
            self.queue_import([f.get("pywebviewFullPath") for f in files if isinstance(f, dict)])
        except Exception:
            log.exception("handling a dropped file")

    def open_library(self) -> None:
        self.open_folder(self.lib.dir)

    def open_folder(self, d: Path) -> None:
        d = Path(d)
        d.mkdir(parents=True, exist_ok=True)
        try:
            os.startfile(d)                       # type: ignore[attr-defined]  (Windows)
        except AttributeError:
            import subprocess, sys
            subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(d)])

    # ------------------------------------------------------------------ Spine Studio asking to send wallpapers
    def request_pairing(self, origin: str, client: str, timeout: float = 120) -> bool:
        """Called from the server thread: put the question in front of the person and wait for the answer."""
        with self._pend_lock:
            entry = self.pending.get(origin)
            if entry is None:
                entry = self.pending[origin] = {"client": client, "event": threading.Event(), "allow": None}
                fresh = True
            else:
                fresh = False
        if fresh:
            self.notify("SpineWall", f"{client} wants to send wallpapers here. Open SpineWall to allow it.")
            try:
                self.show_manager()
            except Exception:
                log.exception("could not show the manager for an approval")
        entry["event"].wait(timeout)
        with self._pend_lock:
            if self.pending.get(origin) is entry:
                del self.pending[origin]
        return bool(entry["allow"])

    def answer_pairing(self, origin: str, allow: bool) -> None:
        with self._pend_lock:
            entry = self.pending.get(origin)
        if allow:
            ok = list(self.settings.get("allowed_origins") or [])
            if origin not in ok:
                ok.append(origin)
                self.settings.set("allowed_origins", ok)
        if entry:
            entry["allow"] = bool(allow)
            entry["event"].set()

    def revoke(self, origin: str) -> None:
        self.settings.set("allowed_origins", [o for o in (self.settings.get("allowed_origins") or []) if o != origin])

    # ------------------------------------------------------------------ lifecycle
    def run(self) -> None:
        import webview
        self._gui = True
        self.sync()                                     # a window on every monitor that has a wallpaper
        if not self.screens:                            # the GUI loop needs a first window: the manager
            self._make_manager(hidden=bool(self.use_tray and self.lib.list() and not self.windowed))
        webview.start(self._after_start, private_mode=False, storage_path=str(paths.data_root() / ".webview"), debug=self.debug)
        self.quit()

    def _after_start(self) -> None:
        if self.use_tray:
            try:
                self.icon = self._build_tray()
                self.icon.run_detached()
                self.tray_ok = True
            except Exception:
                self.icon = None
                log.exception("tray icon failed; running without it (closing the SpineWall window will quit)")
        threading.Thread(target=self._housekeeping, name="spinewall-house", daemon=True).start()
        threading.Thread(target=self._hold_loop, name="spinewall-hold", daemon=True).start()
        if self.probe:
            from .probe import Probe
            Probe(self, gpu=self.probe_gpu).start()
        if not self.lib.list() or not self.tray_ok or self.windowed:
            self.show_manager()

    def quit(self) -> None:
        if self._quit.is_set():
            return
        self._quit.set()
        had_windows = bool(self.screens)
        try:
            if self.icon:
                self.icon.stop()
        except Exception:
            pass
        try:
            import webview
            for w in list(webview.windows):
                w.destroy()
        except Exception:
            pass
        if had_windows:                                 # don't leave black rectangles behind on the desktop
            time.sleep(0.3)
            winwall.refresh_desktop()
        try:
            self.server.stop()
        except Exception:
            pass


class Api:
    """What manager/index.html may call (window.pywebview.api.*). Everything returns plain JSON."""

    def __init__(self, app: App):
        self._app = app

    def _screen_state(self, m: dict) -> dict:
        a = self._app
        cfg = a.screen_cfg(m["name"])
        wid = cfg.get("wallpaper")
        entry = a.entry(wid)
        sc = a.screens.get(m["name"])
        return {**m, "wallpaper": wid if entry else None, "kind": entry["kind"] if entry else None, "fps_cap": a.monitor_fps(m["name"]), "playback": a.playback(wid, m["name"]) if entry and entry["ok"] else None, "wallpaper_name": a.name_of(entry) if entry else None,
                "error": entry["error"] if entry and not entry["ok"] else None, "active": sc is not None, "status": sc.status if sc else "",
                "paused": bool(sc and (a.user_paused or sc.auto_paused)), "auto_paused": bool(sc and sc.auto_paused)}

    def state(self):
        a = self._app
        walls = a.walls()
        for w in walls:
            w["intro_on"] = a.settings.wall_opt(w["id"], "intro", True)
        bad = next((sc.status for sc in list(a.screens.values()) if sc.status.startswith(("error", "failed"))), "")
        return {"version": __version__, "walls": walls, "videos": a.video_walls(), "incoming": len(a.incoming), "video_exts": list(VIDEO_EXTS), "screens": [self._screen_state(m) for m in winwall.monitors()], "selected": a.selected_monitor(),
                "paused": a.paused, "user_paused": a.user_paused, "auto_paused": a.auto_paused,
                "settings": a.settings.snapshot(), "status": bad or "running", "library_dir": str(a.lib.dir), "default_library": str(paths.default_library_dir()), "library_default": not a.settings.get("library_dir"),
                "library_locked": a.library_locked(), "port": a.server.port,
                "download_dir": str(a.download_path()), "archive_url": ACCOUNT_URL, "download_default": not a.settings.get("download_dir"),
                "autostart": autostart.is_enabled(), "windows": winwall.IS_WIN,
                "pending": [{"origin": o, "client": e["client"]} for o, e in list(a.pending.items())], "allowed": list(a.settings.get("allowed_origins") or []),
                "discoverable": a.server.discoverable}

    def set_wallpaper(self, wid, monitor=None):
        try:
            self._app.set_wallpaper(wid, monitor)
            return {"ok": True}
        except (LibraryError, ValueError) as e:
            return {"ok": False, "error": str(e)}

    def set_playback(self, wid, key, value, monitor=None):
        try:
            return {"ok": True, "value": self._app.set_playback(wid, key, value, monitor)}
        except (ValueError, TypeError) as e:
            return {"ok": False, "error": str(e)}

    def apply_playback_all(self, monitor):
        try:
            return {"ok": True, "count": self._app.apply_playback_to_all(monitor)}
        except ValueError as e:
            return {"ok": False, "error": str(e)}

    def choose_library_folder(self):
        import webview
        a = self._app
        kind = webview.FileDialog.FOLDER if hasattr(webview, "FileDialog") else webview.FOLDER_DIALOG
        win = a.mgr_win or next((sc.win for sc in a.screens.values()), None)
        res = win.create_file_dialog(kind, directory=str(a.lib.dir)) if win else None
        return {"path": str(res[0]) if res else None}

    def set_library_dir(self, path, move=True):
        try:
            return {"ok": True, **self._app.change_library(path, bool(move))}
        except ValueError as e:
            return {"ok": False, "error": str(e)}

    def select_monitor(self, name):
        try:
            self._app.select_monitor(name)
            return {"ok": True}
        except ValueError as e:
            return {"ok": False, "error": str(e)}

    def delete(self, wid):
        a = self._app
        try:
            a.clear_wallpaper(wid)
            if a.videos.owns(wid):
                a.videos.remove(wid)                  # only SpineWall's reference goes: the video file itself is never touched
            else:
                a.lib.delete(wid)
        except (LibraryError, VideoError) as e:
            return {"ok": False, "error": str(e)}
        a.refresh_tray()
        return {"ok": True}

    def set_setting(self, key, value):
        try:
            return {"ok": True, "value": self._app.set_setting(key, value)}
        except (KeyError, ValueError) as e:
            return {"ok": False, "error": str(e)}

    def set_intro(self, wid, on):
        self._app.set_intro(wid, on)
        return {"ok": True}

    def rename(self, wid, name):
        try:
            return {"ok": True, "name": self._app.rename_wallpaper(wid, name)}
        except ValueError as e:
            return {"ok": False, "error": str(e)}

    def toggle_pause(self):
        self._app.toggle_pause()
        return {"paused": self._app.paused}

    def answer_pairing(self, origin, allow):
        self._app.answer_pairing(origin, bool(allow))
        return {"ok": True}

    def revoke(self, origin):
        self._app.revoke(origin)
        return {"ok": True}

    def import_files(self):
        return {"picked": self._app.import_dialog()}

    def import_folder(self):
        return {"picked": self._app.import_folder_dialog()}

    def take_incoming(self):
        return self._app.take_incoming()

    def import_items(self, items):
        return self._app.import_items(items)

    def open_library(self):
        self._app.open_library()
        return {"ok": True}

    # ---- downloads folder
    def choose_download_folder(self):
        import webview
        a = self._app
        kind = webview.FileDialog.FOLDER if hasattr(webview, "FileDialog") else webview.FOLDER_DIALOG
        win = a.mgr_win or next((sc.win for sc in a.screens.values()), None)
        d = a.download_path()
        res = win.create_file_dialog(kind, directory=str(d if d.is_dir() else d.parent)) if win else None
        return {"path": str(res[0]) if res else None}

    def set_download_dir(self, path):
        try:
            return {"ok": True, "path": self._app.change_download_dir(path)}
        except ValueError as e:
            return {"ok": False, "error": str(e)}

    def open_download_dir(self):
        self._app.open_folder(self._app.download_path())
        return {"ok": True}

    # ---- HoYoverse Asset Archive (every call is something the person did in that tab; nothing here runs on its own)
    def archive_posts(self, page=1):
        try:
            return {"ok": True, **self._app.archive.posts(int(page))}
        except (ArchiveError, ValueError) as e:
            return {"ok": False, "error": str(e)}

    def archive_files(self, identifier):
        try:
            return {"ok": True, **self._app.archive.files(str(identifier))}
        except ArchiveError as e:
            return {"ok": False, "error": str(e)}

    def archive_fetch(self, identifier, title, names):
        try:
            return {"ok": True, "job": self._app.fetcher.start(str(identifier), list(names or []), str(title or ""))}
        except ArchiveError as e:
            return {"ok": False, "error": str(e)}

    def archive_status(self):
        return self._app.fetcher.status()

    def archive_cancel(self):
        self._app.fetcher.cancel()
        return {"ok": True}

    def open_external(self, url):
        """Open a link in the person's browser (the manager has no address bar). Only archive.org pages: the page can't make this open anything else."""
        if not str(url).startswith("https://archive.org/"):
            return {"ok": False}
        import webbrowser
        webbrowser.open(str(url))
        return {"ok": True}


class StudioApi:
    """What the server's /api/* endpoints call into: Spine Studio (a browser extension) handing a wallpaper to the running app."""

    def __init__(self, app: App):
        self.app = app

    def ping(self, origin: str) -> dict:
        return {"app": "spinewall", "version": __version__, "paired": self.is_paired(origin), "wallpapers": len(self.app.lib.list())}

    def is_paired(self, origin: str) -> bool:
        return bool(origin) and origin in (self.app.settings.get("allowed_origins") or [])

    def pair(self, origin: str, client: str) -> bool:
        return True if self.is_paired(origin) else self.app.request_pairing(origin, client)

    def incoming_dir(self):
        return paths.data_root() / ".incoming"

    def import_(self, origin: str, name: str, tmp_path, set_current: bool, replace: bool) -> dict:
        if not self.is_paired(origin):
            raise ApiError(403, "not_paired", "approve this browser in the SpineWall window first")
        try:
            wid = self.app.lib.import_upload(name, tmp_path, replace)
            if set_current:
                self.app.set_wallpaper(wid)
        except LibraryError as e:
            raise ApiError(400, "bad_package", str(e)) from e
        self.app.refresh_tray()
        return {"ok": True, "id": wid, "name": name, "set": bool(set_current)}

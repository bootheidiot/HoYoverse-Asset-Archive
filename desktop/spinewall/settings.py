"""Small JSON settings store (atomic writes, tolerant of a corrupt file)."""
from __future__ import annotations
import json
import os
import threading
from pathlib import Path

DEFAULTS = {
    "screens": {},               # per monitor, keyed by its hardware id (model + GPU output, see winwall.parse_interface_id; "DISPLAY2" in older versions): {"wallpaper": id | None, "fps_cap": n}. A monitor without a wallpaper shows the normal desktop
    "monitor_ids": False,        # True once the "DISPLAYn" keys of older versions (here, in "selected_monitor" and in "wall") were converted to hardware ids: done once, because "DISPLAYn" means a different monitor whenever Windows renumbers
    "selected_monitor": None,    # the monitor the manager is editing (and where "Set as wallpaper" from Spine Studio / the tray goes); None = the primary one
    "current": None,             # legacy (one wallpaper on one monitor): moved into "screens" the first time the app starts, then ignored
    "fps_cap": 0,                # playback defaults: fps_cap for a monitor without its own (in "screens"), render_scale / fit for a wallpaper without its own (in "wall"):
    "render_scale": 1.0,         #   fps_cap: 0 = every display refresh (what the original page does), otherwise 15..240
    "fit": "fill",               #   render_scale: 1.0 = native resolution, lower it to save GPU.   fit: fill (cover) | fit (contain) | stretch
    "monitor": -1,               # legacy, see "current"
    "pause_fullscreen": True,    # pause while a full-screen app / game / maximised window covers the wallpaper
    "pause_battery": False,      # pause on battery power
    "autostart": False,          # start with Windows
    "intro_after_signin": True,   # wallpapers with an intro keep it for the moment the desktop is actually in front of the user (not while Windows is locked / signing in, nor in the first moments after sign-in while Explorer's desktop is still coming up)
    "gpu_priority": "high",      # off | above | high: how important Windows' GPU scheduler treats the wallpaper's WebView2 processes (keeps it smooth while a game uses the GPU)
    "library_dir": None,         # where wallpapers are kept; None = ~/SpineWall/library
    "download_dir": None,        # where wallpapers fetched from the HoYoverse Asset Archive are saved; None = "Downloaded Wallpapers" next to the program (see paths.py)
    "embed": "auto",             # auto | workerw | progman | window   (how the wallpaper window is attached to the desktop)
    "allowed_origins": [],       # browser extensions (Spine Studio) the person approved to send wallpapers
    "videos": {},                # video wallpapers, kept where they are (never copied): id -> {"path": str, "name": str | None}. Played by player/video.html, see videos.py
    "wall": {},                  # per-wallpaper options, keyed by id: {"intro": bool, "monitors": {"DISPLAY2": {"render_scale": x, "fit": "fill"}}}.  A "render_scale" / "fit" directly in here (older versions) is used by monitors without their own
}


class Settings:
    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.RLock()
        self.data = json.loads(json.dumps(DEFAULTS))
        try:
            loaded = json.loads(self.path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                self.data.update({k: v for k, v in loaded.items() if k in DEFAULTS})
        except (OSError, ValueError):
            pass

    def get(self, key, default=None):
        with self._lock:
            return self.data.get(key, default)

    def set(self, key, value) -> None:
        if key not in DEFAULTS:
            raise KeyError(key)
        with self._lock:
            self.data[key] = value
            self._save()

    def wall_opt(self, wid: str, key: str, default=None):
        with self._lock:
            return (self.data["wall"].get(wid) or {}).get(key, default)

    def set_wall_opt(self, wid: str, key: str, value) -> None:
        with self._lock:
            self.data["wall"].setdefault(wid, {})[key] = value
            self._save()

    def wall_monitor_opt(self, wid: str, monitor: str, key: str, default=None):
        with self._lock:
            return (((self.data["wall"].get(wid) or {}).get("monitors") or {}).get(monitor) or {}).get(key, default)

    def set_wall_monitor_opt(self, wid: str, monitor: str, key: str, value) -> None:
        with self._lock:
            self.data["wall"].setdefault(wid, {}).setdefault("monitors", {}).setdefault(monitor, {})[key] = value
            self._save()

    def snapshot(self) -> dict:
        with self._lock:
            return json.loads(json.dumps(self.data))

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, indent=2), encoding="utf-8")
        os.replace(tmp, self.path)

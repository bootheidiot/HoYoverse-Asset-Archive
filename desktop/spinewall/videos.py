"""Video wallpapers: files that stay where the person keeps them. SpineWall remembers the path and a name, never a copy,
so adding a 4 GB video costs a few bytes. Entries live in settings.json under "videos": {id: {"path": str, "name": str | None}}.

Ids are random (not derived from the path): the local server hands out /media/<id>, and an id nobody can guess means a web page
can't probe for a video by its file name."""
from __future__ import annotations

import os
import secrets
import threading
from pathlib import Path

from .settings import Settings

VIDEO_EXTS = (".mp4", ".m4v", ".webm", ".mov", ".ogv", ".mkv", ".gif")     # (.gif lives in the same tab and the same player page, but is shown with an <img>: Chromium plays animated GIFs that way, not through <video>) what the WebView2 (Chromium) player can usually decode; a file it can't play is reported, not hidden
MAX_NAME = 80


class VideoError(Exception):
    pass


def is_video(path: str | Path) -> bool:
    return Path(path).suffix.lower() in VIDEO_EXTS


def clean_name(name: str) -> str:
    return " ".join("".join(c for c in str(name) if c.isprintable() or c.isspace()).split())[:MAX_NAME]


def _key(path: str | Path) -> str:
    return os.path.normcase(os.path.abspath(str(path)))


class VideoLibrary:
    def __init__(self, settings: Settings):
        self.settings = settings
        self._lock = threading.RLock()

    # ---- storage
    def _all(self) -> dict:
        v = self.settings.get("videos")
        return v if isinstance(v, dict) else {}

    def _save(self, data: dict) -> None:
        self.settings.set("videos", data)

    # ---- reading
    def list(self) -> list[dict]:
        out = []
        for vid, rec in self._all().items():
            if not isinstance(rec, dict) or not rec.get("path"):
                continue
            p = Path(rec["path"])
            orig = p.stem
            entry = {"id": vid, "kind": "video", "name": rec.get("name") or orig, "orig_name": orig, "path": str(p), "ext": p.suffix.lower().lstrip("."),
                     "ok": True, "error": None, "bytes": 0, "mtime": 0}
            try:
                st = p.stat()
                if not p.is_file():
                    raise FileNotFoundError
                entry["bytes"], entry["mtime"] = st.st_size, st.st_mtime
            except OSError:
                entry["ok"], entry["error"] = False, f"File not found: {p}"
            out.append(entry)
        return sorted(out, key=lambda e: e["name"].lower())

    def get(self, vid: str) -> dict | None:
        return next((e for e in self.list() if e["id"] == vid), None)

    def is_gif(self, wid: str | None) -> bool:
        rec = self._all().get(wid) if wid else None
        return isinstance(rec, dict) and str(rec.get("path", "")).lower().endswith(".gif")

    def find(self, path: str | Path) -> str | None:
        """The id this file is already registered under, if any."""
        k = _key(path)
        return next((vid for vid, rec in self._all().items() if isinstance(rec, dict) and rec.get("path") and _key(rec["path"]) == k), None)

    def owns(self, wid: str | None) -> bool:
        return bool(wid) and wid in self._all()

    def path_for(self, vid: str) -> Path | None:
        """The file behind an id, only if it is registered and still there. This is the one place the media route gets its paths from."""
        rec = self._all().get(vid)
        if not isinstance(rec, dict) or not rec.get("path"):
            return None
        p = Path(rec["path"])
        return p if p.is_file() else None

    def fingerprint(self) -> tuple:
        """Cheap change detector for the watcher thread: which videos are registered, present, and how big."""
        out = []
        for vid, rec in sorted(self._all().items()):
            try:
                st = Path(rec["path"]).stat()
                out.append((vid, st.st_mtime_ns, st.st_size))
            except (OSError, KeyError, TypeError):
                out.append((vid, None, None))
        return tuple(out)

    # ---- changes
    def add(self, path: str | Path, name: str | None = None) -> tuple[str, bool]:
        """Register the file where it is. Returns (id, already_there). Adding a file that is already registered renames it instead of duplicating it."""
        p = Path(path)
        if not is_video(p):
            raise VideoError(f"{p.name}: not a video SpineWall can play ({', '.join(VIDEO_EXTS)})")
        if not p.is_file():
            raise VideoError(f"{p.name}: file not found")
        name = clean_name(name or "")
        with self._lock:
            data = dict(self._all())
            same = next((vid for vid, rec in data.items() if isinstance(rec, dict) and rec.get("path") and _key(rec["path"]) == _key(p)), None)
            vid = same or secrets.token_hex(6)
            data[vid] = {"path": str(p.resolve()), "name": None if not name or name == p.stem else name}
            self._save(data)
        return vid, bool(same)

    def rename(self, vid: str, name: str) -> str:
        """Change the displayed name. The file on disk is never touched. An empty name goes back to the file's own name."""
        with self._lock:
            data = dict(self._all())
            rec = data.get(vid)
            if not isinstance(rec, dict):
                raise VideoError("no such video")
            name = clean_name(name)
            stem = Path(rec["path"]).stem
            data[vid] = {**rec, "name": None if not name or name == stem else name}
            self._save(data)
            return data[vid]["name"] or stem

    def remove(self, vid: str) -> None:
        """Forget the video. The file itself is left alone."""
        with self._lock:
            data = dict(self._all())
            if vid not in data:
                raise VideoError("no such video")
            del data[vid]
            self._save(data)

"""Fetch wallpapers from the HoYoverse Asset Archive (the uploads of https://archive.org/details/@bootheidiot).

Nothing here runs until the person opens the "HoYoverse Asset Archive" tab: no thread, no request, no cache on disk. Only the standard library is used.

  Archive.posts(page)      one page of posts (identifier, title, thumbnail)            -> the tab's grid
  Archive.files(id)        the files of one post that SpineWall could use              -> the post's file list
  Fetcher.start(id, names) download the chosen files in a background thread, one at a time, then hand each to `on_file` (the app imports it)

Safety: the manager only ever sends an identifier and file *names*; the URL is built here, and a name is only downloaded if archive.org's own
file list for that post contains it. Names are made safe before they touch the disk (no folders, no "..", no Windows-reserved names).
Downloads resume from a ".part" file, and are checked against the size and md5 archive.org publishes."""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable

from . import __version__
from .videos import VIDEO_EXTS

log = logging.getLogger("spinewall")

ACCOUNT = "bootheidiot"
ACCOUNT_URL = f"https://archive.org/details/@{ACCOUNT}"
ORIGIN = "https://archive.org"
PAGE_SIZE = 48
TIMEOUT = 30
CHUNK = 256 * 1024
MAX_JSON = 16 * 1024 * 1024
ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.\-]{0,199}$")

# How the archive's posts are listed. archive.org has no documented "list a user's uploads by screen name" call, but its search can find everything an account
# uploaded by the account's *uploader* field (the email the account had at upload time). That field is read from the posts below, so nothing personal is stored in the code.
# If the account's email ever changes, new posts carry the new one while old posts keep the old one: put one post from each period in this list (the search covers them all).
SEED_ITEMS = ("1920x-1080-repair-drifting-art-event-animated-wallpaper",)
SKIP_MEDIATYPES = ("collection", "account")


class ArchiveError(Exception):
    pass


class _Cancelled(Exception):
    pass


def kind_of(name: str) -> str | None:
    """What SpineWall can do with a file: "video", "gif" or "spine" (a .spinewall package); None = nothing (a picture, a zip...)."""
    ext = Path(name).suffix.lower()
    if ext == ".gif":
        return "gif"
    if ext in VIDEO_EXTS:
        return "video"
    if ext == ".spinewall":
        return "spine"
    return None


_BAD = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED = {"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)), *(f"lpt{i}" for i in range(1, 10))}


def safe_name(name: str) -> str:
    """A file name that is safe to create: the last path component only, no characters Windows refuses, no reserved device names, not endless."""
    base = _BAD.sub("_", re.split(r"[\\/]", str(name))[-1]).strip(" .")
    if not base:
        base = "file"
    stem, dot, ext = base.rpartition(".")
    if not dot:
        stem, ext = base, ""
    if stem.lower() in _RESERVED:
        stem = "_" + stem
    stem = stem[: max(1, 149 - len(ext))]
    return stem + ("." + ext if ext else "")


def _int(v) -> int:
    try:
        return max(0, int(v))
    except (TypeError, ValueError):
        return 0


class Archive:
    """Talks to archive.org. `opener` is urllib.request.urlopen unless a test hands in a fake."""

    def __init__(self, opener: Callable | None = None):
        self._opener = opener or urllib.request.urlopen
        self._uploaders: list[str] = []

    # ---- plumbing
    def open(self, url: str, headers: dict | None = None):
        req = urllib.request.Request(url, headers={"User-Agent": f"SpineWall/{__version__} (wallpaper archive browser)", **(headers or {})})
        try:
            return self._opener(req, timeout=TIMEOUT)
        except urllib.error.HTTPError as e:
            raise ArchiveError(f"archive.org answered with error {e.code}") from e
        except (urllib.error.URLError, OSError) as e:
            raise ArchiveError(f"Couldn’t reach archive.org ({getattr(e, 'reason', None) or e}). Check your internet connection.") from e

    def _json(self, url: str):
        r = self.open(url)
        try:
            raw = r.read(MAX_JSON + 1)
        except OSError as e:
            raise ArchiveError(f"Couldn’t read the answer from archive.org ({e})") from e
        finally:
            close = getattr(r, "close", None)
            if close:
                close()
        if len(raw) > MAX_JSON:
            raise ArchiveError("archive.org sent an unexpectedly large answer")
        try:
            return json.loads(raw.decode("utf-8", "replace"))
        except ValueError as e:
            raise ArchiveError("archive.org sent an answer SpineWall couldn’t read") from e

    # ---- posts
    @staticmethod
    def post(identifier: str, title: str | None = None) -> dict:
        return {"id": identifier, "title": (str(title).strip() if title else "") or identifier,
                "url": f"{ORIGIN}/details/{urllib.parse.quote(identifier)}", "thumb": f"{ORIGIN}/services/img/{urllib.parse.quote(identifier)}"}

    def uploaders(self) -> list[str]:
        """The uploader accounts the archive's posts carry (the "uploader" field of each SEED_ITEMS post, read once). A seed that can't be read is skipped as long as one works."""
        if not self._uploaders:
            found, err = [], None
            for item in SEED_ITEMS:
                try:
                    js = self._json(f"{ORIGIN}/metadata/{urllib.parse.quote(item)}")
                except ArchiveError as e:
                    err = e
                    continue
                up = ((js or {}).get("metadata") or {}).get("uploader") if isinstance(js, dict) else None
                if isinstance(up, str) and up and up not in found:
                    found.append(up)
            if not found:
                raise err or ArchiveError("archive.org doesn’t show who uploaded the archive’s posts")
            self._uploaders = found
        return self._uploaders

    def posts(self, page: int = 1) -> dict:
        """{"posts": [{id, title, url, thumb}], "page", "total", "more"}. Newest first."""
        page = max(1, int(page))
        who = " OR ".join('"' + u.replace('"', "") + '"' for u in self.uploaders())
        q = urllib.parse.urlencode([("q", f"uploader:({who})"), ("fl[]", "identifier"), ("fl[]", "title"), ("fl[]", "mediatype"), ("sort[]", "addeddate desc"),
                                    ("rows", PAGE_SIZE), ("page", page), ("output", "json")])
        resp = (self._json(f"{ORIGIN}/advancedsearch.php?{q}") or {}).get("response") or {}
        rows, total = [d for d in resp.get("docs") or [] if isinstance(d, dict)], _int(resp.get("numFound"))
        posts = []
        for r in rows:
            ident, mt = str(r.get("identifier") or ""), str(r.get("mediatype") or "")
            if ID_RE.match(ident) and mt not in SKIP_MEDIATYPES:
                title = r.get("title")
                posts.append(self.post(ident, title[0] if isinstance(title, list) and title else title))
        more = page * PAGE_SIZE < total if total else len(rows) >= PAGE_SIZE
        return {"posts": posts, "page": page, "total": total, "more": bool(more)}

    # ---- files of one post
    def files(self, identifier: str) -> dict:
        """{"id", "title", "files": [{name, size, md5, kind}]}: the post's own files (no archive.org-made copies, thumbnails or metadata). kind is None for what SpineWall can't use."""
        if not ID_RE.match(identifier or ""):
            raise ArchiveError("not a valid archive.org post")
        js = self._json(f"{ORIGIN}/metadata/{urllib.parse.quote(identifier)}")
        if not isinstance(js, dict) or not js.get("files"):
            raise ArchiveError("That post wasn’t found on archive.org, or it has no files.")
        meta = js.get("metadata") if isinstance(js.get("metadata"), dict) else {}
        title = meta.get("title")
        out = []
        for f in js["files"]:
            name = str(f.get("name") or "") if isinstance(f, dict) else ""
            if (not name or name.startswith("__ia_") or f.get("source") != "original" or str(f.get("private")).lower() == "true"
                    or name.endswith(("_meta.xml", "_files.xml", "_reviews.xml", "_meta.sqlite", "_archive.torrent"))):
                continue
            out.append({"name": name, "size": _int(f.get("size")), "md5": str(f.get("md5") or "").lower(), "kind": kind_of(name)})
        out.sort(key=lambda f: (f["kind"] is None, f["name"].lower()))
        return {"id": identifier, "title": (title[0] if isinstance(title, list) and title else title) or identifier, "files": out}

    def download_url(self, identifier: str, name: str) -> str:
        return f"{ORIGIN}/download/{urllib.parse.quote(identifier)}/{urllib.parse.quote(name)}"


def _md5(path: Path) -> str:
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


class Fetcher:
    """One download job at a time, in a background thread. `dest()` is the downloads folder; `on_file(path)` is called for every finished file
    (the app imports it) and returns {"ok": bool, "note": str, "error": str}. status() is what the manager polls."""

    def __init__(self, archive: Archive, dest: Callable[[], Path], on_file: Callable[[Path], dict]):
        self.archive, self._dest, self._on_file = archive, dest, on_file
        self._lock = threading.Lock()
        self._job: dict | None = None
        self._n = 0
        self._cancel = threading.Event()

    def status(self) -> dict | None:
        with self._lock:
            return json.loads(json.dumps(self._job)) if self._job else None

    def cancel(self) -> None:
        self._cancel.set()

    def start(self, identifier: str, names: list[str], title: str = "") -> dict:
        if not ID_RE.match(identifier or ""):
            raise ArchiveError("not a valid archive.org post")
        names = list(dict.fromkeys(str(n) for n in names or []))
        if not names:
            raise ArchiveError("Choose at least one file.")
        with self._lock:
            if self._job and self._job["state"] == "running":
                raise ArchiveError("A download is already running. Wait for it to finish or stop it first.")
            self._n += 1
            self._cancel.clear()
            self._job = {"id": self._n, "identifier": identifier, "title": title or identifier, "state": "running", "message": "Checking the post…",
                         "files": [], "total": 0, "done": 0, "fetched": 0, "skipped": 0, "failed": 0, "added": 0, "folder": ""}
            job = self._job
        threading.Thread(target=self._run, args=(job, identifier, names), name="spinewall-archive", daemon=True).start()
        return self.status()

    # ---- the worker
    def _set(self, job: dict, **kw) -> None:
        with self._lock:
            job.update(kw)

    def _run(self, job: dict, identifier: str, names: list[str]) -> None:
        try:
            info = self.archive.files(identifier)
            have = {f["name"]: f for f in info["files"] if f["kind"]}
            folder = Path(self._dest()) / identifier
            try:
                folder.mkdir(parents=True, exist_ok=True)
            except OSError as e:
                raise ArchiveError(f"Can’t save to {folder}: {e.strerror or e}. Pick another folder in Settings.") from e
            todo, used = [], set()
            for n in names:
                f = have.get(n)
                if not f:
                    todo.append({"name": n, "size": 0, "state": "error", "done": 0, "error": "Not offered by this post", "note": ""})
                    continue
                safe, k = safe_name(n), 1
                while safe.lower() in used:                    # two names that end up equal on disk: keep both
                    k += 1
                    stem, dot, ext = safe_name(n).rpartition(".")
                    safe = f"{stem} ({k}){dot}{ext}" if dot else f"{stem or ext} ({k})"
                used.add(safe.lower())
                todo.append({"name": n, "size": f["size"], "md5": f["md5"], "state": "pending", "done": 0, "error": "", "note": "", "_target": folder / safe})
            with self._lock:
                job["files"] = [{k: v for k, v in t.items() if not k.startswith("_") and k != "md5"} for t in todo]
                job["total"], job["folder"] = sum(t["size"] for t in todo if t["state"] == "pending"), str(folder)
                job["failed"] = sum(1 for t in todo if t["state"] == "error")
            for i, t in enumerate(todo):
                if t["state"] != "pending":
                    continue
                if self._cancel.is_set():
                    raise _Cancelled
                self._one(job, i, t, identifier)
            self._finish(job, "done")
        except _Cancelled:
            self._finish(job, "cancelled")
        except ArchiveError as e:
            self._set(job, state="error", message=str(e))
        except Exception as e:                                    # never leave the manager waiting on a job that died
            log.exception("archive download")
            self._set(job, state="error", message=f"Something went wrong: {e}")

    def _finish(self, job: dict, state: str) -> None:
        with self._lock:
            f, s, x, a = job["fetched"], job["skipped"], job["failed"], job["added"]
            bits = [f"{f} downloaded"] if f else []
            bits += [f"{s} already downloaded"] if s else []
            bits += [f"{x} failed"] if x else []
            job["state"] = state
            job["message"] = ("Stopped. " if state == "cancelled" else "") + (", ".join(bits) or "Nothing downloaded") + (f" · {a} added to your library" if a else "")

    def _one(self, job: dict, i: int, t: dict, identifier: str) -> None:
        def upd(**kw):
            with self._lock:
                job["files"][i].update(kw)
        upd(state="downloading")
        self._set(job, message=f"Downloading {t['name']}")
        target: Path = t["_target"]
        try:
            if self._already_there(target, t):
                upd(state="skipped", done=t["size"])
                with self._lock:
                    job["done"] += t["size"]
                    job["skipped"] += 1
            else:
                self._download(job, i, upd, identifier, t, target)
                upd(state="done", done=t["size"])
                with self._lock:
                    job["fetched"] += 1
            res = self._on_file(target) or {}
            if res.get("ok") is False:
                upd(note="Downloaded, but couldn’t be added: " + str(res.get("error") or "unknown error"))
            elif res.get("added"):
                with self._lock:
                    job["added"] += 1
            if res.get("note"):
                upd(note=str(res["note"]))
        except _Cancelled:
            upd(state="pending")
            raise
        except ArchiveError as e:
            upd(state="error", error=str(e))
            with self._lock:
                job["failed"] += 1
        except OSError as e:
            upd(state="error", error=f"Can’t write the file: {e.strerror or e}")
            with self._lock:
                job["failed"] += 1

    @staticmethod
    def _already_there(target: Path, t: dict) -> bool:
        try:
            if not target.is_file() or (t["size"] and target.stat().st_size != t["size"]):
                return False
            return not t.get("md5") or _md5(target) == t["md5"]
        except OSError:
            return False

    def _download(self, job: dict, i: int, upd, identifier: str, t: dict, target: Path) -> None:
        part = target.with_name(target.name + ".part")
        size = t["size"]
        start = part.stat().st_size if part.exists() else 0
        if size and start > size:
            start = 0
        if not (size and start == size):                          # a complete .part only needs checking
            headers = {"Range": f"bytes={start}-"} if start else {}
            try:
                r = self.archive.open(self.archive.download_url(identifier, t["name"]), headers)
            except ArchiveError as e:
                if "416" in str(e):
                    part.unlink(missing_ok=True)                  # stale partial file: next try starts clean
                raise
            try:
                if start and getattr(r, "status", 200) != 206:   # the server ignored Range: start over
                    start = 0
                with open(part, "ab" if start else "wb") as f:
                    with self._lock:
                        job["done"] += start
                    upd(done=start)
                    got = start
                    while True:
                        if self._cancel.is_set():
                            raise _Cancelled                      # the .part stays, so fetching again carries on from here
                        try:
                            chunk = r.read(CHUNK)
                        except OSError as e:
                            raise ArchiveError(f"The connection dropped ({e}). Fetch again to carry on.") from e
                        if not chunk:
                            break
                        f.write(chunk)
                        got += len(chunk)
                        with self._lock:
                            job["done"] += len(chunk)
                            job["files"][i]["done"] = got
            finally:
                close = getattr(r, "close", None)
                if close:
                    close()
        have = part.stat().st_size
        if size and have != size:
            raise ArchiveError(f"Incomplete download ({have} of {size} bytes). Fetch again to carry on.")
        if t.get("md5") and _md5(part) != t["md5"]:
            part.unlink(missing_ok=True)
            raise ArchiveError("The file didn’t match archive.org’s checksum, so it was discarded. Fetch it again.")
        os.replace(part, target)

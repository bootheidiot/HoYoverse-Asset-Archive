"""The wallpaper library: .spinewall files (zips) in one folder, unpacked on demand into a cache the local server serves."""
from __future__ import annotations
import json
import re
import shutil
import threading
import zipfile
from pathlib import Path

FORMAT = 1
MAX_UNPACKED = 6 * 1024 ** 3     # refuse zip bombs


class LibraryError(Exception):
    pass


def slug(name: str) -> str:
    s = re.sub(r"[^\w\-. ]+", "_", name, flags=re.UNICODE).strip(" ._")
    return s or "wallpaper"


def _read_manifest(path: Path) -> dict:
    try:
        with zipfile.ZipFile(path) as z:
            man = json.loads(z.read("wallpaper.json").decode("utf-8"))
    except (zipfile.BadZipFile, KeyError, OSError, ValueError) as e:
        raise LibraryError(f"not a valid .spinewall file ({e})") from e
    if not isinstance(man, dict) or man.get("format") != FORMAT:
        raise LibraryError(f"unsupported wallpaper format {man.get('format') if isinstance(man, dict) else '?'} (this SpineWall reads format {FORMAT})")
    return man


class Library:
    def __init__(self, library_dir: Path, cache_dir: Path):
        self.dir, self.cache = Path(library_dir), Path(cache_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        (self.cache / "pkg").mkdir(parents=True, exist_ok=True)
        (self.cache / "thumb").mkdir(parents=True, exist_ok=True)
        self._meta: dict[str, tuple] = {}
        self._lock = threading.RLock()

    # ---- listing
    def _files(self):
        return sorted((p for p in self.dir.glob("*.spinewall") if p.is_file()), key=lambda p: p.name.lower())

    def list(self) -> list[dict]:
        out, seen = [], set()
        for p in self._files():
            wid = slug(p.stem)
            st = p.stat()
            stamp = (st.st_mtime_ns, st.st_size)
            with self._lock:
                cached = self._meta.get(wid)
                if cached and cached[0] == stamp:
                    entry = cached[1]
                else:
                    try:
                        man = _read_manifest(p)
                        sc = man.get("scene", {})
                        entry = {"id": wid, "name": man.get("name") or p.stem, "ok": True, "error": None, "intro": bool(man.get("intro")),
                                 "w": sc.get("w"), "h": sc.get("h"), "layers": len(sc.get("layers", []))}
                    except LibraryError as e:
                        entry = {"id": wid, "name": p.stem, "ok": False, "error": str(e), "intro": False, "w": None, "h": None, "layers": 0}
                    self._meta[wid] = (stamp, entry)
            if wid in seen:      # two files that slug to the same id: keep the first
                continue
            seen.add(wid)
            out.append({**entry, "file": p.name, "bytes": st.st_size, "mtime": st.st_mtime})
        return out

    def get(self, wid: str) -> dict | None:
        return next((e for e in self.list() if e["id"] == wid), None)

    def _file_for(self, wid: str) -> Path:
        for p in self._files():
            if slug(p.stem) == wid:
                return p
        raise LibraryError(f"no wallpaper called “{wid}”")

    # ---- unpacking (what the local server serves under /pkg/<id>/)
    def ensure_unpacked(self, wid: str) -> Path:
        src = self._file_for(wid)
        st = src.stat()
        stamp = f"{st.st_mtime_ns}:{st.st_size}"
        dest = self.cache / "pkg" / wid
        with self._lock:
            stamp_file = dest / ".stamp"
            if stamp_file.exists() and stamp_file.read_text() == stamp:
                return dest
            _read_manifest(src)
            tmp = self.cache / "pkg" / (wid + ".tmp")
            if tmp.exists():
                shutil.rmtree(tmp, ignore_errors=True)
            tmp.mkdir(parents=True)
            try:
                with zipfile.ZipFile(src) as z:
                    if sum(i.file_size for i in z.infolist()) > MAX_UNPACKED:
                        raise LibraryError("package is unreasonably large")
                    root = tmp.resolve()
                    for info in z.infolist():
                        target = (tmp / info.filename).resolve()
                        if root != target and root not in target.parents:     # zip-slip
                            raise LibraryError(f"unsafe path in package: {info.filename}")
                    z.extractall(tmp)
                (tmp / ".stamp").write_text(stamp)
                if dest.exists():
                    shutil.rmtree(dest, ignore_errors=True)
                tmp.rename(dest)
            except BaseException:
                shutil.rmtree(tmp, ignore_errors=True)
                raise
            self._write_thumb(wid, dest)
        return dest

    def _write_thumb(self, wid: str, unpacked: Path) -> None:
        pv = unpacked / "preview.jpg"
        if pv.exists():
            shutil.copyfile(pv, self.cache / "thumb" / (wid + ".jpg"))

    def thumb_path(self, wid: str) -> Path | None:
        """Preview image for the manager; extracted from the zip without unpacking everything."""
        t = self.cache / "thumb" / (wid + ".jpg")
        try:
            src = self._file_for(wid)
            if not t.exists() or t.stat().st_mtime < src.stat().st_mtime:
                with zipfile.ZipFile(src) as z:
                    t.write_bytes(z.read("preview.jpg"))
        except (LibraryError, KeyError, OSError, zipfile.BadZipFile):
            return t if t.exists() else None
        return t

    # ---- changes
    def import_file(self, path: str | Path) -> str:
        path = Path(path)
        _read_manifest(path)
        if path.parent.resolve() == self.dir.resolve():
            return slug(path.stem)
        base, n, dest = slug(path.stem), 1, None
        while True:
            dest = self.dir / (base + ("" if n == 1 else f" ({n})") + ".spinewall")
            if not dest.exists():
                break
            n += 1
        tmp = dest.with_suffix(".part")
        shutil.copyfile(path, tmp)
        tmp.replace(dest)
        return slug(dest.stem)

    def import_upload(self, name: str, tmp_path: str | Path, replace: bool = True) -> str:
        """Add a package that was uploaded to a temp file (by Spine Studio). Same name = same wallpaper, so it's replaced (re-export to update)."""
        tmp_path = Path(tmp_path)
        _read_manifest(tmp_path)                       # raises LibraryError for anything that isn't a valid package
        base = slug(name)
        with self._lock:
            n, dest = 1, None
            while True:
                dest = self.dir / (base + ("" if n == 1 else f" ({n})") + ".spinewall")
                if replace or not dest.exists():
                    break
                n += 1
            part = dest.with_suffix(".part")
            shutil.copyfile(tmp_path, part)
            part.replace(dest)
            self._meta.pop(slug(dest.stem), None)
        return slug(dest.stem)

    def delete(self, wid: str) -> None:
        with self._lock:
            self._file_for(wid).unlink()
            shutil.rmtree(self.cache / "pkg" / wid, ignore_errors=True)
            (self.cache / "thumb" / (wid + ".jpg")).unlink(missing_ok=True)
            self._meta.pop(wid, None)

    def fingerprint(self) -> tuple:
        """Cheap change detector for the watcher thread."""
        return tuple((p.name, p.stat().st_mtime_ns, p.stat().st_size) for p in self._files())

"""Tests for the parts that don't need a GUI: settings, library (import / unpack / safety) and the local server. Run: python -m pytest tests"""
import json
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

import pytest

from spinewall.library import Library, LibraryError, slug
from spinewall.server import Server
from spinewall.settings import DEFAULTS, Settings


def make_pkg(path: Path, name="Test scene", fmt=1, intro=False, extra=None):
    man = {"format": fmt, "name": name, "intro": intro, "pma": False, "rigs": [], "images": [],
           "scene": {"w": 2500, "h": 1080, "timeline": None, "layers": [{"id": "a"}, {"id": "b"}]}}
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("wallpaper.json", json.dumps(man))
        z.writestr("preview.jpg", b"\xff\xd8fakejpeg")
        z.writestr("assets/images/0_x.png", b"png")
        for k, v in (extra or {}).items():
            z.writestr(k, v)
    return path


@pytest.fixture
def lib(tmp_path):
    return Library(tmp_path / "library", tmp_path / "cache")


def test_settings_roundtrip_and_corruption(tmp_path):
    f = tmp_path / "s.json"
    s = Settings(f)
    assert s.get("fps_cap") == DEFAULTS["fps_cap"]
    s.set("fps_cap", 60)
    s.set_wall_opt("w1", "intro", False)
    s2 = Settings(f)
    assert s2.get("fps_cap") == 60 and s2.wall_opt("w1", "intro", True) is False
    f.write_text("{not json")
    assert Settings(f).get("fit") == "fill"          # corrupt file -> defaults, no crash
    with pytest.raises(KeyError):
        s.set("nope", 1)


def test_list_import_and_metadata(lib, tmp_path):
    (tmp_path / "elsewhere").mkdir()
    src = make_pkg(tmp_path / "elsewhere" / "My Wall.spinewall", name="My Wall", intro=True)
    wid = lib.import_file(src)
    assert wid == slug("My Wall")
    (e,) = lib.list()
    assert e["name"] == "My Wall" and e["ok"] and e["intro"] and (e["w"], e["h"], e["layers"]) == (2500, 1080, 2)
    again = lib.import_file(src)                       # same name again: gets its own slot, never overwrites
    assert again != wid and len(lib.list()) == 2


def test_broken_and_future_packages_are_reported_not_fatal(lib):
    (lib.dir / "junk.spinewall").write_bytes(b"not a zip")
    make_pkg(lib.dir / "future.spinewall", fmt=99)
    ents = {e["id"]: e for e in lib.list()}
    assert not ents["junk"]["ok"] and "not a valid" in ents["junk"]["error"]
    assert not ents["future"]["ok"] and "unsupported" in ents["future"]["error"]
    with pytest.raises(LibraryError):
        lib.ensure_unpacked("junk")


def test_unpack_is_cached_and_refreshed_when_the_file_changes(lib):
    p = make_pkg(lib.dir / "a.spinewall")
    d = lib.ensure_unpacked("a")
    assert (d / "wallpaper.json").exists() and (d / "assets/images/0_x.png").read_bytes() == b"png"
    assert (lib.cache / "thumb" / "a.jpg").exists()
    stamp = (d / ".stamp").read_text()
    assert lib.ensure_unpacked("a") == d and (d / ".stamp").read_text() == stamp
    make_pkg(p, name="Changed", extra={"assets/new.txt": "x"})
    d2 = lib.ensure_unpacked("a")
    assert (d2 / "assets/new.txt").exists() and (d2 / ".stamp").read_text() != stamp


def test_zip_slip_is_refused(lib, tmp_path):
    make_pkg(lib.dir / "evil.spinewall", extra={"../../escaped.txt": "boom"})
    with pytest.raises(LibraryError):
        lib.ensure_unpacked("evil")
    assert not (tmp_path / "escaped.txt").exists() and not list(lib.cache.rglob("escaped.txt"))
    assert not (lib.cache / "pkg" / "evil").exists() and not (lib.cache / "pkg" / "evil.tmp").exists()


def test_delete_removes_everything(lib):
    make_pkg(lib.dir / "gone.spinewall")
    lib.ensure_unpacked("gone")
    lib.delete("gone")
    assert not lib.list() and not (lib.cache / "pkg" / "gone").exists() and not (lib.cache / "thumb" / "gone.jpg").exists()


def test_fingerprint_changes_when_files_do(lib):
    f0 = lib.fingerprint()
    make_pkg(lib.dir / "n.spinewall")
    assert lib.fingerprint() != f0


@pytest.fixture
def server(tmp_path):
    (tmp_path / "player").mkdir()
    (tmp_path / "player" / "index.html").write_text("<html>hi</html>")
    (tmp_path / "player" / "a.js").write_text("1")
    (tmp_path / "pkg" / "w").mkdir(parents=True)
    (tmp_path / "pkg" / "w" / "atlas.atlas").write_text("page.png")
    (tmp_path / "secret.txt").write_text("nope")
    s = Server({"player": tmp_path / "player", "pkg": tmp_path / "pkg"}).start()
    yield s
    s.stop()


def get(url, host=None):
    req = urllib.request.Request(url)
    if host:
        req.add_header("Host", host)
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, b""


def test_server_serves_routes_with_right_types(server):
    st, h, body = get(server.url("player/index.html"))
    assert st == 200 and body == b"<html>hi</html>" and h["Cache-Control"] == "no-store"
    assert "javascript" in get(server.url("player/a.js"))[1]["Content-Type"]
    assert get(server.url("pkg/w/atlas.atlas"))[0] == 200


@pytest.mark.parametrize("p", ["../secret.txt", "player/../../secret.txt", "player/%2e%2e/secret.txt", "player/..%2fsecret.txt", "nothere/x", "secret.txt"])
def test_server_blocks_traversal_and_unknown_routes(server, p):
    assert get(server.url(p))[0] == 404


def test_server_rejects_foreign_host_header(server):
    assert get(server.url("player/index.html"), host="evil.example.com")[0] == 403
    assert get(server.url("player/index.html"), host=f"localhost:{server.port}")[0] == 200

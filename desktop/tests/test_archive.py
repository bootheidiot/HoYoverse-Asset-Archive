"""The HoYoverse Asset Archive tab's backend: listing posts, listing a post's files, resumable verified downloads, and the import into the library.
archive.org is never contacted: a fake `opener` stands in for urllib's."""
import hashlib
import io
import json
import threading
import time
import urllib.error
import urllib.parse
from pathlib import Path

import pytest

from spinewall import archive
from spinewall.app import Api, App
from spinewall.archive import Archive, ArchiveError, Fetcher, kind_of, safe_name
from tests.test_core import make_pkg

VIDEO = bytes(range(256)) * 600                    # 153 600 bytes
md5 = lambda b: hashlib.md5(b).hexdigest()


class Resp:
    def __init__(self, data: bytes, status=200):
        self.b, self.status = io.BytesIO(data), status

    def read(self, n=-1):
        return self.b.read(n)

    def close(self):
        pass


class Net:
    """Routes: url prefix -> bytes (JSON is dumped), an exception to raise, or a callable(headers) -> Resp. Range requests are honoured unless `ranges` is False."""

    def __init__(self):
        self.routes, self.calls, self.ranges = {}, [], True

    def __call__(self, req, timeout=None):
        url, headers = req.full_url, dict(req.header_items())
        self.calls.append((url, headers))
        for prefix, val in self.routes.items():
            if url.startswith(prefix):
                break
        else:
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
        if isinstance(val, Exception):
            raise val
        if callable(val):
            return val(headers)
        data = json.dumps(val).encode() if isinstance(val, (dict, list)) else val
        rng = headers.get("Range")
        if rng and self.ranges:
            return Resp(data[int(rng[6:].split("-")[0]):], 206)
        return Resp(data)

    def urls(self, part):
        return [u for u, _ in self.calls if part in u]


def meta(files, title="Version 5.0 Wallpapers"):
    return {"metadata": {"title": title}, "files": files}


def f(name, data=b"", source="original", **kw):
    return {"name": name, "source": source, "size": str(len(data)), "md5": md5(data), **kw}


@pytest.fixture
def net():
    return Net()


@pytest.fixture
def arc(net):
    return Archive(net)


def wait(fetcher, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        j = fetcher.status()
        if j and j["state"] != "running":
            return j
        time.sleep(0.02)
    raise AssertionError("the job never finished: " + str(fetcher.status()))


@pytest.fixture
def fetcher(arc, tmp_path):
    got = []
    ft = Fetcher(arc, lambda: tmp_path / "dl", lambda p: got.append(p) or {"ok": True, "added": True})
    ft.got = got
    return ft


# ---------------------------------------------------------------- small helpers
def test_kind_of():
    assert kind_of("a.MP4") == "video" and kind_of("a.webm") == "video" and kind_of("a.gif") == "gif" and kind_of("a.spinewall") == "spine"
    assert kind_of("a.png") is None and kind_of("a.zip") is None and kind_of("noext") is None


@pytest.mark.parametrize("raw,expect", [
    ("../../evil.mp4", "evil.mp4"), ("a/b\\c.mp4", "c.mp4"), ("we:ird*na?me.mp4", "we_ird_na_me.mp4"), ("CON.mp4", "_CON.mp4"),
    ("  .. ", "file"), ("", "file"), ("trailing.dot.", "trailing.dot"), ("Rain & Fire (v2).webm", "Rain & Fire (v2).webm"),
])
def test_safe_name(raw, expect):
    assert safe_name(raw) == expect


def test_safe_name_limits_length_and_keeps_the_extension():
    n = safe_name("x" * 400 + ".mp4")
    assert len(n) <= 150 and n.endswith(".mp4")


# ---------------------------------------------------------------- listing posts
SEED = "https://archive.org/metadata/" + archive.SEED_ITEMS[0]
SEARCH = "https://archive.org/advancedsearch.php"


def docs(rows, total=None):
    return {"response": {"numFound": total if total is not None else len(rows), "docs": rows}}


def listing(net, rows, total=None, uploader="me@example.org"):
    net.routes[SEED] = {"metadata": {"uploader": uploader}, "files": []}
    net.routes[SEARCH] = docs(rows, total)


def test_posts_are_found_by_the_uploader_account(arc, net):
    listing(net, [
        {"identifier": "genshin-5-0", "title": "Genshin 5.0", "mediatype": "movies"},
        {"identifier": "a-collection", "title": "A collection", "mediatype": "collection"},
        {"identifier": "../bad id", "title": "Nope", "mediatype": "movies"},
        {"identifier": "no-title"},
        {"identifier": "listed", "title": ["Title in a list"]},
    ])
    r = arc.posts(1)
    assert [p["id"] for p in r["posts"]] == ["genshin-5-0", "no-title", "listed"]
    assert r["posts"][0]["thumb"] == "https://archive.org/services/img/genshin-5-0" and r["posts"][0]["title"] == "Genshin 5.0"
    assert r["posts"][1]["title"] == "no-title" and r["posts"][2]["title"] == "Title in a list"
    assert r["more"] is False and r["total"] == 5
    assert 'uploader:("me@example.org")' in urllib.parse.unquote_plus(net.urls("advancedsearch")[0])
    assert "SpineWall" in net.calls[0][1]["User-agent"]


def test_the_uploader_is_read_once_and_every_seed_counts(arc, net, monkeypatch):
    monkeypatch.setattr(archive, "SEED_ITEMS", ("old-post", "new-post", "broken-post"))
    net.routes["https://archive.org/metadata/old-post"] = {"metadata": {"uploader": "old@example.org"}}
    net.routes["https://archive.org/metadata/new-post"] = {"metadata": {"uploader": "new@example.org"}}
    net.routes["https://archive.org/metadata/broken-post"] = urllib.error.HTTPError("u", 500, "x", {}, None)
    net.routes[SEARCH] = docs([{"identifier": "p1"}])
    arc.posts(1)
    arc.posts(2)
    assert 'uploader:("old@example.org" OR "new@example.org")' in urllib.parse.unquote_plus(net.urls("advancedsearch")[0])
    assert len(net.urls("/metadata/")) == 3                          # not re-read for the second page


def test_posts_paging(arc, net):
    listing(net, [{"identifier": f"p{i}"} for i in range(archive.PAGE_SIZE)], total=100)
    assert arc.posts(1)["more"] is True
    assert arc.posts(2)["more"] is True and arc.posts(3)["more"] is False
    assert "page=2" in net.urls("advancedsearch")[1]


def test_no_posts_is_an_empty_list_not_an_error(arc, net):
    listing(net, [], total=0)
    assert arc.posts(1)["posts"] == []


def test_no_uploader_on_any_seed_post_is_a_readable_error(arc, net):
    net.routes[SEED] = {"metadata": {"title": "no uploader here"}}
    with pytest.raises(ArchiveError, match="who uploaded"):
        arc.posts(1)


def test_posts_offline_is_a_readable_error(arc, net):
    net.routes["https://archive.org/"] = urllib.error.URLError("no route")
    with pytest.raises(ArchiveError, match="Couldn’t reach archive.org"):
        arc.posts(1)


def test_garbage_answers_are_errors_not_crashes(arc, net):
    net.routes["https://archive.org/"] = b"<html>maintenance</html>"
    with pytest.raises(ArchiveError):
        arc.posts(1)


# ---------------------------------------------------------------- one post's files
def test_files_keep_only_the_posts_own_usable_things(arc, net):
    net.routes["https://archive.org/metadata/ok-1"] = meta([
        f("b.mp4", b"1"), f("a.gif", b"2"), f("art.png", b"3"), f("z.spinewall", b"4"),
        f("b.mp4.ia.mp4", b"5", source="derivative"), f("__ia_thumb.jpg", b"6"), f("ok-1_meta.xml", b"7"), f("ok-1_files.xml", b"8"),
        f("secret.mp4", b"9", private="true"),
    ])
    r = arc.files("ok-1")
    assert r["title"] == "Version 5.0 Wallpapers"
    assert [(x["name"], x["kind"]) for x in r["files"]] == [("a.gif", "gif"), ("b.mp4", "video"), ("z.spinewall", "spine"), ("art.png", None)]
    assert r["files"][1]["size"] == 1 and r["files"][1]["md5"] == md5(b"1")


def test_files_of_a_missing_post_or_a_bad_identifier(arc, net):
    net.routes["https://archive.org/metadata/gone"] = {}
    with pytest.raises(ArchiveError, match="wasn’t found"):
        arc.files("gone")
    with pytest.raises(ArchiveError):
        arc.files("../etc/passwd")
    assert not net.urls("passwd")


# ---------------------------------------------------------------- downloading
def serve(net, files, ident="post-1"):
    net.routes[f"https://archive.org/metadata/{ident}"] = meta([f(n, d) for n, d in files.items()])
    for n, d in files.items():
        net.routes[f"https://archive.org/download/{ident}/{urllib.parse.quote(n)}"] = d


def test_fetch_downloads_verifies_and_hands_each_file_over(fetcher, net, tmp_path):
    serve(net, {"Rain.mp4": VIDEO, "Loop.gif": b"GIF89a" + b"x" * 50, "skipme.mp4": b"not asked for"})
    fetcher.start("post-1", ["Rain.mp4", "Loop.gif"], "Post")
    j = wait(fetcher)
    assert j["state"] == "done" and (j["fetched"], j["failed"], j["added"]) == (2, 0, 2)
    assert (tmp_path / "dl" / "post-1" / "Rain.mp4").read_bytes() == VIDEO
    assert sorted(p.name for p in fetcher.got) == ["Loop.gif", "Rain.mp4"]
    assert not list((tmp_path / "dl").rglob("*.part"))
    assert not net.urls("skipme")                                   # only what was chosen is fetched
    assert j["total"] == j["done"] == len(VIDEO) + 56 and "2 downloaded" in j["message"]


def test_a_file_the_post_does_not_have_is_refused_without_a_request(fetcher, net):
    serve(net, {"Rain.mp4": VIDEO, "art.png": b"png"})
    fetcher.start("post-1", ["../../escape.mp4", "art.png", "Rain.mp4"])
    j = wait(fetcher)
    by = {x["name"]: x for x in j["files"]}
    assert by["../../escape.mp4"]["state"] == "error" and by["art.png"]["state"] == "error" and by["Rain.mp4"]["state"] == "done"
    assert not net.urls("escape") and not net.urls("art.png") and j["failed"] == 2


def test_hostile_post_file_names_stay_inside_the_post_folder(fetcher, net, tmp_path):
    name = "..\\..\\sneaky.mp4"
    net.routes["https://archive.org/metadata/post-1"] = meta([f(name, VIDEO)])
    net.routes["https://archive.org/download/post-1/"] = VIDEO
    fetcher.start("post-1", [name])
    wait(fetcher)
    assert [p.relative_to(tmp_path).as_posix() for p in fetcher.got] == ["dl/post-1/sneaky.mp4"]


def test_names_that_collide_on_disk_both_survive(fetcher, net, tmp_path):
    net.routes["https://archive.org/metadata/post-1"] = meta([f("a/x.mp4", b"one"), f("b/x.mp4", b"two!")])
    net.routes["https://archive.org/download/post-1/a"] = b"one"
    net.routes["https://archive.org/download/post-1/b"] = b"two!"
    fetcher.start("post-1", ["a/x.mp4", "b/x.mp4"])
    j = wait(fetcher)
    assert j["fetched"] == 2 and sorted(p.name for p in (tmp_path / "dl" / "post-1").iterdir()) == ["x (2).mp4", "x.mp4"]


def test_fetching_again_skips_what_is_already_there(fetcher, net):
    serve(net, {"Rain.mp4": VIDEO})
    fetcher.start("post-1", ["Rain.mp4"])
    wait(fetcher)
    n = len(net.urls("/download/"))
    fetcher.start("post-1", ["Rain.mp4"])
    j = wait(fetcher)
    assert j["skipped"] == 1 and j["fetched"] == 0 and len(net.urls("/download/")) == n          # no second download
    assert len(fetcher.got) == 2                                                                  # but it is offered to the library again (the app decides if it is new)


def test_a_damaged_existing_file_is_fetched_again(fetcher, net, tmp_path):
    serve(net, {"Rain.mp4": VIDEO})
    d = tmp_path / "dl" / "post-1"
    d.mkdir(parents=True)
    (d / "Rain.mp4").write_bytes(VIDEO[:-1] + b"X")                 # same size, wrong content
    fetcher.start("post-1", ["Rain.mp4"])
    j = wait(fetcher)
    assert j["fetched"] == 1 and (d / "Rain.mp4").read_bytes() == VIDEO


def test_an_interrupted_download_resumes(fetcher, net, tmp_path):
    serve(net, {"Rain.mp4": VIDEO})
    d = tmp_path / "dl" / "post-1"
    d.mkdir(parents=True)
    (d / "Rain.mp4.part").write_bytes(VIDEO[:50_000])
    fetcher.start("post-1", ["Rain.mp4"])
    j = wait(fetcher)
    assert j["state"] == "done" and (d / "Rain.mp4").read_bytes() == VIDEO
    assert net.calls[-1][1]["Range"] == "bytes=50000-" and j["done"] == j["total"]


def test_a_server_that_ignores_range_restarts_cleanly(fetcher, net, tmp_path):
    serve(net, {"Rain.mp4": VIDEO})
    net.ranges = False
    d = tmp_path / "dl" / "post-1"
    d.mkdir(parents=True)
    (d / "Rain.mp4.part").write_bytes(b"stale" * 100)
    fetcher.start("post-1", ["Rain.mp4"])
    assert wait(fetcher)["state"] == "done" and (d / "Rain.mp4").read_bytes() == VIDEO


def test_a_checksum_mismatch_is_discarded_and_reported(fetcher, net, tmp_path):
    net.routes["https://archive.org/metadata/post-1"] = meta([{**f("Rain.mp4", VIDEO), "md5": "0" * 32}])
    net.routes["https://archive.org/download/post-1/"] = VIDEO
    fetcher.start("post-1", ["Rain.mp4"])
    j = wait(fetcher)
    assert j["failed"] == 1 and "checksum" in j["files"][0]["error"] and not fetcher.got
    assert not list((tmp_path / "dl").rglob("Rain.mp4*"))


def test_a_short_download_is_not_kept(fetcher, net, tmp_path):
    net.routes["https://archive.org/metadata/post-1"] = meta([f("Rain.mp4", VIDEO)])
    net.routes["https://archive.org/download/post-1/"] = VIDEO[:1000]
    fetcher.start("post-1", ["Rain.mp4"])
    j = wait(fetcher)
    assert j["failed"] == 1 and "Incomplete" in j["files"][0]["error"] and not (tmp_path / "dl" / "post-1" / "Rain.mp4").exists()


def test_one_failure_does_not_stop_the_rest(fetcher, net):
    serve(net, {"a.mp4": b"aaa", "b.mp4": b"bbb"})
    net.routes["https://archive.org/download/post-1/a.mp4"] = urllib.error.HTTPError("u", 503, "x", {}, None)
    fetcher.start("post-1", ["a.mp4", "b.mp4"])
    j = wait(fetcher)
    assert (j["fetched"], j["failed"]) == (1, 1) and "503" in j["files"][0]["error"] and j["files"][1]["state"] == "done"


def test_only_one_job_at_a_time_and_stop_keeps_the_partial_file(arc, net, tmp_path):
    gate = threading.Event()

    def slow(headers):
        r = Resp(VIDEO)
        real = r.read
        calls = []

        def read(n=-1):
            if calls:
                gate.wait(5)
            calls.append(1)
            return real(1000)
        r.read = read
        return r
    net.routes["https://archive.org/metadata/post-1"] = meta([f("Rain.mp4", VIDEO)])
    net.routes["https://archive.org/download/post-1/"] = slow
    ft = Fetcher(arc, lambda: tmp_path / "dl", lambda p: {"ok": True})
    ft.start("post-1", ["Rain.mp4"])
    with pytest.raises(ArchiveError, match="already running"):
        ft.start("post-1", ["Rain.mp4"])
    time.sleep(0.2)
    ft.cancel()
    gate.set()
    j = wait(ft)
    assert j["state"] == "cancelled" and "Stopped" in j["message"]
    assert (tmp_path / "dl" / "post-1" / "Rain.mp4.part").exists() and not (tmp_path / "dl" / "post-1" / "Rain.mp4").exists()
    net.routes["https://archive.org/download/post-1/"] = VIDEO
    ft.start("post-1", ["Rain.mp4"])
    assert wait(ft)["state"] == "done"                              # and starting again afterwards works (resuming the .part)


def test_start_validates_its_input(fetcher):
    with pytest.raises(ArchiveError):
        fetcher.start("../x", ["a.mp4"])
    with pytest.raises(ArchiveError, match="at least one"):
        fetcher.start("post-1", [])
    assert fetcher.status() is None


def test_an_unwritable_folder_is_a_readable_error(arc, net, tmp_path):
    serve(net, {"Rain.mp4": VIDEO})
    blocker = tmp_path / "blocker"
    blocker.write_text("a file where a folder should be")
    ft = Fetcher(arc, lambda: blocker, lambda p: {"ok": True})
    ft.start("post-1", ["Rain.mp4"])
    j = wait(ft)
    assert j["state"] == "error" and "Pick another folder" in j["message"]


def test_a_failing_import_is_reported_on_the_file(arc, net, tmp_path):
    serve(net, {"Rain.mp4": VIDEO})
    ft = Fetcher(arc, lambda: tmp_path / "dl", lambda p: {"ok": False, "error": "boom"})
    ft.start("post-1", ["Rain.mp4"])
    j = wait(ft)
    assert j["fetched"] == 1 and j["added"] == 0 and "boom" in j["files"][0]["note"]


# ---------------------------------------------------------------- inside the app
@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("SPINEWALL_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("SPINEWALL_LIBRARY", raising=False)
    a = App(windowed=True, tray=False)
    a.settings.set("download_dir", str(tmp_path / "Downloaded"))
    yield a
    a.server.stop()


def test_nothing_runs_until_the_tab_is_used(tmp_path, monkeypatch):
    monkeypatch.setenv("SPINEWALL_HOME", str(tmp_path / "home"))
    monkeypatch.setattr(archive.urllib.request, "urlopen", lambda *a, **k: pytest.fail("the app contacted archive.org by itself"))
    a = App(windowed=True, tray=False)
    try:
        assert a.fetcher.status() is None and not [t for t in threading.enumerate() if t.name == "spinewall-archive"]
        Api(a).state()                                              # the manager's one-second poll doesn't touch the archive either
    finally:
        a.server.stop()


def test_default_downloads_folder_is_next_to_the_program(tmp_path, monkeypatch):
    monkeypatch.setenv("SPINEWALL_HOME", str(tmp_path / "home"))
    a = App(windowed=True, tray=False)
    try:
        assert a.download_path().name == "Downloaded Wallpapers" and a.download_path().parent == archive.Path(__file__).resolve().parent.parent
        assert Api(a).state()["download_default"] is True
        assert not a.download_path().exists()                       # asking where downloads go never creates the folder: only a download does
    finally:
        a.server.stop()


def test_read_only_program_folder_falls_back_to_the_data_folder(tmp_path, monkeypatch):
    monkeypatch.setenv("SPINEWALL_HOME", str(tmp_path / "home"))
    ro = tmp_path / "ro"
    monkeypatch.setattr("spinewall.paths.default_download_dir", lambda: ro / "Downloaded Wallpapers")
    monkeypatch.setattr(App, "_can_create_in", staticmethod(lambda d: d != ro / "Downloaded Wallpapers"))
    a = App(windowed=True, tray=False)
    try:
        assert a.download_path() == tmp_path / "home" / "Downloaded Wallpapers"
    finally:
        a.server.stop()


def test_changing_and_resetting_the_downloads_folder(app, tmp_path):
    new = tmp_path / "Elsewhere" / "Walls"
    assert app.change_download_dir(str(new)) == str(new) and new.is_dir() and app.download_path() == new
    assert Api(app).state()["download_dir"] == str(new) and Api(app).state()["download_default"] is False
    app.change_download_dir(None)
    assert app.settings.get("download_dir") is None and app.download_path() == app.default_download_path()
    bad = tmp_path / "file"
    bad.write_text("x")
    r = Api(app).set_download_dir(str(bad / "sub"))
    assert r["ok"] is False and "can't write" in r["error"].lower()


def test_downloaded_video_is_registered_in_place_once(app, tmp_path):
    p = tmp_path / "Downloaded" / "post-1" / "Rain.mp4"
    p.parent.mkdir(parents=True)
    p.write_bytes(VIDEO)
    r = app.import_downloaded(p)
    assert r["added"] and [e["path"] for e in app.videos.list()] == [str(p.resolve())]
    vid = app.videos.list()[0]["id"]
    app.videos.rename(vid, "My name")
    r2 = app.import_downloaded(p)                                   # fetched again: not duplicated, and the person's rename survives
    assert r2["added"] is False and len(app.videos.list()) == 1 and app.videos.get(vid)["name"] == "My name"


def test_downloaded_spinewall_package_is_copied_into_the_library_once(app, tmp_path):
    (tmp_path / "Downloaded" / "post-1").mkdir(parents=True)
    p = make_pkg(tmp_path / "Downloaded" / "post-1" / "Scene.spinewall", name="Scene")
    assert app.import_downloaded(p)["added"] and [e["id"] for e in app.lib.list()] == ["Scene"]
    assert app.import_downloaded(p)["added"] is False and len(app.lib.list()) == 1 and p.exists()


def test_downloaded_junk_is_reported_not_imported(app, tmp_path):
    p = tmp_path / "bad.spinewall"
    p.write_bytes(b"nope")
    r = app.import_downloaded(p)
    assert r["ok"] is False and not app.lib.list()


def test_api_round_trip_and_offline_message(app, net):
    app.archive = Archive(net)
    app.fetcher.archive = app.archive
    api = Api(app)
    listing(net, [{"identifier": "post-1", "title": "Post one"}])
    assert api.archive_posts(1)["posts"][0]["id"] == "post-1"
    serve(net, {"Rain.mp4": VIDEO})
    assert api.archive_files("post-1")["files"][0]["kind"] == "video"
    assert api.archive_fetch("post-1", "Post one", ["Rain.mp4"])["job"]["state"] in ("running", "done")
    j = wait(app.fetcher)
    assert j["added"] == 1 and [e["name"] for e in app.videos.list()] == ["Rain"]
    assert api.archive_fetch("post-1", "x", [])["ok"] is False
    net.routes["https://archive.org/"] = urllib.error.URLError("offline")
    net.routes = {"https://archive.org/": urllib.error.URLError("offline")}
    r = api.archive_posts(1)
    assert r["ok"] is False and "internet" in r["error"]


def test_open_external_only_opens_archive_org(app, monkeypatch):
    opened = []
    monkeypatch.setattr("webbrowser.open", lambda u: opened.append(u))
    api = Api(app)
    assert api.open_external("https://archive.org/details/@bootheidiot")["ok"] is True
    assert api.open_external("https://evil.example/https://archive.org/")["ok"] is False
    assert api.open_external("file:///C:/Windows/System32/calc.exe")["ok"] is False
    assert opened == ["https://archive.org/details/@bootheidiot"]

"""Video wallpapers: registered in place (never copied), streamed with Range support, named / renamed / removed without touching the file."""
import http.client
from pathlib import Path

import pytest

from spinewall.app import App
from spinewall.library import LibraryError
from spinewall.videos import VideoError, VideoLibrary, is_video
from tests.test_core import make_pkg

DATA = bytes(range(256)) * 400          # 102 400 bytes


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("SPINEWALL_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("SPINEWALL_LIBRARY", raising=False)
    a = App(windowed=True, tray=False)
    yield a
    a.server.stop()


@pytest.fixture
def clip(tmp_path):
    d = tmp_path / "My Videos"
    d.mkdir()
    p = d / "Night Rain.mp4"
    p.write_bytes(DATA)
    return p


def get(app, path, headers=None, method="GET"):
    c = http.client.HTTPConnection("127.0.0.1", app.server.port, timeout=10)
    c.request(method, path, headers=headers or {})
    r = c.getresponse()
    body = r.read()
    out = (r.status, dict(r.getheaders()), body)
    c.close()
    return out


def test_is_video():
    assert is_video("a.MP4") and is_video("x/y.webm") and not is_video("a.spinewall") and not is_video("a.txt")


def test_add_registers_in_place_without_copying(app, clip, tmp_path):
    vid, existed = app.videos.add(clip, "Rainy night")
    assert not existed
    (e,) = app.videos.list()
    assert e["id"] == vid and e["name"] == "Rainy night" and e["orig_name"] == "Night Rain" and e["ok"] and e["bytes"] == len(DATA) and e["kind"] == "video"
    assert Path(e["path"]) == clip.resolve()
    assert not list(app.lib.dir.iterdir())                                           # nothing was copied into the library
    assert not any(p.suffix == ".mp4" for p in (tmp_path / "home").rglob("*"))      # ...or anywhere under SpineWall's own folder


def test_default_name_is_the_file_name_and_survives_restart(app, clip, tmp_path, monkeypatch):
    vid, _ = app.videos.add(clip, "")
    assert app.videos.get(vid)["name"] == "Night Rain"
    app.videos.rename(vid, "Cozy")
    again = App(windowed=True, tray=False)
    try:
        assert again.videos.get(vid)["name"] == "Cozy"
    finally:
        again.server.stop()


def test_adding_the_same_file_twice_renames_instead_of_duplicating(app, clip):
    a, _ = app.videos.add(clip, "One")
    b, existed = app.videos.add(clip, "Two")
    assert a == b and existed and len(app.videos.list()) == 1 and app.videos.get(a)["name"] == "Two"


def test_rename_and_reset_never_touch_the_file(app, clip):
    vid, _ = app.videos.add(clip, "x")
    assert app.rename_wallpaper(vid, "  Calm \n  loop ") == "Calm loop"
    assert app.rename_wallpaper(vid, "") == "Night Rain"
    assert clip.exists() and clip.read_bytes() == DATA
    with pytest.raises(ValueError):
        app.rename_wallpaper("nope", "x")


def test_remove_forgets_the_video_but_keeps_the_file(app, clip):
    vid, _ = app.videos.add(clip, "x")
    app.set_wallpaper(vid)
    app.clear_wallpaper(vid)
    app.videos.remove(vid)
    assert app.videos.list() == [] and clip.exists() and app.wallpaper_for(app.selected_monitor()) is None
    with pytest.raises(VideoError):
        app.videos.remove(vid)


def test_rejects_non_videos_and_missing_files(app, tmp_path):
    t = tmp_path / "notes.txt"
    t.write_text("x")
    with pytest.raises(VideoError):
        app.videos.add(t)
    with pytest.raises(VideoError):
        app.videos.add(tmp_path / "gone.mp4")


def test_a_video_can_be_the_wallpaper_and_gets_the_video_player(app, clip):
    vid, _ = app.videos.add(clip, "Rain")
    app.set_wallpaper(vid)
    mon = app.selected_monitor()
    assert app.wallpaper_for(mon) == vid and app.entry(vid)["kind"] == "video" and app.name_of(app.entry(vid)) == "Rain"
    url = app._player_url(vid, mon)
    assert "/player/video.html?" in url and f"src=%2Fmedia%2F{vid}" in url and "fit=fill" in url
    app.set_playback(vid, "fit", "fit", mon)
    assert "fit=fit" in app._player_url(vid, mon)
    app._prune_missing()
    assert app.wallpaper_for(mon) == vid                                               # a video is not pruned like a vanished package


def test_missing_file_is_reported_and_comes_back(app, clip):
    vid, _ = app.videos.add(clip, "Rain")
    app.set_wallpaper(vid)
    clip.rename(clip.with_name("moved.mp4"))
    e = app.videos.get(vid)
    assert not e["ok"] and "not found" in e["error"].lower() and not app._playable(vid)
    with pytest.raises(LibraryError):
        app.set_wallpaper(vid)
    app._prune_missing()
    assert app.wallpaper_for(app.selected_monitor()) == vid                            # still assigned; plays again when the file is back
    clip.with_name("moved.mp4").rename(clip)
    assert app._playable(vid)


def test_media_route_serves_whole_file_and_ranges(app, clip):
    vid, _ = app.videos.add(clip, "x")
    st, h, body = get(app, f"/media/{vid}")
    assert st == 200 and body == DATA and h["Accept-Ranges"] == "bytes" and h["Content-Type"] == "video/mp4"
    st, h, body = get(app, f"/media/{vid}", {"Range": "bytes=100-199"})
    assert st == 206 and body == DATA[100:200] and h["Content-Range"] == f"bytes 100-199/{len(DATA)}"
    st, h, body = get(app, f"/media/{vid}", {"Range": "bytes=102000-"})
    assert st == 206 and body == DATA[102000:]
    st, h, body = get(app, f"/media/{vid}", {"Range": "bytes=-50"})
    assert st == 206 and body == DATA[-50:]
    st, h, body = get(app, f"/media/{vid}", {"Range": "bytes=999999-"})
    assert st == 416 and h["Content-Range"] == f"bytes */{len(DATA)}"
    st, h, body = get(app, f"/media/{vid}", {"Range": "bytes=0-5,10-20"})              # multi-range isn't supported: the whole file, which is always valid
    assert st == 200 and body == DATA
    st, h, body = get(app, f"/media/{vid}", method="HEAD")
    assert st == 200 and body == b"" and h["Content-Length"] == str(len(DATA))


@pytest.mark.parametrize("path", ["/media/", "/media/unknown", "/media/../settings.json", "/media/%2e%2e%2fsettings.json", "/media/a/b"])
def test_media_route_only_serves_registered_ids(app, clip, path):
    app.videos.add(clip, "x")
    assert get(app, path)[0] == 404


def test_media_route_refuses_foreign_host(app, clip):
    vid, _ = app.videos.add(clip, "x")
    assert get(app, f"/media/{vid}", {"Host": "evil.example"})[0] == 403


def test_classify(app, clip, tmp_path):
    pkg = make_pkg(tmp_path / "Scene.spinewall", name="Scene Name")
    junk = tmp_path / "junk.spinewall"
    junk.write_bytes(b"nope")
    txt = tmp_path / "a.txt"
    txt.write_text("x")
    assert app.classify(clip) == {"path": str(clip), "name": "Night Rain", "kind": "video", "ok": True, "error": None}
    c = app.classify(pkg)
    assert c["kind"] == "spine" and c["ok"] and c["name"] == "Scene Name"
    assert app.classify(junk)["kind"] == "spine" and not app.classify(junk)["ok"]
    assert not app.classify(txt)["ok"] and "video" in app.classify(txt)["error"]
    assert not app.classify(tmp_path)["ok"] and not app.classify(tmp_path / "missing.mp4")["ok"]


def test_import_flow_names_videos_and_spine_packages(app, clip, tmp_path):
    pkg = make_pkg(tmp_path / "elsewhere.spinewall", name="Scene Name")
    app.queue_import([clip, pkg, tmp_path / "x.txt"])
    got = app.take_incoming()
    assert [g["kind"] for g in got] == ["video", "spine", None] and app.take_incoming() == []
    res = app.import_items([{"path": str(clip), "name": "Rainy"}, {"path": str(pkg), "name": "My scene"}, {"path": str(tmp_path / "x.txt"), "name": "t"}])
    assert [r["ok"] for r in res] == [True, True, False]
    assert {w["name"] for w in app.walls()} == {"My scene"} and [v["name"] for v in app.video_walls()] == ["Rainy"]
    assert clip.exists() and not list(app.lib.dir.glob("*.mp4"))                         # the video was not copied, the package was
    assert len(list(app.lib.dir.glob("*.spinewall"))) == 1


def test_import_ignores_a_path_that_stopped_being_a_video(app, tmp_path):
    t = tmp_path / "sneaky.txt"
    t.write_text("x")
    (r,) = app.import_items([{"path": str(t), "name": "x"}])
    assert not r["ok"] and app.videos.list() == []


def test_drop_handler_extracts_real_paths(app, clip):
    app._on_drop({"dataTransfer": {"files": [{"name": "Night Rain.mp4", "pywebviewFullPath": str(clip)}, {"name": "nopath"}]}})
    (got,) = app.take_incoming()
    assert got["path"] == str(clip) and got["kind"] == "video"
    app._on_drop({"dataTransfer": {}})                                                    # garbage must not raise
    app._on_drop(None)
    assert app.take_incoming() == []


def test_corrupt_videos_setting_is_survivable(app):
    app.settings.data["videos"] = ["not", "a", "dict"]
    assert VideoLibrary(app.settings).list() == []


def test_gifs_are_accepted_and_use_the_image_mode(app, tmp_path):
    g = tmp_path / "loop.gif"
    g.write_bytes(b"GIF89a" + b"\x00" * 50)
    assert is_video(g)
    vid, _ = app.videos.add(g, "Loop")
    app.set_wallpaper(vid)
    assert app.videos.is_gif(vid) and "img=1" in app._player_url(vid, app.selected_monitor())
    assert app.videos.get(vid)["ext"] == "gif"
    st, h, body = get(app, f"/media/{vid}")
    assert st == 200 and h["Content-Type"] == "image/gif"


def test_non_gif_video_url_has_no_image_flag(app, clip):
    vid, _ = app.videos.add(clip, "x")
    assert "img=1" not in app._player_url(vid, app.selected_monitor())

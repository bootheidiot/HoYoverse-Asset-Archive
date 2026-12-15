"""Dropping (or picking) a folder adds every video and GIF in it."""
import pytest

from spinewall import app as app_mod
from spinewall.app import App


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("SPINEWALL_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("SPINEWALL_LIBRARY", raising=False)
    a = App(windowed=True, tray=False)
    yield a
    a.server.stop()


def tree(root, names):
    for n in names:
        p = root / n
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"x" * 10)
    return root


def queued(app, *paths):
    app.queue_import([str(p) for p in paths])
    return app.take_incoming()


def test_a_folder_adds_every_video_and_gif_inside_it(app, tmp_path):
    d = tree(tmp_path / "Wallpapers", ["a.mp4", "B.WEBM", "sub/c.gif", "sub/deeper/d.mov", "notes.txt", "pic.png", "pack.zip", ".hidden/e.mp4", "sub/.f.mp4"])
    items = queued(app, d)
    assert [i["path"][len(str(d)) + 1:].replace("\\", "/") for i in items] == ["a.mp4", "B.WEBM", "sub/c.gif", "sub/deeper/d.mov"]
    assert all(i["ok"] and i["kind"] == "video" for i in items)


def test_the_import_window_flow_registers_them_in_place(app, tmp_path):
    d = tree(tmp_path / "W", ["one.mp4", "two.mp4", "sub/three.mp4"])
    res = app.import_items([{"path": i["path"], "name": ""} for i in queued(app, d)])
    assert [r["ok"] for r in res] == [True] * 3 and sorted(e["name"] for e in app.videos.list()) == ["one", "three", "two"]
    assert (d / "one.mp4").exists()                                  # nothing moved or copied


def test_dropping_the_folder_again_adds_only_what_is_new(app, tmp_path):
    d = tree(tmp_path / "W", ["one.mp4", "two.mp4"])
    app.import_items([{"path": i["path"], "name": ""} for i in queued(app, d)])
    vid = app.videos.list()[0]["id"]
    app.videos.rename(vid, "My own name")
    tree(d, ["three.mp4"])
    items = queued(app, d)
    assert [i["ok"] for i in items] == [True, False] and items[0]["path"].endswith("three.mp4")
    assert "2 videos were already in your library" in items[1]["error"]
    assert app.videos.get(vid)["name"] == "My own name"              # nothing the person renamed is touched


def test_an_empty_or_video_less_folder_says_so(app, tmp_path):
    (tmp_path / "empty").mkdir()
    (items,) = [queued(app, tmp_path / "empty")]
    assert len(items) == 1 and not items[0]["ok"] and "No videos or GIFs" in items[0]["error"]
    tree(tmp_path / "docs", ["a.txt", "b.png"])
    assert "No videos or GIFs" in queued(app, tmp_path / "docs")[0]["error"]


def test_files_and_folders_can_be_dropped_together(app, tmp_path):
    d = tree(tmp_path / "W", ["a.mp4"])
    loose = tree(tmp_path / "loose", ["b.gif", "c.txt"])
    items = queued(app, d, loose / "b.gif", loose / "c.txt")
    assert [(i["path"].rsplit("\\", 1)[-1].rsplit("/", 1)[-1], i["ok"]) for i in items] == [("a.mp4", True), ("b.gif", True), ("c.txt", False)]


def test_a_huge_folder_is_capped_with_a_note(app, tmp_path, monkeypatch):
    monkeypatch.setattr(app_mod, "FOLDER_LIMIT", 3)
    d = tree(tmp_path / "W", [f"v{i}.mp4" for i in range(6)])
    items = queued(app, d)
    assert [i["ok"] for i in items] == [True, True, True, False] and "first 3 videos" in items[-1]["error"]


def test_the_api_has_a_folder_picker(app):
    from spinewall.app import Api
    assert callable(Api(app).import_folder)

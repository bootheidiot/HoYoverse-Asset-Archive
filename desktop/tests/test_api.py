"""The Studio -> app API: who may call it, the one-time approval, uploads, replacing, and hostile input. Uses the real App object (GUI parts are never touched)."""
import http.client
import json
import threading
import time
import urllib.parse
from pathlib import Path

import pytest

from spinewall.app import App
from tests.test_core import make_pkg

EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("SPINEWALL_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("SPINEWALL_LIBRARY", raising=False)
    a = App(windowed=True, tray=False)
    yield a
    a.server.stop()


def call(app, method, path, body=None, headers=None):
    c = http.client.HTTPConnection("127.0.0.1", app.server.port, timeout=15)
    c.request(method, path, body=body, headers=headers or {})
    r = c.getresponse()
    data = r.read()
    out = (r.status, dict(r.getheaders()), json.loads(data) if data and r.getheader("Content-Type", "").startswith("application/json") else data)
    c.close()
    return out


def pkg_bytes(tmp_path, name="Mine", **kw):
    return make_pkg(tmp_path / f"{name}.spinewall", name=name, **kw).read_bytes()


def approve(app, origin=EXT, allow=True):
    """Play the person: wait for the question to show up in the manager's list, then answer it."""
    for _ in range(100):
        if origin in app.pending:
            app.answer_pairing(origin, allow)
            return
        time.sleep(0.05)
    raise AssertionError("no approval request appeared")


def pair(app, origin=EXT, allow=True):
    t = threading.Thread(target=approve, args=(app, origin, allow))
    t.start()
    st, _, js = call(app, "POST", "/api/pair", b"", {"Origin": origin})
    t.join()
    return st, js


def test_ping_is_readable_by_extensions_only(app):
    st, h, js = call(app, "GET", "/api/ping", headers={"Origin": EXT})
    assert st == 200 and js["app"] == "spinewall" and js["paired"] is False
    assert h["Access-Control-Allow-Origin"] == EXT
    st, h, _ = call(app, "GET", "/api/ping", headers={"Origin": "https://evil.example"})
    assert "Access-Control-Allow-Origin" not in h          # the page can't read the answer, so it can't even learn the app exists


def test_preflight(app):
    st, h, _ = call(app, "OPTIONS", "/api/import", headers={"Origin": EXT, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "x-name,content-type"})
    assert st == 204 and "POST" in h["Access-Control-Allow-Methods"] and "X-Name" in h["Access-Control-Allow-Headers"]
    assert call(app, "OPTIONS", "/api/import", headers={"Origin": "https://evil.example"})[0] == 403


@pytest.mark.parametrize("headers", [{}, {"Origin": "https://evil.example"}, {"Origin": "null"}, {"Origin": "http://127.0.0.1:1"}])
def test_web_pages_cannot_post(app, headers, tmp_path):
    body = pkg_bytes(tmp_path)
    assert call(app, "POST", "/api/import", body, {**headers, "X-Name": "x"})[0] == 403
    assert call(app, "POST", "/api/pair", b"", headers)[0] == 403
    assert app.lib.list() == []


def test_foreign_host_header_is_refused(app):
    assert call(app, "GET", "/api/ping", headers={"Host": "evil.example", "Origin": EXT})[0] == 403


def test_must_be_approved_first_then_import_works(app, tmp_path):
    body = pkg_bytes(tmp_path, "First")
    st, _, js = call(app, "POST", "/api/import", body, {"Origin": EXT, "X-Name": "First"})
    assert st == 403 and js["error"] == "not_paired" and app.lib.list() == []
    assert pair(app) == (200, {"ok": True})
    assert EXT in app.settings.get("allowed_origins")
    st, _, js = call(app, "POST", "/api/import", body, {"Origin": EXT, "X-Name": "First", "X-Set-Current": "1"})
    assert st == 200 and js["ok"] and js["id"] == "First" and js["set"]
    assert [e["id"] for e in app.lib.list()] == ["First"] and app.wallpaper_for(app.selected_monitor()) == "First"
    assert call(app, "GET", "/api/ping", headers={"Origin": EXT})[2]["paired"] is True       # approval is remembered


def test_deny_keeps_the_door_shut(app, tmp_path):
    assert pair(app, allow=False) == (200, {"ok": False})
    assert call(app, "POST", "/api/import", pkg_bytes(tmp_path), {"Origin": EXT, "X-Name": "x"})[0] == 403 and app.lib.list() == []


def test_revoke(app, tmp_path):
    pair(app)
    app.revoke(EXT)
    assert call(app, "POST", "/api/import", pkg_bytes(tmp_path), {"Origin": EXT, "X-Name": "x"})[2]["error"] == "not_paired"


def test_same_name_replaces_and_unicode_names_work(app, tmp_path):
    pair(app)
    for n in range(2):
        st, _, js = call(app, "POST", "/api/import", pkg_bytes(tmp_path, "v%d" % n), {"Origin": EXT, "X-Name": urllib.parse.quote("夜景 · main_in")})
        assert st == 200
    assert [e["id"] for e in app.lib.list()] == [js["id"]] and "夜景" in js["id"]            # re-export updates in place, no duplicate
    assert app.lib.list()[0]["name"] == "v1"                                                     # ...with the newer contents


def test_name_cannot_escape_the_library(app, tmp_path):
    pair(app)
    st, _, js = call(app, "POST", "/api/import", pkg_bytes(tmp_path), {"Origin": EXT, "X-Name": urllib.parse.quote("../../../evil")})
    assert st == 200
    files = [p for p in Path(app.lib.dir).iterdir()]
    assert len(files) == 1 and files[0].parent == app.lib.dir and not (tmp_path / "evil.spinewall").exists()


def test_garbage_and_wrong_format_are_rejected_cleanly(app):
    pair(app)
    st, _, js = call(app, "POST", "/api/import", b"this is not a zip", {"Origin": EXT, "X-Name": "junk"})
    assert st == 400 and js["error"] == "bad_package" and app.lib.list() == []
    assert not list((Path(app.lib.dir).parent / ".incoming").glob("*")) if (Path(app.lib.dir).parent / ".incoming").exists() else True   # temp upload cleaned up


def test_oversized_and_truncated_uploads(app):
    pair(app)
    assert call(app, "POST", "/api/import", None, {"Origin": EXT, "X-Name": "x", "Content-Length": str(5 * 1024 ** 3)})[0] == 413
    c = http.client.HTTPConnection("127.0.0.1", app.server.port, timeout=10)             # promises 1000 bytes, sends 10, hangs up
    c.putrequest("POST", "/api/import")
    for k, v in {"Origin": EXT, "X-Name": "x", "Content-Length": "1000"}.items():
        c.putheader(k, v)
    c.endheaders()
    c.send(b"0123456789")
    c.sock.shutdown(1)
    r = c.getresponse()
    assert r.status == 400
    c.close()
    assert app.lib.list() == []


def test_pairing_times_out_if_nobody_answers(app):
    assert app.request_pairing(EXT, "Spine Studio", timeout=0.2) is False and EXT not in app.pending


def test_protocol_actions():
    from spinewall import protocol
    assert protocol.action("spinewall://start") == "start" and protocol.action("spinewall://open/") == "open" and protocol.action("spinewall://whatever?x=1") == "start"


def test_launch_command_uses_absolute_script_path(monkeypatch):
    from spinewall import launcher
    monkeypatch.setattr("sys.executable", r"C:\Python312\python.exe")
    c = launcher.command('--uri "%1"')
    assert "pythonw.exe" in c and "run_spinewall.py" in c and c.endswith('--uri "%1"') and "-m spinewall" not in c

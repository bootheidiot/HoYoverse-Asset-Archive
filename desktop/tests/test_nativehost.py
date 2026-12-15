import io
import json
import struct

import pytest

from spinewall import nativehost


def frame(obj):
    d = json.dumps(obj).encode()
    return struct.pack("<I", len(d)) + d


def test_framing_roundtrip():
    out = io.BytesIO()
    nativehost.write_message(out, {"ok": True, "x": "é"})
    assert nativehost.read_message(io.BytesIO(out.getvalue())) == {"ok": True, "x": "é"}
    assert nativehost.read_message(io.BytesIO(b"")) is None
    assert nativehost.read_message(io.BytesIO(b"\x05\x00\x00\x00ab")) is None          # truncated body
    with pytest.raises(ValueError):
        nativehost.read_message(io.BytesIO(struct.pack("<I", 2 ** 30)))


def test_handle_commands(monkeypatch):
    started = []
    monkeypatch.setattr(nativehost, "start_app", lambda: started.append(1))
    assert nativehost.handle({"cmd": "ping"})["ok"] and not started
    assert nativehost.handle({"cmd": "start"}) == {"ok": True, "started": True} and started == [1]
    assert nativehost.handle({"cmd": "format c:"})["ok"] is False
    assert nativehost.handle("nonsense")["ok"] is False
    monkeypatch.setattr(nativehost, "start_app", lambda: (_ for _ in ()).throw(OSError("nope")))
    assert nativehost.handle({"cmd": "start"})["ok"] is False


def test_run_serves_until_eof(monkeypatch):
    monkeypatch.setattr(nativehost, "start_app", lambda: None)
    fin, fout = io.BytesIO(frame({"cmd": "ping"}) + frame({"cmd": "start"})), io.BytesIO()
    monkeypatch.setattr(nativehost, "_std_streams", lambda: (fin, fout))
    assert nativehost.run() == 0
    fout.seek(0)
    assert nativehost.read_message(fout)["app"] == "spinewall-native" and nativehost.read_message(fout)["started"] is True


def test_id_from_key_shape():
    i = nativehost.id_from_key("bWFkZSB1cCBrZXk=")
    assert len(i) == 32 and set(i) <= set("abcdefghijklmnop")


def test_register_writes_manifest_and_keeps_old_ids(tmp_path, monkeypatch):
    monkeypatch.setenv("SPINEWALL_HOME", str(tmp_path))
    other = "p" * 32
    ids = nativehost.register([other, "not-an-id"])
    assert other in ids and nativehost.DEFAULT_IDS[0] in ids and "not-an-id" not in ids
    m = json.loads(nativehost.manifest_path().read_text())
    assert m["name"] == nativehost.HOST_NAME and m["type"] == "stdio" and m["path"].endswith("spinewall_host.bat")
    assert f"chrome-extension://{other}/" in m["allowed_origins"]
    assert "--native-host" in nativehost.bat_path().read_text()
    assert other in nativehost.register()                      # a later plain start (no IDs given) must not forget it
    nativehost.unregister()
    assert not nativehost.manifest_path().exists()


def test_frozen_build_points_at_the_exe_itself(tmp_path, monkeypatch):
    monkeypatch.setenv("SPINEWALL_HOME", str(tmp_path))
    monkeypatch.setattr(nativehost.sys, "frozen", True, raising=False)
    monkeypatch.setattr(nativehost.sys, "executable", str(tmp_path / "SpineWall.exe"))
    nativehost.register()
    assert json.loads(nativehost.manifest_path().read_text())["path"] == str(tmp_path / "SpineWall.exe")


def test_default_id_matches_the_extension_manifest_key():
    from pathlib import Path
    m = json.loads((Path(__file__).resolve().parents[2] / "extension" / "manifest.json").read_text(encoding="utf-8"))
    assert nativehost.id_from_key(m["key"]) in nativehost.DEFAULT_IDS

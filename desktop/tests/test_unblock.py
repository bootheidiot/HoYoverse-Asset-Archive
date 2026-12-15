from spinewall import unblock


def test_does_nothing_off_windows_or_from_source(tmp_path, monkeypatch):
    (tmp_path / "a.dll").write_text("x")
    assert unblock.unblock_own_files() == 0                    # not frozen: leave the developer's checkout alone
    monkeypatch.setattr(unblock.sys, "platform", "linux")
    assert unblock.unblock_own_files(tmp_path) == 0
    assert (tmp_path / "a.dll").exists()

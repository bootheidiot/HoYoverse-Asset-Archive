"""One wallpaper per monitor: choosing, switching off, plugging monitors in and out, migration from the single-wallpaper settings, per-monitor pausing.
The GUI is replaced by a fake `webview` and the monitors by a list the tests edit, so this runs anywhere."""
import json
import sys
import types

import pytest

from spinewall import winwall
from spinewall.app import Api, App
from tests.test_core import make_pkg


def mon(i, x, primary=False, w=1920, h=1080):
    return {"index": i, "number": i + 1, "name": f"DISPLAY{i + 1}", "x": x, "y": 0, "w": w, "h": h, "primary": primary}


class Ev:
    def wait(self, timeout=None):
        return True

    def __iadd__(self, f):
        return self


class Win:
    def __init__(self, title, url, **kw):
        self.title, self.url, self.kw, self.loaded, self.destroyed, self.js = title, url, kw, [url], False, []
        self.events = types.SimpleNamespace(shown=Ev(), closing=Ev())

    def load_url(self, url):
        self.url = url
        self.loaded.append(url)

    def destroy(self):
        self.destroyed = True

    def evaluate_js(self, code):
        self.js.append(code)

    def hide(self):
        pass

    def show(self):
        pass

    def restore(self):
        pass


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("SPINEWALL_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("SPINEWALL_LIBRARY", raising=False)
    made = []
    monkeypatch.setitem(sys.modules, "webview", types.SimpleNamespace(create_window=lambda title, url, **kw: made.append(Win(title, url, **kw)) or made[-1], windows=made))
    mons = [mon(0, 1920, primary=True), mon(1, 0), mon(2, 3840)]          # primary in the middle, like a three-monitor desk
    monkeypatch.setattr(winwall, "monitors", lambda: [dict(m) for m in mons])
    monkeypatch.setattr(winwall, "find_window", lambda title: 1)
    monkeypatch.setattr(winwall, "attach_to_desktop", lambda *a, **k: "attached (fake)")
    placed = []
    monkeypatch.setattr(winwall, "place", lambda hwnd, m, parent=None: placed.append((hwnd, m["name"], m["x"])))
    a = App(windowed=False, tray=False)
    a._gui = True
    for n in ("alpha", "beta"):
        a.lib.import_file(make_pkg(tmp_path / f"{n}.spinewall", name=n))
    yield types.SimpleNamespace(app=a, made=made, mons=mons, placed=placed)
    a._quit.set()
    try:
        a.server.stop()
    except Exception:
        pass


def walls(env):
    """{wallpaper-window title: window} for the windows that are currently open (not destroyed), manager excluded."""
    return {w.title: w for w in env.made if w.title.startswith("SpineWall-Wallpaper") and not w.destroyed}


def test_first_wallpaper_goes_to_the_selected_monitor_only(env):
    a = env.app
    a.set_wallpaper("alpha")                                    # nothing selected yet: the primary monitor
    assert list(a.screens) == ["DISPLAY1"]
    (w,) = walls(env).values()
    assert "pkg=%2Fpkg%2Falpha%2F" in w.url and (w.kw["x"], w.kw["width"]) == (1920, 1920)
    a.select_monitor("DISPLAY3")
    a.set_wallpaper("beta")                                     # now the selected one
    assert sorted(a.screens) == ["DISPLAY1", "DISPLAY3"] and a.wallpaper_for("DISPLAY1") == "alpha" and a.wallpaper_for("DISPLAY3") == "beta"
    assert a.wallpaper_for("DISPLAY2") is None and len(walls(env)) == 2


def test_each_monitor_can_change_on_its_own(env):
    a = env.app
    a.set_wallpaper("alpha", "DISPLAY1")
    a.set_wallpaper("beta", "DISPLAY2")
    w1, w2 = a.screens["DISPLAY1"].win, a.screens["DISPLAY2"].win
    a.set_wallpaper("beta", "DISPLAY1")                         # DISPLAY1 switches; DISPLAY2 is not touched
    assert "beta" in w1.url and len(w1.loaded) == 2 and len(w2.loaded) == 1 and not w1.destroyed and not w2.destroyed


def test_removing_a_wallpaper_closes_that_monitors_window_only(env):
    a = env.app
    a.set_wallpaper("alpha", "all")
    assert sorted(a.screens) == ["DISPLAY1", "DISPLAY2", "DISPLAY3"]
    w2 = a.screens["DISPLAY2"].win
    a.set_wallpaper(None, "DISPLAY2")                           # "Remove wallpaper": the monitor shows the normal desktop again
    assert w2.destroyed and sorted(a.screens) == ["DISPLAY1", "DISPLAY3"] and a.wallpaper_for("DISPLAY2") is None
    a.set_wallpaper("beta", "DISPLAY2")                         # and a fresh window when it gets one again
    assert sorted(a.screens) == ["DISPLAY1", "DISPLAY2", "DISPLAY3"] and a.screens["DISPLAY2"].win is not w2


def test_clearing_a_monitor_and_deleting_a_wallpaper(env):
    a = env.app
    a.set_wallpaper("alpha", "all")
    a.set_wallpaper(None, "DISPLAY3")
    assert sorted(a.screens) == ["DISPLAY1", "DISPLAY2"] and a.wallpaper_for("DISPLAY3") is None
    Api(a).delete("alpha")                                      # every monitor that showed it lets go
    assert a.screens == {} and a.wallpaper_for("DISPLAY1") is None and a.lib.get("alpha") is None


def test_closing_the_last_wallpaper_keeps_a_window_alive_for_the_gui_loop(env):
    a = env.app
    a.set_wallpaper("alpha", "DISPLAY1")
    assert a.mgr_win is None
    a.set_wallpaper(None, "DISPLAY1")
    assert a.mgr_win is not None and a.mgr_win.kw.get("hidden") is True          # otherwise the app would exit with its last window


def test_unplugging_and_replugging_a_monitor(env):
    a = env.app
    a.set_wallpaper("alpha", "all")
    gone = env.mons.pop()                                       # DISPLAY3 unplugged
    a.sync()
    assert sorted(a.screens) == ["DISPLAY1", "DISPLAY2"] and a.wallpaper_for("DISPLAY3") == "alpha"     # still configured
    env.mons.append(gone)
    a.sync()
    assert sorted(a.screens) == ["DISPLAY1", "DISPLAY2", "DISPLAY3"]


def test_rearranging_monitors_moves_the_windows(env):
    a = env.app
    a.set_wallpaper("alpha", "DISPLAY2")
    a.screens["DISPLAY2"].hwnd = 77
    env.mons[1]["x"] = -1920
    a.sync()
    assert (77, "DISPLAY2", -1920) in env.placed


def test_pausing_is_per_monitor_unless_the_person_pauses(env):
    a = env.app
    a.set_wallpaper("alpha", "all")
    s1, s2 = a.screens["DISPLAY1"], a.screens["DISPLAY2"]
    s1.auto_paused = True                                       # a game covers DISPLAY1
    a._apply_pause(s1), a._apply_pause(s2)
    assert any("wall.pause()" in c for c in s1.win.js) and not any("wall.pause()" in c for c in s2.win.js)
    assert a.paused is False                                    # one covered monitor is not "everything paused"
    a.toggle_pause()
    assert any("wall.pause()" in c for c in s2.win.js) and a.paused is True
    a.toggle_pause()
    assert any("wall.resume()" in c for c in s2.win.js)


def test_unknown_monitor_is_refused(env):
    with pytest.raises(ValueError):
        env.app.set_wallpaper("alpha", "DISPLAY9")
    assert Api(env.app).set_wallpaper("alpha", "DISPLAY9")["ok"] is False and Api(env.app).select_monitor("nope")["ok"] is False


def test_state_describes_every_monitor(env):
    a = env.app
    a.set_wallpaper("alpha", "DISPLAY2")
    st = Api(a).state()
    by = {s["name"]: s for s in st["screens"]}
    assert st["selected"] == "DISPLAY1" and [s["number"] for s in st["screens"]] == [1, 2, 3]
    assert by["DISPLAY2"]["active"] and by["DISPLAY2"]["wallpaper"] == "alpha" and by["DISPLAY2"]["wallpaper_name"] == "alpha"
    assert not by["DISPLAY1"]["active"] and by["DISPLAY1"]["wallpaper"] is None and by["DISPLAY1"]["playback"] is None and by["DISPLAY2"]["playback"]["fit"] == "fill"
    assert st["library_default"] is True and st["library_locked"] is False and st["settings"]["gpu_priority"] == "high"
    json.dumps(st)                                              # it all has to survive the trip to the page


def test_old_single_wallpaper_settings_are_migrated(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    (home / "settings.json").write_text(json.dumps({"current": "alpha", "monitor": 1, "fps_cap": 60}), encoding="utf-8")
    monkeypatch.setenv("SPINEWALL_HOME", str(home))
    monkeypatch.delenv("SPINEWALL_LIBRARY", raising=False)
    monkeypatch.setattr(winwall, "monitors", lambda: [mon(0, 1920, primary=True), mon(1, 0)])
    from spinewall import paths
    sf = paths.settings_file()
    sf.parent.mkdir(parents=True, exist_ok=True)
    sf.write_text(json.dumps({"current": "alpha", "monitor": 1, "fps_cap": 60}), encoding="utf-8")
    a = App(windowed=True, tray=False)
    try:
        assert a.settings.get("screens") == {"DISPLAY2": {"wallpaper": "alpha"}} and a.settings.get("current") is None
        assert a.selected_monitor() == "DISPLAY2" and a.settings.get("fps_cap") == 60
        a2 = App(windowed=True, tray=False)                     # a second start does not migrate again or lose anything
        assert a2.settings.get("screens") == a.settings.get("screens")
        a2.server.stop()
    finally:
        a.server.stop()


# ---------------------------------------------------------------- a monitor is the physical monitor, not Windows' current "DISPLAYn"
def hmon(device_no, x, hid, primary=False, w=1920, h=1080):
    """A monitor the way winwall.monitors() reports it: `name` is the hardware id, `device` the number Windows gave it this time."""
    return {"index": 0, "number": device_no, "name": hid, "device": f"DISPLAY{device_no}", "x": x, "y": 0, "w": w, "h": h, "primary": primary}


def test_hardware_id_comes_from_the_device_interface_path():
    p = winwall.parse_interface_id
    assert p(r"\\?\DISPLAY#GSM5B09#5&1a2b3c&0&UID4352#{e6f07b5f-ee97-4a90-b076-33f57bf4eaa7}") == "GSM5B09#5&1a2b3c&0&UID4352"
    assert p(r"\\?\DISPLAY#GSM5B09#5&1a2b3c&0&UID4353#{e6f07b5f-ee97-4a90-b076-33f57bf4eaa7}") != p(r"\\?\DISPLAY#GSM5B09#5&1a2b3c&0&UID4352#{e6f07b5f-ee97-4a90-b076-33f57bf4eaa7}")   # same model, other output
    for bad in ("", None, r"MONITOR\GSM5B09\{4d36e96e}\0001", r"\\?\DISPLAY#GSM5B09", r"\\?\DISPLAY##x#{g}"):
        assert p(bad) is None


def test_switching_on_a_tv_does_not_move_the_other_wallpapers(env, monkeypatch):
    a = env.app
    left, main = hmon(2, 0, "DELA0A1#4&1&0&UID256"), hmon(1, 1920, "GSM5B09#4&1&0&UID257", primary=True)
    env.mons[:] = [main, left]                                  # TV off: two monitors
    a.set_wallpaper("alpha", main["name"])
    a.set_wallpaper("beta", left["name"])
    win_main, win_left = a.screens[main["name"]].win, a.screens[left["name"]].win
    # TV on: Windows detects it first, so it becomes DISPLAY2 and the old DISPLAY2 turns into DISPLAY3
    tv = hmon(2, 3840, "SAM7001#4&1&0&UID260")
    env.mons[:] = [main, tv, {**left, "number": 3, "device": "DISPLAY3"}]
    a.sync()
    assert a.wallpaper_for(main["name"]) == "alpha" and a.wallpaper_for(left["name"]) == "beta"
    assert a.screens[main["name"]].win is win_main and a.screens[left["name"]].win is win_left        # not reloaded, not recreated
    assert "alpha" in win_main.url and "beta" in win_left.url and not win_main.destroyed and not win_left.destroyed
    assert a.wallpaper_for(tv["name"]) is None and tv["name"] not in a.screens and len(walls(env)) == 2   # the TV was never given a wallpaper: it keeps the normal desktop
    # the TV gets one, goes off and comes back on in another detection order: it still has it, and the others still have theirs
    a.set_wallpaper("beta", tv["name"])
    env.mons[:] = [main, left]
    a.sync()
    assert tv["name"] not in a.screens and a.wallpaper_for(tv["name"]) == "beta"
    env.mons[:] = [main, {**left, "number": 2, "device": "DISPLAY2"}, {**tv, "number": 3, "device": "DISPLAY3"}]
    a.sync()
    assert sorted(a.screens) == sorted([main["name"], left["name"], tv["name"]]) and a.wallpaper_for(left["name"]) == "beta" and a.wallpaper_for(main["name"]) == "alpha"
    assert "beta" in a.screens[tv["name"]].win.url


def test_selected_monitor_and_per_wallpaper_options_follow_the_hardware(env):
    a = env.app
    main, left = hmon(1, 1920, "GSM5B09#4&1&0&UID257", primary=True), hmon(2, 0, "DELA0A1#4&1&0&UID256")
    env.mons[:] = [main, left]
    a.select_monitor(left["name"])
    a.set_wallpaper("alpha")                                    # goes to the selected one
    a.set_playback("alpha", "fit", "fit", left["name"])
    env.mons[:] = [main, hmon(2, 3840, "SAM7001#4&1&0&UID260"), {**left, "number": 3, "device": "DISPLAY3"}]     # a TV takes number 2
    assert a.selected_monitor() == left["name"] and a.wallpaper_for(left["name"]) == "alpha" and a.playback("alpha", left["name"])["fit"] == "fit"
    by = {s["name"]: s for s in Api(a).state()["screens"]}
    assert by[left["name"]]["wallpaper"] == "alpha" and by[left["name"]]["number"] == 3 and by["SAM7001#4&1&0&UID260"]["wallpaper"] is None and by[main["name"]]["wallpaper"] is None
    json.dumps(Api(a).state())                                  # ids with # and & have to survive the trip to the page


class FakeDesktop:
    """Windows' desktop window as far as placement goes: a wallpaper window is a child of it and keeps the position it was given *relative to the desktop's origin*, which is
    the top-left corner of the virtual desktop. A monitor to the left of all others appearing moves that origin, and every child with it."""

    def __init__(self, monkeypatch, mons):
        self.mons, self.client, self.hwnds, self.calls = mons, {}, {}, 0
        monkeypatch.setattr(winwall, "find_window", lambda title: self.hwnds.setdefault(title.rsplit("-", 1)[-1], 1000 + len(self.hwnds)))
        monkeypatch.setattr(winwall, "place", self.place)
        monkeypatch.setattr(winwall, "attach_to_desktop", lambda hwnd, m, mode="auto": self.place(hwnd, m) or "attached (fake)")
        monkeypatch.setattr(winwall, "window_rect", self.rect)

    def origin(self):
        return min(m["x"] for m in self.mons)

    def place(self, hwnd, m, parent=None):
        self.calls += 1
        self.client[hwnd] = (m["x"] - self.origin(), m["y"], m["w"], m["h"])

    def rect(self, hwnd):
        c = self.client.get(hwnd)
        return None if c is None else (c[0] + self.origin(), c[1], c[2], c[3])


def _settle(a, n):
    import time
    for _ in range(100):
        if len(a.screens) == n and all(sc.hwnd and sc.geom for sc in a.screens.values()):
            return
        time.sleep(0.02)
    raise AssertionError("wallpaper windows did not attach")


@pytest.mark.parametrize("fixed", [True, False])
def test_a_monitor_appearing_to_the_left_does_not_carry_the_wallpapers_with_it(env, monkeypatch, fixed):
    a = env.app
    main, mid, port = hmon(3, 0, "HWP3183#4&1&0&UID4356", primary=True), hmon(1, 1920, "AUS2421#4&1&0&UID4352"), hmon(2, 3840, "ACR0604#4&1&0&UID4354", w=1080, h=1920)
    env.mons[:] = [main, mid, port]
    desk = FakeDesktop(monkeypatch, env.mons)
    if not fixed:
        monkeypatch.setattr(winwall, "window_rect", lambda hwnd: None)      # what the app did before: only compare with where it last put the window
    a.set_wallpaper("alpha", "all")
    _settle(a, 3)
    assert all(desk.rect(sc.hwnd)[:2] == (m["x"], m["y"]) for sc, m in zip((a.screens[n] for n in (main["name"], mid["name"], port["name"])), (main, mid, port)))
    env.mons.append(hmon(4, -1920, "GSM0001#4&1&0&UID4358"))                # the TV switches on, left of everything: the desktop's origin moves from 0 to -1920
    a.sync()
    where = {n: desk.rect(a.screens[n].hwnd)[:2] for n in (main["name"], mid["name"], port["name"])}
    right = {m["name"]: (m["x"], m["y"]) for m in (main, mid, port)}
    if fixed:
        assert where == right
        env.mons.pop()                                                      # and off again
        a._fit_window(a.screens[main["name"]], main)
        a.sync()
        assert {n: desk.rect(a.screens[n].hwnd)[:2] for n in right} == right
    else:
        assert where != right                                               # the bug, reproduced: every wallpaper slid one monitor to the left


def test_a_window_that_drifts_is_put_back_by_the_periodic_check(env, monkeypatch):
    a = env.app
    desk = FakeDesktop(monkeypatch, env.mons)
    a.set_wallpaper("alpha", "DISPLAY1")
    _settle(a, 1)
    sc, m = a.screens["DISPLAY1"], env.mons[0]
    desk.client[sc.hwnd] = (500, 0, 1920, 1080)                              # Explorer moved its desktop window a moment after the monitor change
    n = desk.calls
    a._fit_window(sc, m)
    assert desk.calls == n + 1 and desk.rect(sc.hwnd) == (m["x"], m["y"], m["w"], m["h"])
    a._fit_window(sc, m)
    assert desk.calls == n + 1 and desk.rect(sc.hwnd) == (m["x"], m["y"], m["w"], m["h"])    # settled: nothing is moved again (no flicker)


def test_old_displayn_settings_become_hardware_ids_once(tmp_path, monkeypatch):
    monkeypatch.setenv("SPINEWALL_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("SPINEWALL_LIBRARY", raising=False)
    from spinewall import paths
    main, left = hmon(1, 1920, "GSM5B09#4&1&0&UID257", primary=True), hmon(2, 0, "DELA0A1#4&1&0&UID256")
    now = [main, left]
    monkeypatch.setattr(winwall, "monitors", lambda: [dict(m) for m in now])
    paths.settings_file().parent.mkdir(parents=True, exist_ok=True)
    paths.settings_file().write_text(json.dumps({
        "screens": {"DISPLAY1": {"wallpaper": "alpha", "fps_cap": 30}, "DISPLAY2": {"wallpaper": "beta"}, "DISPLAY3": {"wallpaper": "alpha"}},   # DISPLAY3 isn't connected now
        "selected_monitor": "DISPLAY2",
        "wall": {"alpha": {"intro": False, "monitors": {"DISPLAY1": {"fit": "stretch"}, "DISPLAY2": {"render_scale": 0.5}}}},
    }), encoding="utf-8")
    a = App(windowed=True, tray=False)
    try:
        scr = a.settings.get("screens")
        assert scr[main["name"]] == {"wallpaper": "alpha", "fps_cap": 30} and scr[left["name"]] == {"wallpaper": "beta"}
        assert "DISPLAY1" not in scr and "DISPLAY2" not in scr and scr["DISPLAY3"] == {"wallpaper": "alpha"}      # an unknown monitor's settings are kept, not guessed
        assert a.settings.get("selected_monitor") == left["name"]
        assert a.settings.wall_monitor_opt("alpha", main["name"], "fit") == "stretch" and a.settings.wall_monitor_opt("alpha", left["name"], "render_scale") == 0.5
        assert a.settings.wall_opt("alpha", "intro") is False and a.settings.get("monitor_ids") is True
        # later starts never convert again: with a TV detected as DISPLAY3 the leftover "DISPLAY3" must not be handed to it
        now[:] = [main, left, hmon(3, 3840, "SAM7001#4&1&0&UID260")]
        a2 = App(windowed=True, tray=False)
        assert a2.settings.get("screens") == scr and a2.wallpaper_for("SAM7001#4&1&0&UID260") is None
        a2.server.stop()
    finally:
        a.server.stop()


def _walk(menu):
    """(text, checked, enabled, submenu items) of a pystray menu, the way the tray would build it when opened."""
    out = []
    for it in menu.items:
        if it is None or getattr(it, "text", None) is None:
            continue
        sub = _walk(it.submenu) if it.submenu else None
        out.append((it.text, bool(it.checked) if it.checked is not None else None, it.enabled, sub))
    return out


def test_tray_menu_has_a_submenu_per_monitor(env, monkeypatch):
    monkeypatch.setenv("PYSTRAY_BACKEND", "dummy")
    pystray = pytest.importorskip("pystray")
    a = env.app
    a.set_wallpaper("alpha", "DISPLAY1")
    items = _walk(a._build_tray().menu)
    walls = next(i for i in items if i[0] == "Wallpapers")[3]
    assert [w[0] for w in walls] == ["Monitor 1 (1920×1080, primary)", "Monitor 2 (1920×1080)", "Monitor 3 (1920×1080)"]
    m1 = walls[0][3]
    assert [(n, c) for n, c, *_ in m1 if n in ("alpha", "beta")] == [("alpha", True), ("beta", False)]   # radio list, the current one ticked
    assert m1[-1][0] == "None (normal desktop)" and not any(n.startswith("Show on") for n, *_ in m1)
    assert [(n, c) for n, c, *_ in walls[1][3] if n in ("alpha", "beta")] == [("alpha", False), ("beta", False)]
    env.mons[:] = env.mons[:1]                                                                           # one monitor: a flat list, no submenus
    flat = next(i for i in _walk(a._build_tray().menu) if i[0] == "Wallpapers")[3]
    assert [f[0] for f in flat][:2] == ["alpha", "beta"] and flat[-1][0] == "None (normal desktop)"


def test_a_monitor_that_was_switched_off_by_the_old_version_just_has_no_wallpaper(tmp_path, monkeypatch):
    monkeypatch.setenv("SPINEWALL_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("SPINEWALL_LIBRARY", raising=False)
    monkeypatch.setattr(winwall, "monitors", lambda: [mon(0, 0, primary=True), mon(1, 1920)])
    from spinewall import paths
    paths.settings_file().parent.mkdir(parents=True, exist_ok=True)
    paths.settings_file().write_text(json.dumps({"screens": {"DISPLAY1": {"wallpaper": "alpha", "enabled": True}, "DISPLAY2": {"wallpaper": "beta", "enabled": False}}}), encoding="utf-8")
    a = App(windowed=True, tray=False)
    try:
        assert a.settings.get("screens") == {"DISPLAY1": {"wallpaper": "alpha"}, "DISPLAY2": {"wallpaper": None}}
    finally:
        a.server.stop()


# ---------------------------------------------------------------- fps belongs to the monitor; scale and fit to the wallpaper on a monitor
def test_fps_stays_with_the_monitor(env):
    a = env.app
    a.set_wallpaper("alpha", "DISPLAY1")
    a.set_playback("alpha", "fps_cap", 30, "DISPLAY1")
    a.set_wallpaper("beta", "DISPLAY1")
    assert a.playback("beta", "DISPLAY1")["fps_cap"] == 30 and "fps=30" in a.screens["DISPLAY1"].win.url
    assert a.playback("beta", "DISPLAY2")["fps_cap"] == 0


def test_scale_and_fit_are_per_wallpaper_per_monitor(env):
    a = env.app
    a.set_playback("alpha", "fit", "stretch", "DISPLAY1")
    a.set_playback("alpha", "render_scale", 0.5, "DISPLAY2")
    assert a.playback("alpha", "DISPLAY1") == {"fps_cap": 0, "render_scale": 1.0, "fit": "stretch"}
    assert a.playback("alpha", "DISPLAY2") == {"fps_cap": 0, "render_scale": 0.5, "fit": "fill"}
    assert a.playback("beta", "DISPLAY1")["fit"] == "fill"


def test_old_per_wallpaper_settings_carry_over(env):
    a = env.app
    a.set_wallpaper("alpha", "DISPLAY1")
    a.settings.set_wall_opt("alpha", "fps_cap", 45)
    a.settings.set_wall_opt("alpha", "fit", "fit")
    a._migrate_fps()
    assert a.playback("alpha", "DISPLAY1") == {"fps_cap": 45, "render_scale": 1.0, "fit": "fit"}
    assert a.playback("alpha", "DISPLAY2") == {"fps_cap": 0, "render_scale": 1.0, "fit": "fit"}
    assert a.settings.wall_opt("alpha", "fps_cap") is None


def test_apply_playback_to_all_monitors(env):
    a = env.app
    a.set_wallpaper("alpha", "DISPLAY1")
    a.set_wallpaper("beta", "DISPLAY2")
    a.set_playback("alpha", "fps_cap", 45, "DISPLAY1")
    a.set_playback("alpha", "fit", "stretch", "DISPLAY1")
    assert a.apply_playback_to_all("DISPLAY1") == 2
    assert a.playback("beta", "DISPLAY2") == {"fps_cap": 45, "render_scale": 1.0, "fit": "stretch"}
    assert a.monitor_fps("DISPLAY3") == 45
    with pytest.raises(ValueError):
        a.apply_playback_to_all("DISPLAY3")                     # nothing on that monitor to copy from


def test_playback_input_is_checked(env):
    a, api = env.app, Api(env.app)
    assert api.set_playback("alpha", "fps_cap", 9999) == {"ok": True, "value": 240}                       # clamped
    assert api.set_playback("alpha", "fit", "sideways")["ok"] is False and api.set_playback("alpha", "bogus", 1)["ok"] is False
    assert api.set_playback("ghost", "fit", "fill")["ok"] is False and api.set_playback("alpha", "fps_cap", "fast")["ok"] is False
    assert api.apply_playback_all("DISPLAY1")["ok"] is False


# ---------------------------------------------------------------- library folder
def test_changing_the_library_folder_moves_wallpapers_and_keeps_them_on_their_monitors(env, tmp_path):
    a = env.app
    a.set_wallpaper("alpha", "DISPLAY1")
    new = tmp_path / "elsewhere" / "wallpapers"
    r = Api(a).set_library_dir(str(new), True)
    assert r == {"ok": True, "moved": 2, "skipped": 0} and a.lib.dir == new and sorted(p.name for p in new.glob("*.spinewall")) == ["alpha.spinewall", "beta.spinewall"]
    assert a.settings.get("library_dir") == str(new) and a.library_path() == new
    assert a.wallpaper_for("DISPLAY1") == "alpha" and list(a.screens) == ["DISPLAY1"]          # still playing, nothing lost
    st = Api(a).state()
    assert st["library_dir"] == str(new) and st["library_default"] is False and [w["id"] for w in st["walls"]] == ["alpha", "beta"]
    r = Api(a).set_library_dir(None, True)                      # back to the default
    assert r["ok"] and a.settings.get("library_dir") is None and a.lib.dir == a.library_path() and a.wallpaper_for("DISPLAY1") == "alpha"


def test_switching_without_moving_leaves_the_old_wallpapers_behind(env, tmp_path):
    a = env.app
    a.set_wallpaper("alpha", "DISPLAY1")
    old = a.lib.dir
    r = a.change_library(str(tmp_path / "empty"), move=False)
    assert r == {"moved": 0, "skipped": 0} and a.lib.list() == [] and (old / "alpha.spinewall").exists()
    assert a.wallpaper_for("DISPLAY1") is None and a.screens == {}                               # the monitor lets go of a wallpaper that is gone


def test_library_move_never_overwrites_and_rejects_bad_folders(env, tmp_path):
    a = env.app
    new = tmp_path / "dest"
    new.mkdir()
    (new / "alpha.spinewall").write_bytes(b"precious")
    assert a.change_library(str(new), True) == {"moved": 1, "skipped": 1} and (new / "alpha.spinewall").read_bytes() == b"precious"
    blocker = tmp_path / "afile"
    blocker.write_text("x")
    r = Api(a).set_library_dir(str(blocker / "sub"), True)
    assert r["ok"] is False and "Can't use that folder" in r["error"] and a.lib.dir == new      # unchanged after a failure


def test_library_folder_is_locked_by_the_environment_override(env, tmp_path, monkeypatch):
    monkeypatch.setenv("SPINEWALL_LIBRARY", str(env.app.lib.dir))
    assert Api(env.app).set_library_dir(str(tmp_path / "x"), True)["ok"] is False and Api(env.app).state()["library_locked"] is True


# ---------------------------------------------------------------- GPU priority setting
def test_gpu_priority_follows_the_setting_unless_the_command_line_decides(env):
    a = env.app
    assert a.prio_level() == "high" and a.gpu_priority == "high"                                 # on by default
    assert Api(a).set_setting("gpu_priority", "off")["ok"] and a.prio_level() is None and a.gpu_priority is None
    assert Api(a).set_setting("gpu_priority", "above")["ok"] and a.prio_level() == "above"
    assert Api(a).set_setting("gpu_priority", "realtime")["ok"] is False and a.settings.get("gpu_priority") == "above"
    a._prio_cli = "high"                                                                          # --gpu-priority wins
    assert a.prio_level() == "high"


def test_gpu_priority_is_applied_changed_and_withdrawn_live(env, monkeypatch):
    a, calls = env.app, []
    monkeypatch.setattr(winwall, "process_tree", lambda root: [(10, "msedgewebview2.exe"), (11, "msedgewebview2.exe")])
    monkeypatch.setattr(winwall, "set_gpu_priority", lambda pid, level: calls.append((pid, level)) or 0)
    a._gpu_priority_tick()
    assert calls == [(10, "high"), (11, "high")]                # on by default
    a._gpu_priority_tick()
    assert len(calls) == 2                                      # nothing new to do, nothing repeated
    a.set_setting("gpu_priority", "above")                      # changed in the settings: re-applied right away
    a._gpu_priority_tick()
    assert calls[2:] == [(10, "above"), (11, "above")]
    a.set_setting("gpu_priority", "off")                        # switched off: the processes go back to normal
    a._gpu_priority_tick()
    assert calls[4:] == [(10, "normal"), (11, "normal")]
    a._gpu_priority_tick()
    assert len(calls) == 6


# ---------------------------------------------------------------- no black rectangle left behind after a wallpaper is removed
def _wait_for(cond, secs=3.0):
    import time
    end = time.time() + secs
    while time.time() < end and not cond():
        time.sleep(0.02)
    return cond()


def test_the_desktop_is_repainted_after_a_wallpaper_is_removed(env, monkeypatch):
    refreshes = []
    monkeypatch.setattr(winwall, "refresh_desktop", lambda: refreshes.append(1))
    a = env.app
    a.set_wallpaper("alpha", "all")
    assert refreshes == []                                      # opening windows needs no repaint
    a.set_wallpaper(None, "all")                                # three windows close together ...
    assert _wait_for(lambda: len(refreshes) >= 1) and a.screens == {}
    import time
    time.sleep(0.8)
    assert len(refreshes) == 1                                  # ... and the desktop is asked to repaint once, after they are gone
    a.set_wallpaper("beta", "DISPLAY2")
    a.set_wallpaper("alpha", "DISPLAY2")                        # switching wallpaper on a monitor reuses its window: nothing to repaint
    time.sleep(0.8)
    assert len(refreshes) == 1
    a.set_wallpaper(None, "DISPLAY2")                           # removing it again repaints again
    assert _wait_for(lambda: len(refreshes) == 2)


def test_quitting_repaints_the_desktop_too(env, monkeypatch):
    refreshes = []
    monkeypatch.setattr(winwall, "refresh_desktop", lambda: refreshes.append(1))
    a = env.app
    a.set_wallpaper("alpha", "DISPLAY1")
    a.quit()
    assert refreshes == [1] and all(w.destroyed for w in env.made)
    a.quit()                                                    # a second call does nothing
    assert refreshes == [1]


def test_refresh_desktop_asks_windows_to_reload_the_current_wallpaper(monkeypatch):
    calls = []
    fake = types.SimpleNamespace(SystemParametersInfoW=lambda *a: calls.append(a) or 1)
    monkeypatch.setattr(winwall, "IS_WIN", True)
    monkeypatch.setattr(winwall, "user32", fake, raising=False)
    winwall.refresh_desktop()
    assert calls == [(0x0014, 0, None, 0x01)]                   # SPI_SETDESKWALLPAPER, no path (reload), UPDATEINIFILE only: no broadcast to other wallpaper apps
    monkeypatch.setattr(winwall, "IS_WIN", False)
    winwall.refresh_desktop()
    assert len(calls) == 1                                      # a no-op off Windows


# ---------------------------------------------------------------- renaming
def test_renaming_changes_the_name_everywhere_but_not_the_wallpaper(env):
    a, api = env.app, Api(env.app)
    a.set_wallpaper("alpha", "DISPLAY2")
    assert api.rename("alpha", "  My   night   city  ") == {"ok": True, "name": "My night city"}        # whitespace tidied
    st = api.state()
    w = next(x for x in st["walls"] if x["id"] == "alpha")
    assert w["name"] == "My night city" and w["orig_name"] == "alpha" and w["id"] == "alpha" and next(s for s in st["screens"] if s["name"] == "DISPLAY2")["wallpaper_name"] == "My night city"
    assert a.wallpaper_for("DISPLAY2") == "alpha" and "alpha" in a.screens["DISPLAY2"].win.url.replace("%2F", "/")        # still the same wallpaper on the same monitor
    assert (a.lib.dir / "alpha.spinewall").exists() and next(e for e in a.lib.list() if e["id"] == "alpha")["name"] == "alpha"   # the file and its own name are untouched
    assert api.rename("alpha", "x" * 200)["name"] == "x" * 80                                              # sensible length
    assert api.rename("alpha", "   ")["name"] == "alpha" and api.state()["walls"][0]["name"] == "alpha"   # empty = back to the original
    assert api.rename("alpha", "alpha")["name"] == "alpha" and a.settings.wall_opt("alpha", "name") is None
    assert api.rename("ghost", "Nope")["ok"] is False


def test_a_rename_survives_a_restart_and_a_library_move(env, tmp_path):
    a = env.app
    a.rename_wallpaper("beta", "Beta renamed")
    a.change_library(str(tmp_path / "moved"), True)
    assert [w["name"] for w in a.walls()] == ["alpha", "Beta renamed"]
    from spinewall.settings import Settings
    from spinewall import paths
    assert Settings(paths.settings_file()).wall_opt("beta", "name") == "Beta renamed"                      # it is on disk, not just in memory

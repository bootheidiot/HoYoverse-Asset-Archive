"""'Hold wallpaper intros until I'm signed in': pages are loaded with hold=1 while Windows is locked, and released once the user's desktop has been in front for a moment.
Windows' lock state is replaced by a flag the tests flip; the real check (winwall.session_interactive) only exists on Windows."""
import urllib.parse

import pytest

from spinewall import winwall
from spinewall.app import App
from tests.test_monitors import env, walls          # noqa: F401  (the fixture)


@pytest.fixture
def lock(monkeypatch):
    state = {"interactive": False}
    monkeypatch.setattr(winwall, "session_interactive", lambda: state["interactive"])
    return state


def q(url):
    return urllib.parse.parse_qs(urllib.parse.urlparse(url).query)


def test_on_by_default_and_off_means_nothing_is_held(env, lock):
    a = env.app
    assert a.settings.get("intro_after_signin") is True
    a.set_setting("intro_after_signin", False)
    a.set_wallpaper("alpha", "DISPLAY1")
    sc = a.screens["DISPLAY1"]
    assert "hold" not in q(sc.win.url) and not sc.held


def test_locked_session_loads_the_page_held(env, lock):
    a = env.app
    a.set_setting("intro_after_signin", True)
    a.set_wallpaper("alpha", "DISPLAY1")
    sc = a.screens["DISPLAY1"]
    assert q(sc.win.url)["hold"] == ["1"] and q(sc.win.url)["intro"] == ["1"] and sc.held
    lock["interactive"] = True
    a.set_wallpaper("beta", "DISPLAY1")                         # reloads: the desktop is in front now, so no hold
    assert "hold" not in q(sc.win.url) and not sc.held


def test_signed_in_session_or_no_intro_or_video_is_never_held(env, lock):
    a = env.app
    a.set_setting("intro_after_signin", True)
    lock["interactive"] = True
    a.set_wallpaper("alpha", "DISPLAY1")
    assert not a.screens["DISPLAY1"].held
    lock["interactive"] = False
    a.settings.set_wall_opt("beta", "intro", False)             # the user turned this wallpaper's intro off: nothing to wait for
    a.set_wallpaper("beta", "DISPLAY2")
    assert "hold" not in q(a.screens["DISPLAY2"].win.url) and not a.screens["DISPLAY2"].held
    assert not a._should_hold(None)


def test_release_waits_for_the_desktop_and_a_settle_time(env, lock):
    a = env.app
    a.set_setting("intro_after_signin", True)
    a.set_wallpaper("alpha", "all")
    sent = []
    a._js_screen = lambda sc, code: sent.append((sc.name, code)) or "ok"
    since = None
    for t in (0.0, 5.0, 60.0):                                  # still locked: nothing is sent, however long it takes
        since = a._hold_tick(since, t)
    assert not sent and since is None and all(sc.held for sc in a.screens.values())
    lock["interactive"] = True
    since = a._hold_tick(since, 100.0)                          # just arrived: wait for the unlock animation
    assert not sent and since == 100.0
    since = a._hold_tick(since, 100.0 + a.HOLD_SETTLE - 0.1)
    assert not sent
    since = a._hold_tick(since, 100.0 + a.HOLD_SETTLE)
    assert sorted(n for n, _ in sent) == ["DISPLAY1", "DISPLAY2", "DISPLAY3"] and all("wall.release()" in c for _, c in sent)
    assert not any(sc.held for sc in a.screens.values())
    n = len(sent)
    a._hold_tick(since, 200.0)                                  # nothing held any more: nothing is sent again
    assert len(sent) == n


def test_locking_again_during_the_settle_time_starts_it_over(env, lock):
    a = env.app
    a.set_setting("intro_after_signin", True)
    a.set_wallpaper("alpha", "DISPLAY1")
    a._js_screen = lambda sc, code: "ok"
    lock["interactive"] = True
    since = a._hold_tick(None, 10.0)
    lock["interactive"] = False
    since = a._hold_tick(since, 10.5)
    assert since is None
    lock["interactive"] = True
    since = a._hold_tick(since, 10.9)
    since = a._hold_tick(since, 10.9 + a.HOLD_SETTLE - 0.1)
    assert a.screens["DISPLAY1"].held                           # the clock restarted at 10.9


def test_page_not_ready_to_receive_the_release_is_asked_again(env, lock):
    a = env.app
    a.set_setting("intro_after_signin", True)
    a.set_wallpaper("alpha", "DISPLAY1")
    lock["interactive"] = True
    replies = iter([None, "wait", "ok"])                        # page not loaded yet, script not defined yet, then there
    a._js_screen = lambda sc, code: next(replies)
    since = a._hold_tick(None, 0.0)
    for t in (2.0, 3.0, 4.0):
        since = a._hold_tick(since, t)
    assert not a.screens["DISPLAY1"].held


def test_turning_the_setting_off_releases_at_once(env, lock):
    a = env.app
    a.set_setting("intro_after_signin", True)
    a.set_wallpaper("alpha", "DISPLAY1")
    assert a.screens["DISPLAY1"].held
    a._js_screen = lambda sc, code: "ok"
    a.set_setting("intro_after_signin", False)                  # still locked, but the user no longer wants the hold
    a._hold_tick(None, 0.0)
    assert not a.screens["DISPLAY1"].held


def test_setting_is_a_validated_boolean(env):
    a = env.app
    assert a.set_setting("intro_after_signin", 1) is True
    assert a.settings.get("intro_after_signin") is True


def test_session_interactive_is_true_off_windows():
    if winwall.IS_WIN:
        pytest.skip("the real check needs a real session")
    assert winwall.session_interactive() is True


def test_manager_has_the_checkbox_and_saves_it():
    from pathlib import Path
    html = (Path(__file__).resolve().parent.parent / "manager" / "index.html").read_text(encoding="utf-8")
    assert 'id="intro_after_signin"' in html
    assert html.count("intro_after_signin") >= 3                # the checkbox, loading it, saving it


# ---- the boot case: the start-with-Windows (Run key) entry launches SpineWall *after* sign-in, so "not locked" alone says nothing about whether the desktop is showing

@pytest.fixture
def shell(monkeypatch, lock):
    """On top of `lock`: whether Explorer's taskbar + desktop are up, and how long ago the session was signed in to."""
    state = {"ready": True, "age": 3600.0}
    monkeypatch.setattr(winwall, "desktop_ready", lambda: lock["interactive"] and state["ready"])
    monkeypatch.setattr(winwall, "logon_age", lambda: state["age"])
    return state


def test_freshly_signed_in_session_is_held_even_though_it_is_unlocked(env, lock, shell):
    a = env.app
    a.set_setting("intro_after_signin", True)
    lock["interactive"] = True
    shell["age"] = 5.0                                          # autostart: the process only exists because the user just signed in
    a.set_wallpaper("alpha", "DISPLAY1")
    sc = a.screens["DISPLAY1"]
    assert sc.held and q(sc.win.url)["hold"] == ["1"]
    shell["age"] = a.FRESH_LOGON + 1                            # an old session, or one whose age can't be read: plays straight away
    a.set_wallpaper("beta", "DISPLAY1")
    assert not sc.held and "hold" not in q(sc.win.url)
    shell["age"] = None
    a.set_wallpaper("alpha", "DISPLAY1")
    assert not sc.held


def test_unlocked_but_no_desktop_yet_is_held(env, lock, shell):
    a = env.app
    a.set_setting("intro_after_signin", True)
    lock["interactive"] = True
    shell["ready"] = False                                      # Welcome animation still up / Explorer still starting
    a.set_wallpaper("alpha", "DISPLAY1")
    assert a.screens["DISPLAY1"].held


def test_fresh_logon_intro_starts_a_settle_time_after_the_desktop_shows(env, lock, shell):
    a = env.app
    a.set_setting("intro_after_signin", True)
    lock["interactive"], shell["ready"], shell["age"] = True, False, 3.0
    a.set_wallpaper("alpha", "DISPLAY1")
    sent = []
    a._js_screen = lambda sc, code: sent.append(code) or "ok"
    since = None
    for t in (0.0, 1.0, 10.0):                                  # the desktop isn't up: nothing, however long (until SHELL_WAIT_MAX)
        since = a._hold_tick(since, t)
    assert not sent and since is None and a.screens["DISPLAY1"].held
    shell["ready"] = True
    since = a._hold_tick(since, 12.0)
    assert not sent and since == 12.0
    since = a._hold_tick(since, 12.0 + a.HOLD_SETTLE - 0.1)
    assert not sent
    a._hold_tick(since, 12.0 + a.HOLD_SETTLE)
    assert len(sent) == 1 and "wall.release()" in sent[0] and not a.screens["DISPLAY1"].held


def test_a_desktop_that_never_shows_a_taskbar_does_not_hold_forever(env, lock, shell):
    a = env.app
    a.set_setting("intro_after_signin", True)
    lock["interactive"], shell["ready"] = True, False           # e.g. a replacement shell: unlocked, but there is no Explorer taskbar to wait for
    a.set_wallpaper("alpha", "DISPLAY1")
    a._js_screen = lambda sc, code: "ok"
    since = a._hold_tick(None, 0.0)
    since = a._hold_tick(since, a.SHELL_WAIT_MAX - 0.1)
    assert a.screens["DISPLAY1"].held
    since = a._hold_tick(since, a.SHELL_WAIT_MAX)               # gave up waiting: the usual settle time, then the intro plays
    assert a.screens["DISPLAY1"].held
    a._hold_tick(since, a.SHELL_WAIT_MAX + a.HOLD_SETTLE)
    assert not a.screens["DISPLAY1"].held


def test_a_locked_screen_is_waited_out_however_long_it_takes(env, lock, shell):
    a = env.app
    a.set_setting("intro_after_signin", True)
    a.set_wallpaper("alpha", "DISPLAY1")                        # locked
    a._js_screen = lambda sc, code: "ok"
    since = None
    for t in (0.0, a.SHELL_WAIT_MAX, a.SHELL_WAIT_MAX * 10):    # the shell give-up timer only runs while the desktop is in front
        since = a._hold_tick(since, t)
    assert since is None and a.screens["DISPLAY1"].held


def test_off_windows_the_new_checks_never_hold():
    if winwall.IS_WIN:
        pytest.skip("the real checks need a real session")
    assert winwall.logon_age() is None
    assert winwall.desktop_ready() is True

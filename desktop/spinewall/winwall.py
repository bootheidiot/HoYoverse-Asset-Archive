"""Windows-only plumbing: monitors, attaching a window behind the desktop icons, deciding when to pause. Every function degrades to a no-op elsewhere."""
from __future__ import annotations
import ctypes
import logging
import re
import sys

log = logging.getLogger("spinewall.win")
IS_WIN = sys.platform == "win32"

if IS_WIN:
    from ctypes import wintypes
    user32, kernel32, shell32 = ctypes.windll.user32, ctypes.windll.kernel32, ctypes.windll.shell32
    dwmapi = ctypes.windll.dwmapi
    WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    MONITORENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HMONITOR, wintypes.HDC, ctypes.POINTER(wintypes.RECT), wintypes.LPARAM)

    class MONITORINFOEXW(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.DWORD), ("rcMonitor", wintypes.RECT), ("rcWork", wintypes.RECT), ("dwFlags", wintypes.DWORD), ("szDevice", wintypes.WCHAR * 32)]

    class DISPLAY_DEVICEW(ctypes.Structure):
        _fields_ = [("cb", wintypes.DWORD), ("DeviceName", wintypes.WCHAR * 32), ("DeviceString", wintypes.WCHAR * 128), ("StateFlags", wintypes.DWORD),
                    ("DeviceID", wintypes.WCHAR * 128), ("DeviceKey", wintypes.WCHAR * 128)]

    class SYSTEM_POWER_STATUS(ctypes.Structure):
        _fields_ = [("ACLineStatus", ctypes.c_ubyte), ("BatteryFlag", ctypes.c_ubyte), ("BatteryLifePercent", ctypes.c_ubyte), ("SystemStatusFlag", ctypes.c_ubyte),
                    ("BatteryLifeTime", wintypes.DWORD), ("BatteryFullLifeTime", wintypes.DWORD)]

    class WTSINFOW(ctypes.Structure):                           # wtsapi32.h; only LogonTime / CurrentTime are used (both FILETIME-style 100 ns ticks)
        _fields_ = [("State", ctypes.c_int), ("SessionId", wintypes.DWORD), ("IncomingBytes", wintypes.DWORD), ("OutgoingBytes", wintypes.DWORD),
                    ("IncomingFrames", wintypes.DWORD), ("OutgoingFrames", wintypes.DWORD), ("IncomingCompressedBytes", wintypes.DWORD),
                    ("OutgoingCompressedBytes", wintypes.DWORD), ("WinStationName", wintypes.WCHAR * 32), ("Domain", wintypes.WCHAR * 17),
                    ("UserName", wintypes.WCHAR * 21), ("ConnectTime", ctypes.c_int64), ("DisconnectTime", ctypes.c_int64),
                    ("LastInputTime", ctypes.c_int64), ("LogonTime", ctypes.c_int64), ("CurrentTime", ctypes.c_int64)]

GWL_STYLE, GWL_EXSTYLE = -16, -20
WS_POPUP, WS_CHILD, WS_CAPTION, WS_THICKFRAME, WS_VISIBLE = 0x80000000, 0x40000000, 0x00C00000, 0x00040000, 0x10000000
WS_EX_TOOLWINDOW, WS_EX_NOACTIVATE, WS_EX_APPWINDOW = 0x00000080, 0x08000000, 0x00040000
SWP_NOACTIVATE, SWP_SHOWWINDOW, SWP_FRAMECHANGED, SWP_NOZORDER = 0x0010, 0x0040, 0x0020, 0x0004
HWND_BOTTOM = 1


def set_dpi_aware() -> None:
    """Per-monitor DPI awareness, so window rectangles and the web page's pixels agree. Call before creating any window."""
    if not IS_WIN:
        return
    try:
        ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))      # PER_MONITOR_AWARE_V2
    except Exception:
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(2)
        except Exception:
            try:
                user32.SetProcessDPIAware()
            except Exception:
                pass


def single_instance(name: str = "SpineWallSingleton") -> bool:
    """True if we are the first instance."""
    if not IS_WIN:
        return True
    h = kernel32.CreateMutexW(None, False, "Local\\" + name)
    already = kernel32.GetLastError() == 183       # ERROR_ALREADY_EXISTS
    if already:
        return False
    single_instance._h = h    # keep the handle alive
    return True


def parse_interface_id(path: str) -> str | None:
    """A monitor's hardware identity from its device interface path, e.g. r"\\\\?\\DISPLAY#GSM5B09#5&1a2b3c&0&UID4352#{e6f07b5f-...}" -> "GSM5B09#5&1a2b3c&0&UID4352".
    The first part is the monitor model (from its EDID), the second says which GPU output it is plugged into. Together they stay the same whether the monitor is
    switched on or off, plugged in or out, and whichever other monitors are connected, unlike Windows' "DISPLAYn" names, which are handed out in the order monitors
    happen to be detected. None when the path doesn't look like one (virtual displays, remote sessions)."""
    parts = (path or "").split("#")
    if len(parts) < 3 or not parts[0].upper().endswith("DISPLAY") or not parts[1] or not parts[2]:
        return None
    return f"{parts[1]}#{parts[2]}"


def _hardware_id(device: str) -> str | None:
    """The stable identity of the monitor attached to the display device `device` (r"\\\\.\\DISPLAY2"), None if Windows won't say."""
    dd = DISPLAY_DEVICEW()
    dd.cb = ctypes.sizeof(DISPLAY_DEVICEW)
    i, first = 0, None
    while user32.EnumDisplayDevicesW(device, i, ctypes.byref(dd), 0x1):                # EDD_GET_DEVICE_INTERFACE_NAME: the path above, not the "MONITOR\\...\\0001" form whose number changes
        hid = parse_interface_id(dd.DeviceID)
        if hid and dd.StateFlags & 0x1:                                                # DISPLAY_DEVICE_ACTIVE
            return hid
        first = first or hid
        i += 1
    return first


def monitors() -> list[dict]:
    """[{index, number, x, y, w, h, primary, name, device}] in virtual-desktop pixels.
    `name` identifies the physical monitor (see parse_interface_id) and is what every setting is saved under, so a monitor keeps its wallpaper when another one
    (say a TV) appears and Windows renumbers the displays. `device` is Windows' current "DISPLAYn" name, only used for the number shown in the app."""
    if not IS_WIN:
        return [{"index": 0, "number": 1, "x": 0, "y": 0, "w": 1920, "h": 1080, "primary": True, "name": "Display", "device": "Display"}]
    found: list[dict] = []

    def cb(hmon, hdc, rect, data):
        mi = MONITORINFOEXW()
        mi.cbSize = ctypes.sizeof(MONITORINFOEXW)
        user32.GetMonitorInfoW(hmon, ctypes.byref(mi))
        r = mi.rcMonitor
        device = mi.szDevice.strip("\\.")
        try:
            hid = _hardware_id(mi.szDevice)
        except Exception:
            log.debug("could not read the hardware id of %s", mi.szDevice, exc_info=True)
            hid = None
        found.append({"x": r.left, "y": r.top, "w": r.right - r.left, "h": r.bottom - r.top, "primary": bool(mi.dwFlags & 1), "name": hid or device, "device": device})
        return True

    user32.EnumDisplayMonitors(None, None, MONITORENUMPROC(cb), 0)
    found.sort(key=lambda m: (not m["primary"], m["x"], m["y"]))
    seen: set[str] = set()
    for i, m in enumerate(found):
        if m["name"] in seen:                                           # two monitors reporting the same identity (cloned, or a driver that gives none): keep them apart
            m["name"] += "@" + m["device"]
        seen.add(m["name"])
        m["index"] = i
        tail = re.search(r"(\d+)$", m["device"])
        m["number"] = int(tail.group(1)) if tail else i + 1             # "DISPLAY2" -> 2, the number Windows shows in Settings > Display
    return found


def pick_monitor(index: int) -> dict:
    ms = monitors()
    if index is not None and 0 <= index < len(ms):
        return ms[index]
    return next((m for m in ms if m["primary"]), ms[0])


def find_window(title: str) -> int:
    return int(user32.FindWindowW(None, title) or 0) if IS_WIN else 0


def _workerw_candidates() -> list[tuple[str, int]]:
    """The windows the desktop wallpaper can be parented to, best first."""
    progman = user32.FindWindowW("Progman", None)
    if not progman:
        return []
    res = wintypes.DWORD()
    user32.SendMessageTimeoutW(progman, 0x052C, 0xD, 0x1, 0x0, 1000, ctypes.byref(res))   # ask Explorer to create the WorkerW layer
    out: list[tuple[str, int]] = []
    child = user32.FindWindowExW(progman, None, "WorkerW", None)                          # Windows 11 24H2+: a child of Progman
    if child:
        out.append(("progman-workerw", int(child)))
    found = []

    def cb(hwnd, lparam):                                                                 # older layout: the WorkerW *after* the one holding the icons
        if user32.FindWindowExW(hwnd, None, "SHELLDLL_DefView", None):
            w = user32.FindWindowExW(None, hwnd, "WorkerW", None)
            if w:
                found.append(int(w))
        return True

    user32.EnumWindows(WNDENUMPROC(cb), 0)
    out += [("workerw", w) for w in found]
    out.append(("progman", int(progman)))
    return out


def attach_to_desktop(hwnd: int, mon: dict, mode: str = "auto") -> str:
    """Re-parent `hwnd` under the desktop so it sits behind the icons and covers monitor `mon`. Returns a description of what was done."""
    if not IS_WIN or not hwnd:
        return "not attached (not Windows, or no window)"
    style = user32.GetWindowLongW(hwnd, GWL_STYLE)
    style = (style & ~(WS_POPUP | WS_CAPTION | WS_THICKFRAME)) | WS_CHILD | WS_VISIBLE
    ex = (user32.GetWindowLongW(hwnd, GWL_EXSTYLE) | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) & ~WS_EX_APPWINDOW
    if mode == "window":                                   # fallback: an ordinary borderless window sent to the bottom of the z-order (covers the icons)
        user32.SetWindowLongW(hwnd, GWL_EXSTYLE, ex)
        user32.SetWindowPos(hwnd, HWND_BOTTOM, mon["x"], mon["y"], mon["w"], mon["h"], SWP_NOACTIVATE | SWP_SHOWWINDOW)
        return "window mode (covers the desktop icons)"
    cands = _workerw_candidates()
    if mode in ("workerw", "progman"):
        cands = [c for c in cands if c[0].endswith(mode) or (mode == "workerw" and c[0] == "progman-workerw")] or cands
    if not cands:
        log.warning("no desktop window found to attach to")
        return "failed: no desktop window found"
    kind, parent = cands[0]
    user32.SetWindowLongW(hwnd, GWL_STYLE, style)
    user32.SetWindowLongW(hwnd, GWL_EXSTYLE, ex)
    user32.SetParent(hwnd, parent)
    place(hwnd, mon, parent)
    return f"attached to {kind}"


def window_rect(hwnd: int) -> tuple[int, int, int, int] | None:
    """Where the window really is, in virtual-desktop (screen) pixels: (x, y, w, h). None if it can't be read (not Windows, window gone).
    A child of the desktop keeps the position it was given *relative to its parent*, and the parent (Explorer's WorkerW) covers the whole virtual desktop: when a monitor
    left of or above the others appears or disappears, the desktop's origin moves and every child slides with it, although no monitor's own position changed."""
    if not IS_WIN or not hwnd:
        return None
    r = wintypes.RECT()
    if not user32.GetWindowRect(hwnd, ctypes.byref(r)):
        return None
    return (r.left, r.top, r.right - r.left, r.bottom - r.top)


def place(hwnd: int, mon: dict, parent: int | None = None) -> None:
    """Move/resize the (already parented) window onto `mon`."""
    if not IS_WIN or not hwnd:
        return
    parent = parent or user32.GetParent(hwnd)
    pt = wintypes.POINT(mon["x"], mon["y"])
    if parent:
        user32.ScreenToClient(parent, ctypes.byref(pt))       # child coordinates are relative to the parent's client area
    user32.SetWindowPos(hwnd, None, pt.x, pt.y, mon["w"], mon["h"], SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED | SWP_NOZORDER)


# ---- when to pause ----------------------------------------------------------------------------------------------------------
_SKIP_CLASSES = {"Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "SysListView32", "XamlExplorerHostIslandWindow", "Windows.UI.Core.CoreWindow"}


def _cloaked(hwnd) -> bool:
    v = wintypes.DWORD()
    return dwmapi.DwmGetWindowAttribute(hwnd, 14, ctypes.byref(v), ctypes.sizeof(v)) == 0 and v.value != 0


def cover_reason(mon: dict) -> str:
    """'' if nothing hides the wallpaper on `mon`, else a short description of why it counts as covered (the app logs it when a screen pauses).
    Everything here is judged per monitor: the foreground window must actually sit on `mon`. Windows' own "notification state" (SHQueryUserNotificationState) is
    system-wide, so it is only used as a second opinion for a window that is on this monitor, never on its own, and QUNS_BUSY (2) is not used at all: it is
    known to stay set after a full-screen app on *any* monitor, and would pause every monitor at once."""
    if not IS_WIN:
        return ""
    try:
        hwnd = user32.GetForegroundWindow()
        if not hwnd or not user32.IsWindowVisible(hwnd) or user32.IsIconic(hwnd) or _cloaked(hwnd):
            return ""
        cls = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(hwnd, cls, 256)
        if cls.value in _SKIP_CLASSES:
            return ""
        r = wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        overlap_w = min(r.right, mon["x"] + mon["w"]) - max(r.left, mon["x"])
        overlap_h = min(r.bottom, mon["y"] + mon["h"]) - max(r.top, mon["y"])
        if overlap_w <= 0 or overlap_h <= 0:
            return ""                                                   # the foreground window is on another monitor
        covers = overlap_w >= mon["w"] * 0.95 and overlap_h >= (mon["h"] - 60)    # covers (almost) the whole monitor; a maximised window leaves out the taskbar
        state = ctypes.c_int()
        notif = state.value if shell32.SHQueryUserNotificationState(ctypes.byref(state)) == 0 else 0
        if not covers and notif not in (3, 4):                         # 3 = D3D full screen, 4 = presentation mode
            return ""
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        what = "%s [%s] rect=(%d,%d,%d,%d), notification state %d" % (_exe_name(pid.value) or "?", cls.value, r.left, r.top, r.right, r.bottom, notif)
        return ("window covers the monitor: " if covers else "full-screen state on this monitor: ") + what
    except Exception:
        log.exception("cover_reason failed")
        return ""


def covered_by_foreground(mon: dict, own_titles: tuple[str, ...] = ()) -> bool:
    """True if a full-screen app (game, video, presentation) or a maximised window hides the wallpaper on `mon`."""
    return bool(cover_reason(mon))


def on_battery() -> bool:
    if not IS_WIN:
        return False
    try:
        s = SYSTEM_POWER_STATUS()
        return bool(kernel32.GetSystemPowerStatus(ctypes.byref(s))) and s.ACLineStatus == 0
    except Exception:
        return False


def session_interactive() -> bool:
    """False while Windows' secure desktop (lock screen, sign-in, UAC prompt) has the screen, True once the user's own desktop is in front.
    A normal program can't open the input desktop while Winlogon owns it (ERROR_ACCESS_DENIED); any other failure counts as interactive, so a hold never gets stuck."""
    if not IS_WIN:
        return True
    try:
        u32 = ctypes.WinDLL("user32", use_last_error=True)
        u32.OpenInputDesktop.restype = wintypes.HANDLE
        u32.OpenInputDesktop.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        u32.CloseDesktop.argtypes = [wintypes.HANDLE]
        h = u32.OpenInputDesktop(0, False, 0x0100)              # DESKTOP_SWITCHDESKTOP
        if h:
            u32.CloseDesktop(h)
            return True
        return ctypes.get_last_error() != 5                     # 5 = ERROR_ACCESS_DENIED
    except Exception:
        return True


def logon_age() -> float | None:
    """Seconds since this Windows session was signed in to (None if unknown or off Windows). SpineWall's start-with-Windows entry runs *after* sign-in, so a wallpaper loaded
    in the first moments of a session is one that opened behind the Welcome animation / a still-loading desktop, even though session_interactive() is already True then."""
    if not IS_WIN:
        return None
    try:
        w = ctypes.WinDLL("wtsapi32", use_last_error=True)
        w.WTSQuerySessionInformationW.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(wintypes.DWORD)]
        w.WTSFreeMemory.argtypes = [ctypes.c_void_p]
        buf, n = ctypes.c_void_p(), wintypes.DWORD()
        if not w.WTSQuerySessionInformationW(None, 0xFFFFFFFF, 24, ctypes.byref(buf), ctypes.byref(n)):      # WTS_CURRENT_SESSION, WTSSessionInfo
            return None
        try:
            info = WTSINFOW.from_address(buf.value)
            if n.value < ctypes.sizeof(WTSINFOW) or info.LogonTime <= 0 or info.CurrentTime < info.LogonTime:
                return None
            return (info.CurrentTime - info.LogonTime) / 1e7
        finally:
            w.WTSFreeMemory(buf)
    except Exception:
        log.debug("logon_age failed", exc_info=True)
        return None


def _shell_up() -> bool:
    """Explorer has put up its taskbar and its desktop (icon view): what you see right after the sign-in animation ends."""
    tray = user32.FindWindowW("Shell_TrayWnd", None)
    if not tray or not user32.IsWindowVisible(tray):
        return False
    progman = user32.FindWindowW("Progman", None)
    if not progman:
        return False
    if user32.FindWindowExW(progman, None, "SHELLDLL_DefView", None):
        return True
    found = []

    def cb(hwnd, lparam):                                                                 # the icon view lives under a WorkerW once a wallpaper layer exists
        if user32.FindWindowExW(hwnd, None, "SHELLDLL_DefView", None):
            found.append(hwnd)
            return False
        return True

    user32.EnumWindows(WNDENUMPROC(cb), 0)
    return bool(found)


def desktop_ready() -> bool:
    """True once the user's own desktop is really in front: not the lock / sign-in screen, and Explorer's taskbar and desktop are up.
    Unlike session_interactive() this is also False in the first seconds after sign-in, while the Welcome animation is still covering a desktop that is only just loading."""
    if not session_interactive():
        return False
    if not IS_WIN:
        return True
    try:
        return _shell_up()
    except Exception:
        log.debug("desktop_ready failed", exc_info=True)
        return True                                             # never leave a hold stuck on a check that can't run


def _exe_name(pid: int) -> str:
    """Lower-case file name of a process's executable ('' if it can't be read: protected / elevated processes)."""
    if not IS_WIN or not pid:
        return ""
    k = kernel32
    k.OpenProcess.restype = wintypes.HANDLE
    k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    k.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    k.CloseHandle.argtypes = [wintypes.HANDLE]
    h = k.OpenProcess(0x1000, False, pid)                       # PROCESS_QUERY_LIMITED_INFORMATION
    if not h:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(1024)
        n = wintypes.DWORD(len(buf))
        return buf.value.replace("/", "\\").rsplit("\\", 1)[-1].lower() if k.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(n)) else ""
    finally:
        k.CloseHandle(h)


def foreground_info() -> dict:
    """What the person is looking at, for the perf probe: {exe, fullscreen, mon}. `fullscreen` = the foreground window covers a whole monitor
    (exclusive full screen or a borderless game); `mon` = that monitor's index in monitors(), -1 if none. Only the program's file name is read, never a window title."""
    out = {"exe": "", "fullscreen": False, "mon": -1}
    if not IS_WIN:
        return out
    try:
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return out
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        out["exe"] = _exe_name(pid.value)
        if not user32.IsWindowVisible(hwnd) or user32.IsIconic(hwnd) or _cloaked(hwnd):
            return out
        cls = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(hwnd, cls, 256)
        if cls.value in _SKIP_CLASSES:
            return out
        r = wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        for m in monitors():
            if r.left <= m["x"] + 2 and r.top <= m["y"] + 2 and r.right >= m["x"] + m["w"] - 2 and r.bottom >= m["y"] + m["h"] - 2:
                out.update(fullscreen=True, mon=m["index"])
                break
    except Exception:
        log.exception("foreground_info failed")
    return out


# ---- GPU scheduling priority --------------------------------------------------------------------------------------------------
# When a game keeps the GPU saturated, the wallpaper's (tiny) GPU work waits its turn and its frames arrive late. Windows lets a process ask the GPU scheduler to
# treat it as more important (what OBS does). D3DKMT_SCHEDULINGPRIORITYCLASS: IDLE 0, BELOW_NORMAL 1, NORMAL 2, ABOVE_NORMAL 3, HIGH 4, REALTIME 5.
# REALTIME needs administrator rights; whether ABOVE_NORMAL / HIGH are allowed for an ordinary user is checked by trying (the result is logged).
GPU_PRIORITY = {"normal": 2, "above": 3, "high": 4, "realtime": 5}


def process_tree(root_pid: int) -> list[tuple[int, str]]:
    """(pid, exe name) of every descendant of `root_pid`: for SpineWall, the WebView2 browser, renderer and GPU processes."""
    if not IS_WIN:
        return []

    class PROCESSENTRY32W(ctypes.Structure):
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD), ("th32DefaultHeapID", ctypes.c_size_t),
                    ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD), ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", wintypes.LONG),
                    ("dwFlags", wintypes.DWORD), ("szExeFile", wintypes.WCHAR * 260)]

    k = kernel32
    k.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    k.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    k.Process32FirstW.argtypes = k.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    k.CloseHandle.argtypes = [wintypes.HANDLE]
    snap = k.CreateToolhelp32Snapshot(0x2, 0)                  # TH32CS_SNAPPROCESS
    if not snap or snap == wintypes.HANDLE(-1).value:
        return []
    procs: dict[int, tuple[int, str]] = {}
    try:
        e = PROCESSENTRY32W()
        e.dwSize = ctypes.sizeof(e)
        ok = k.Process32FirstW(snap, ctypes.byref(e))
        while ok:
            procs[e.th32ProcessID] = (e.th32ParentProcessID, e.szExeFile)
            ok = k.Process32NextW(snap, ctypes.byref(e))
    finally:
        k.CloseHandle(snap)
    out, frontier = [], {root_pid}
    while frontier:
        kids = {pid for pid, (parent, _) in procs.items() if parent in frontier and pid != root_pid and pid not in {p for p, _ in out}}
        out += [(pid, procs[pid][1]) for pid in sorted(kids)]
        frontier = kids
    return out


def set_gpu_priority(pid: int, level: str) -> int | None:
    """Ask the GPU scheduler to give process `pid` priority `level` (a GPU_PRIORITY key). Returns the NTSTATUS (0 = success), None if the process couldn't be opened."""
    if not IS_WIN:
        return None
    k = kernel32
    k.OpenProcess.restype = wintypes.HANDLE
    k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    k.CloseHandle.argtypes = [wintypes.HANDLE]
    h = k.OpenProcess(0x1FFFFF, False, pid) or k.OpenProcess(0x1600, False, pid)      # all access, else set + query information
    if not h:
        return None
    try:
        fn = ctypes.windll.gdi32.D3DKMTSetProcessSchedulingPriorityClass
        fn.argtypes, fn.restype = [wintypes.HANDLE, ctypes.c_int], ctypes.c_long
        return fn(h, GPU_PRIORITY[level]) & 0xFFFFFFFF
    finally:
        k.CloseHandle(h)


def apply_gpu_priority(level: str, done: dict, root_pid: int | None = None) -> list[str]:
    """Apply `level` to every not-yet-handled descendant process of ours (WebView2 starts and restarts them over time); returns one log line per process."""
    import os
    lines = []
    for pid, exe in process_tree(root_pid or os.getpid()):
        if pid in done:
            continue
        st = set_gpu_priority(pid, level)
        done[pid] = st
        lines.append(f"GPU priority {level} for {exe} (pid {pid}): " + ("ok" if st == 0 else "could not open the process" if st is None else f"refused, status 0x{st:08X}"))
    return lines


def refresh_desktop() -> None:
    """Make Windows repaint the real desktop wallpaper.
    Our window lives inside the desktop's WorkerW. When it is destroyed, the WorkerW keeps what was last painted there, so the monitor stays black until something redraws the
    desktop (before this, until SpineWall was restarted). Asking the system to reload the *current* wallpaper (SPI_SETDESKWALLPAPER with no path, which is what Lively does) repaints
    it without changing which wallpaper is set, so the person's normal wallpaper, or whatever Lively / Wallpaper Engine is showing there, comes back."""
    if not IS_WIN:
        return
    try:
        user32.SystemParametersInfoW(0x0014, 0, None, 0x01)         # SPI_SETDESKWALLPAPER, no path, SPIF_UPDATEINIFILE (not SENDCHANGE: other wallpaper apps are not told)
    except Exception:
        log.exception("refresh_desktop failed")


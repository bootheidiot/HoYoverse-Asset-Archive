"""Perf probe (`python -m spinewall --probe`): every few seconds, ask the player for its frame-pacing stats (player/perf.js) and append one CSV row to
~/SpineWall/probe.csv together with what was going on: which program was in front, whether it covered a whole monitor (a game), and optionally the GPU load.
It is a plain CSV: open it in any spreadsheet and compare the rows with and without a game in front.

Nothing here touches the render path. The only costs are one evaluate_js call per interval and, with --probe-gpu, one nvidia-smi run per interval
(left opt-in: polling the driver can itself cause tiny hitches on some systems, which is exactly what we're trying not to measure)."""
from __future__ import annotations
import csv
import json
import logging
import os
import shutil
import subprocess
import sys
import threading
import time

from . import paths, winwall

log = logging.getLogger("spinewall.probe")

PLAYER_FIELDS = ["frames", "ticks", "dropped", "fps", "dt_p50", "dt_p95", "dt_p99", "dt_max", "dt_std", "hitches", "hitches_js", "hitches_other", "long40",
                 "js_p50", "js_p99", "js_max", "fps_cap", "scale", "lean", "canvas", "paused"]
FIELDS = ["time", "wallpaper", "fg_exe", "fg_fullscreen", "fg_mon", "gpu_util", "gpu_mem_mb"] + PLAYER_FIELDS + ["gpu_prio", "monitor"]


def gpu_stats() -> tuple[str, str]:
    """(utilisation %, memory MB) of the first NVIDIA GPU, or ('', '') if nvidia-smi isn't there / fails."""
    exe = shutil.which("nvidia-smi")
    if not exe:
        return "", ""
    try:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
        out = subprocess.run([exe, "--query-gpu=utilization.gpu,memory.used", "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=3, creationflags=flags)
        a, b = (out.stdout.strip().splitlines()[0].split(",") + ["", ""])[:2]
        return a.strip(), b.strip()
    except Exception:
        return "", ""


def read_rows(path) -> list[dict]:
    """Every row as a dict keyed by FIELDS, even from a file written by an older probe version. The current code appends rows with all FIELDS but never rewrites an
    existing header, so a file started before a column was added holds rows of two shapes: a row exactly as long as FIELDS is read by FIELDS, any other by the file's own
    header (missing columns blank; `lean` defaults to 0)."""
    out: list[dict] = []
    with open(path, newline="", encoding="utf-8") as f:
        rd = csv.reader(f)
        header = next(rd, None)
        for row in rd:
            if not row:
                continue
            d = dict(zip(FIELDS if len(row) == len(FIELDS) else header, row))
            for k in FIELDS:
                d.setdefault(k, "")
            d["lean"] = d["lean"] or "0"
            out.append(d)
    return out


def upgrade_file(path) -> bool:
    """Rewrite a probe.csv whose header predates the current columns so that header and rows agree again. True if it changed anything."""
    if not path.exists() or path.stat().st_size == 0:
        return False
    with open(path, newline="", encoding="utf-8") as f:
        if next(csv.reader(f), None) == FIELDS:
            return False
    rows = read_rows(path)
    tmp = path.with_suffix(".tmp")
    with open(tmp, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, FIELDS, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
    os.replace(tmp, path)
    return True


def make_row(player: dict, fg: dict, wallpaper: str, gpu: tuple[str, str] = ("", ""), now: float | None = None, prio: str = "", monitor: str = "") -> dict:
    row = {"time": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(now if now is not None else time.time())), "wallpaper": wallpaper or "",
           "fg_exe": fg.get("exe", ""), "fg_fullscreen": int(bool(fg.get("fullscreen"))), "fg_mon": fg.get("mon", -1), "gpu_util": gpu[0], "gpu_mem_mb": gpu[1], "gpu_prio": prio or "", "monitor": monitor or ""}
    for k in PLAYER_FIELDS:
        v = player.get(k, "")
        row[k] = int(v) if isinstance(v, bool) else v
    return row


class Probe(threading.Thread):
    def __init__(self, app, interval: float = 5.0, gpu: bool = False, path=None):
        super().__init__(name="spinewall-probe", daemon=True)
        self.app, self.interval, self.gpu, self.path = app, interval, gpu, path or (paths.data_root() / "probe.csv")

    def samples(self) -> list[dict]:
        """One row per monitor that is playing (every wallpaper window has its own frame loop to measure)."""
        raws = self.app.js_all("window.wall && wall.state === 'ready' ? JSON.stringify(wall.perf(true)) : null")
        rows, fg, gpu = [], None, None
        for name, raw in raws.items():
            try:
                player = json.loads(raw) if raw else None
            except ValueError:
                continue
            if not player or not player.get("frames"):
                continue                                          # paused, loading or idle: nothing to say
            fg = fg or winwall.foreground_info()
            gpu = gpu or (gpu_stats() if self.gpu else ("", ""))
            rows.append(make_row(player, fg, self.app.wallpaper_for(name) or "", gpu, prio=getattr(self.app, "gpu_priority", None) or "", monitor=name))
        return rows

    def run(self) -> None:
        try:
            if upgrade_file(self.path):
                log.info("probe: updated the columns of the existing %s", self.path)
        except Exception:
            log.exception("probe: could not update the columns of %s", self.path)
        new = not self.path.exists() or self.path.stat().st_size == 0
        try:
            f = open(self.path, "a", newline="", encoding="utf-8")
        except OSError:
            log.exception("probe: cannot open %s", self.path)
            return
        log.info("perf probe writing to %s every %.0f s", self.path, self.interval)
        with f:
            w = csv.DictWriter(f, FIELDS)
            if new:
                w.writeheader()
            while not self.app._quit.wait(self.interval):
                try:
                    for row in self.samples():
                        w.writerow(row)
                    f.flush()
                except Exception:
                    log.exception("probe sample failed")

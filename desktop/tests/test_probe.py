"""The perf probe: the in-page statistics (run under node), the CSV row, the summary tool, and the sampling thread with a fake app."""
import csv
import json
import shutil
import subprocess
import threading
from pathlib import Path

import pytest

from spinewall import probe

ROOT = Path(__file__).resolve().parent.parent


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_perf_js_statistics_and_hitch_classification():
    js = r"""
    const { PerfProbe } = require(process.argv[1]);
    const p = new PerfProbe(); let t = 1000;
    p.frame(t, 1);                                   // first frame: no interval yet
    for (let i = 0; i < 200; i++) { t += 6.94; p.tick(); p.frame(t, 1); }            // steady 144 Hz, cheap JS
    t += 20; p.frame(t, 1.2);                        // late frame, JS normal      -> "other" hitch (GPU / compositor)
    for (let i = 0; i < 5; i++) { t += 6.94; p.frame(t, 1); }
    t += 20; p.frame(t, 1); t += 6.94; p.frame(t, 14);  // a frame whose own JS was slow (14 ms) ...
    t += 25; p.frame(t, 12);                         // ... followed by a late frame: slow JS around it -> "js" hitch
    t += 3000; p.frame(t, 1);                        // a long stall (sleep) is not a pacing sample
    const s = p.summary(); console.log(JSON.stringify(s));
    p.reset(); console.log(JSON.stringify(p.summary()));
    """
    out = subprocess.run(["node", "-e", js, str(ROOT / "player" / "perf.js")], capture_output=True, text=True, check=True).stdout.strip().splitlines()
    s, empty = json.loads(out[0]), json.loads(out[1])
    assert s["frames"] == 209 and 130 < s["fps"] < 150 and abs(s["dt_p50"] - 6.94) < 0.01
    assert s["hitches"] == s["hitches_js"] + s["hitches_other"] and s["hitches_other"] >= 1 and s["hitches_js"] >= 1
    assert s["dt_max"] == 25 and s["long40"] == 0 and s["js_max"] == 14
    assert empty["frames"] == 0


def test_make_row_has_every_column():
    row = probe.make_row({"frames": 10, "fps": 60.0, "paused": False, "fps_cap": 0, "scale": 1, "canvas": "1920x1080"}, {"exe": "game.exe", "fullscreen": True, "mon": 1}, "wall1",
                         ("97", "5200"), now=0)
    assert set(row) == set(probe.FIELDS) and row["fg_fullscreen"] == 1 and row["paused"] == 0 and row["gpu_util"] == "97"


class FakeApp:
    """Two wallpaper windows; `replies` are what each poll returns for (DISPLAY1, DISPLAY2)."""

    def __init__(self, replies):
        self.replies, self._quit = list(replies), threading.Event()

    def js_all(self, code):
        r = self.replies.pop(0) if self.replies else (None, None)
        return {"DISPLAY1": r[0], "DISPLAY2": r[1]}

    def wallpaper_for(self, name):
        return {"DISPLAY1": "wall1", "DISPLAY2": "wall2"}[name]


def test_probe_thread_writes_rows_and_skips_idle_samples(tmp_path, monkeypatch):
    monkeypatch.setattr(probe.winwall, "foreground_info", lambda: {"exe": "game.exe", "fullscreen": True, "mon": 1})
    good = json.dumps({"frames": 300, "fps": 59.9, "dt_p50": 16.7, "dt_p99": 18, "hitches": 2, "fps_cap": 60, "scale": 1, "paused": False})
    app = FakeApp([(None, None), (json.dumps({"frames": 0, "paused": True}), "not json"), (None, good)])
    out = tmp_path / "probe.csv"
    t = probe.Probe(app, interval=0.01, path=out)
    t.start()
    for _ in range(300):
        if len(app.replies) == 0 and out.exists() and len(out.read_text().splitlines()) >= 2:
            break
        threading.Event().wait(0.02)
    app._quit.set()
    t.join(2)
    rows = list(csv.DictReader(out.open(encoding="utf-8")))
    assert len(rows) == 1 and rows[0]["fg_exe"] == "game.exe" and rows[0]["frames"] == "300" and rows[0]["monitor"] == "DISPLAY2" and rows[0]["wallpaper"] == "wall2"


def test_file_started_by_an_older_probe_is_read_and_upgraded(tmp_path):
    """probe.csv created before the `lean` column existed, then appended to by newer code (which writes all columns under the old header)."""
    old = [f for f in probe.FIELDS if f != "lean"]
    f = tmp_path / "probe.csv"
    with open(f, "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, old, extrasaction="ignore")
        w.writeheader()
        w.writerow(probe.make_row({"frames": 300, "fps": 60, "fps_cap": 60, "scale": 1, "canvas": "1920x1080"}, {"exe": "a.exe", "fullscreen": True}, "w"))
    with open(f, "a", newline="", encoding="utf-8") as fh:
        csv.DictWriter(fh, probe.FIELDS).writerow(probe.make_row({"frames": 300, "fps": 60, "fps_cap": 60, "scale": 1, "lean": 1, "canvas": "1920x1080", "paused": False}, {"exe": "a.exe", "fullscreen": True}, "w"))
    rows = probe.read_rows(f)
    assert [r["lean"] for r in rows] == ["0", "1"] and [r["canvas"] for r in rows] == ["1920x1080"] * 2 and rows[1]["paused"] == "0"
    assert probe.upgrade_file(f) is True and probe.upgrade_file(f) is False
    after = list(csv.DictReader(f.open(encoding="utf-8")))
    assert [r["lean"] for r in after] == ["0", "1"] and after[1]["canvas"] == "1920x1080" and None not in after[1]


def test_gpu_priority_applies_once_per_process_and_reports_refusals(monkeypatch):
    from spinewall import winwall
    real_tree, real_set = winwall.process_tree, winwall.set_gpu_priority
    monkeypatch.setattr(winwall, "process_tree", lambda root: [(10, "msedgewebview2.exe"), (11, "msedgewebview2.exe"), (12, "msedgewebview2.exe")])
    status = {10: 0, 11: 0xC0000022, 12: None}
    monkeypatch.setattr(winwall, "set_gpu_priority", lambda pid, level: status[pid])
    done = {}
    lines = winwall.apply_gpu_priority("high", done, root_pid=1)
    assert [l.split(": ")[1] for l in lines] == ["ok", "refused, status 0xC0000022", "could not open the process"]
    assert winwall.apply_gpu_priority("high", done, root_pid=1) == []          # already handled: no repeated work or log spam
    if not winwall.IS_WIN:
        assert real_tree(1) == [] and real_set(1, "high") is None            # off Windows these are no-ops
    assert winwall.GPU_PRIORITY["high"] == 4 and winwall.GPU_PRIORITY["normal"] == 2


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_frame_limiter_hits_any_target_rate_on_any_display():
    js = r"""
    const { FrameLimiter } = require(process.argv[1]);
    const run = (hz, fps, seconds = 20) => { const L = new FrameLimiter(fps), dt = 1000 / hz; let n = 0, gaps = [], last = 0;
      for (let t = 1000, end = 1000 + seconds * 1000; t < end; t += dt) if (L.tick(t)) { n++; if (last) gaps.push(t - last); last = t; }
      return { rate: n / seconds, maxGap: Math.max(...gaps, 0) }; };
    const out = {};
    for (const [hz, fps] of [[60, 0], [60, 30], [60, 45], [60, 24], [144, 60], [144, 120], [144, 37], [60, 90], [165, 59]]) out[hz + '@' + fps] = run(hz, fps);
    // a 1.5 s stall must not be followed by a burst of catch-up frames
    const L = new FrameLimiter(30); let t = 0; for (; t < 2000; t += 16.67) L.tick(t); t += 1500; let burst = 0; for (const end = t + 200; t < end; t += 16.67) if (L.tick(t)) burst++;
    out.burst = burst;
    const P = new FrameLimiter(60); P.tick(0); P.setFps(0); out.uncapped = P.tick(1);                  // 0 = no cap
    console.log(JSON.stringify(out));
    """
    out = json.loads(subprocess.run(["node", "-e", js, str(ROOT / "player" / "perf.js")], capture_output=True, text=True, check=True).stdout)
    for key in ("60@30", "60@45", "60@24", "144@60", "144@120", "144@37", "165@59"):
        hz, fps = (int(x) for x in key.split("@"))
        assert abs(out[key]["rate"] - fps) <= fps * 0.01 + 0.2, (key, out[key])           # the average matches the target within 1 %
    assert out["60@0"]["rate"] == 60 and out["60@90"]["rate"] == 60                       # a cap above the display's rate (or none) draws every refresh
    assert out["60@30"]["maxGap"] < 34 and out["60@45"]["maxGap"] < 34 and out["144@60"]["maxGap"] < 21        # no long gaps either
    assert out["burst"] <= 7 and out["uncapped"] is True                                   # 30 fps for 200 ms is 6 frames; a catch-up burst would be 12 (every tick)

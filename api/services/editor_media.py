"""Editor media helpers: clip thumbnails + audio waveform peaks (ffmpeg-based)."""

from __future__ import annotations

import array
import json
import subprocess
import sys
from pathlib import Path

from config import get_ffmpeg_executable, get_logger

_NO_WINDOW = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
log = get_logger("editor_media")


def _cache_dir(src: Path) -> Path:
    d = src.parent / ".thumbs"
    d.mkdir(parents=True, exist_ok=True)
    return d


def extract_thumbnail(src: Path, width: int = 200) -> Path:
    """Extract a single representative frame for a video clip, cached beside the clip."""
    thumb = _cache_dir(src) / f"{src.stem}.jpg"
    if thumb.is_file() and thumb.stat().st_size > 0:
        return thumb
    cmd = [
        get_ffmpeg_executable(), "-y",
        "-ss", "1",
        "-i", str(src),
        "-frames:v", "1",
        "-vf", f"scale={width}:-1",
        "-q:v", "5",
        str(thumb),
    ]
    res = subprocess.run(cmd, capture_output=True, timeout=60, creationflags=_NO_WINDOW)
    if res.returncode != 0 or not thumb.is_file():
        # Retry from t=0 for very short clips
        cmd[cmd.index("-ss") + 1] = "0"
        subprocess.run(cmd, capture_output=True, timeout=60, creationflags=_NO_WINDOW)
    if not thumb.is_file():
        raise RuntimeError("thumbnail extraction failed")
    return thumb


def compute_waveform(src: Path, buckets: int = 240) -> list[float]:
    """Return `buckets` normalized (0..1) peak values for an audio/video clip's audio."""
    cache = _cache_dir(src) / f"{src.stem}.wave.json"
    if cache.is_file():
        try:
            return json.loads(cache.read_text(encoding="utf-8")).get("peaks", [])
        except Exception:
            pass
    cmd = [
        get_ffmpeg_executable(), "-v", "error",
        "-i", str(src),
        "-ac", "1", "-ar", "8000",
        "-f", "s16le", "-",
    ]
    res = subprocess.run(cmd, capture_output=True, timeout=120, creationflags=_NO_WINDOW)
    raw = res.stdout or b""
    if len(raw) < 2:
        return []
    if len(raw) % 2:
        raw = raw[:-1]
    samples = array.array("h")
    samples.frombytes(raw)
    n = len(samples)
    if n == 0:
        return []
    buckets = max(1, min(2000, buckets))
    step = max(1, n // buckets)
    peaks: list[float] = []
    for i in range(0, n, step):
        chunk = samples[i:i + step]
        peak = max((abs(s) for s in chunk), default=0)
        peaks.append(round(peak / 32768.0, 4))
    peaks = peaks[:buckets]
    try:
        cache.write_text(json.dumps({"peaks": peaks}), encoding="utf-8")
    except Exception as exc:
        log.warning("waveform cache write failed: %s", exc)
    return peaks

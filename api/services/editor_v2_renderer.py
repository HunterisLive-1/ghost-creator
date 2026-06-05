"""FFmpeg-safe renderer for Ghost Editor schema v2 projects."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Callable

from config import get_ffmpeg_executable, get_logger, get_writable_path
from core.config_manager import config
from modules.documentary_assembler import (
    _ass_fontname,
    _resolution,
    assemble_documentary,
    wants_burned_subtitles,
)

_NO_WINDOW = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
log_v2 = get_logger("editor_v2_renderer")


def _ffmpeg(*args: str, timeout: int = 7200, cwd: Path | None = None) -> None:
    cmd = [get_ffmpeg_executable(), "-y", *args]
    result = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        creationflags=_NO_WINDOW,
        cwd=str(cwd) if cwd else None,
    )
    if result.returncode != 0:
        raise RuntimeError((result.stderr or result.stdout or "FFmpeg failed")[-4000:])


def validate_editor_v2(project: dict, run_dir: Path) -> list[str]:
    errors: list[str] = []
    assets = {str(a.get("id")): a for a in project.get("assets") or [] if isinstance(a, dict)}
    tracks = {str(t.get("id")): t for t in project.get("tracks") or [] if isinstance(t, dict)}
    items = project.get("items") or []
    if not tracks:
        errors.append("No tracks found in editor project")
    if not items:
        errors.append("No timeline items found in editor project")
    for item in items:
        if not isinstance(item, dict):
            continue
        item_id = str(item.get("id") or "unknown")
        start = float(item.get("start") or 0)
        end = float(item.get("end") or 0)
        if end <= start:
            errors.append(f"{item_id}: end time must be after start time")
        track_id = str(item.get("trackId") or "")
        if track_id not in tracks:
            errors.append(f"{item_id}: missing track {track_id}")
        asset_id = item.get("assetId")
        if asset_id:
            asset = assets.get(str(asset_id))
            if not asset:
                errors.append(f"{item_id}: missing asset {asset_id}")
            else:
                path = Path(str(asset.get("path") or ""))
                if not path.is_absolute():
                    path = run_dir / path
                if not path.is_file():
                    errors.append(f"{item_id}: asset file not found: {path}")
    return errors


def _asset_path(asset: dict, run_dir: Path) -> Path:
    path = Path(str(asset.get("path") or ""))
    return path if path.is_absolute() else run_dir / path


def _legacy_segments_from_v2(project: dict) -> tuple[list[dict], list[Path | None]]:
    assets = {str(a.get("id")): a for a in project.get("assets") or [] if isinstance(a, dict)}
    tracks = {str(t.get("id")): t for t in project.get("tracks") or [] if isinstance(t, dict)}
    main_video_track = next(
        (tid for tid, t in tracks.items() if t.get("type") == "video"),
        "video-main",
    )
    video_items = [
        item for item in project.get("items") or []
        if item.get("trackId") == main_video_track and item.get("kind") == "video"
    ]
    video_items.sort(key=lambda item: float(item.get("start") or 0))
    segments: list[dict] = []
    clips: list[Path | None] = []
    for item in video_items:
        asset = assets.get(str(item.get("assetId")))
        dur = max(0.5, float(item.get("end") or 0) - float(item.get("start") or 0))
        segments.append({
            "voiceover": item.get("voiceover", ""),
            "video_query": item.get("video_query", ""),
            "duration_hint": dur,
            "clip_name": asset.get("name") if asset else "",
            "transition": item.get("transition"),
            "transition_duration": item.get("transition_duration"),
            "effect": item.get("effect"),
            "color": item.get("color"),
            "speed": item.get("speed"),
        })
        clips.append(Path(str(asset.get("path"))) if asset else None)
    return segments, clips


def _esc_drawtext(s: str) -> str:
    """Escape text for the FFmpeg drawtext filter (order matters: backslash first)."""
    s = s.replace("\\", "\\\\")
    s = s.replace("%", "\\%").replace(":", "\\:").replace("'", "\\'")
    s = s.replace("[", "\\[").replace("]", "\\]")
    s = s.replace("\r", " ").replace("\n", " ")
    return s


def _clamp01(v: object, default: float = 0.5) -> float:
    try:
        return max(0.0, min(1.0, float(v)))  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return default


def _font_size(item: dict, font_scale: float, default: float = 48.0) -> int:
    """Effective output font size = authored px × preview→output scale × item scale."""
    style = item.get("style") or {}
    transform = item.get("transform") or {}
    try:
        base = float(style.get("font_size") or style.get("fontSize") or default)
    except (TypeError, ValueError):
        base = default
    try:
        item_scale = float(transform.get("scale", 1) or 1)
    except (TypeError, ValueError):
        item_scale = 1.0
    return max(8, int(round(base * font_scale * item_scale)))


def _drawtext_filter(item: dict, font_scale: float = 1.0) -> str:
    text = _esc_drawtext(str(item.get("text") or ""))
    transform = item.get("transform") or {}
    style = item.get("style") or {}
    # Preview anchors overlays at their CENTER (translate(-50%,-50%)); mirror that here
    # so the burned text lands where the user placed it on the timeline canvas.
    fx = _clamp01(transform.get("x", 0.5))
    fy = _clamp01(transform.get("y", 0.5))
    alpha = max(0.0, min(1.0, float(transform.get("opacity", 1) or 1)))
    size = _font_size(item, font_scale)
    color = str(style.get("color") or "white").replace("#", "0x")
    start = float(item.get("start") or 0)
    end = float(item.get("end") or start + 1)
    return (
        "drawtext="
        f"text='{text}':x=(w*{fx:.5f}-text_w/2):y=(h*{fy:.5f}-text_h/2):"
        f"fontsize={size}:fontcolor={color}@{alpha:.3f}:"
        f"box=0:enable='between(t,{start:.3f},{end:.3f})'"
    )


def _apply_text_overlays(
    video_path: Path, project: dict, tmp: Path, log: Callable[[str], None], font_scale: float = 1.0
) -> Path:
    # Free "text" overlays are drawn here via drawtext. "subtitle" items are burned
    # separately via ASS (_apply_subtitle_items) so they keep timeline size/color/position.
    text_items = [
        item for item in project.get("items") or []
        if item.get("kind") == "text" and str(item.get("text") or "").strip()
    ]
    if not text_items:
        return video_path
    log(f"Applying {len(text_items)} text overlays...")
    vf = ",".join(_drawtext_filter(item, font_scale) for item in text_items)
    out = tmp / "text_overlay.mp4"
    _ffmpeg(
        "-i", str(video_path),
        "-vf", vf,
        "-c:a", "copy",
        "-c:v", "libx264", "-crf", "22", "-preset", "fast",
        str(out),
    )
    return out


def _apply_image_overlays(video_path: Path, project: dict, run_dir: Path, tmp: Path, log: Callable[[str], None]) -> Path:
    assets = {str(a.get("id")): a for a in project.get("assets") or [] if isinstance(a, dict)}
    image_items = [
        item for item in project.get("items") or []
        if item.get("kind") in {"image", "logo"} and item.get("assetId") in assets
    ]
    # Collect resolvable overlays first.
    resolved: list[tuple[Path, dict]] = []
    for item in image_items:
        asset = assets[str(item.get("assetId"))]
        image_path = _asset_path(asset, run_dir)
        if image_path.is_file():
            resolved.append((image_path, item))
    if not resolved:
        return video_path

    log(f"Applying {len(resolved)} image overlay(s) in a single pass...")

    # Single-pass filter_complex: avoids N cascading re-encodes (quality + speed).
    inputs: list[str] = ["-i", str(video_path)]
    chains: list[str] = []
    prev = "0:v"
    for idx, (image_path, item) in enumerate(resolved):
        inputs += ["-i", str(image_path)]
        in_idx = idx + 1  # video is input 0
        transform = item.get("transform") or {}
        scale = max(0.05, min(3.0, float(transform.get("scale", 1) or 1)))
        opacity = _clamp01(transform.get("opacity", 1), 1.0)
        x = f"(main_w-overlay_w)*{_clamp01(transform.get('x', 0.5)):.5f}"
        y = f"(main_h-overlay_h)*{_clamp01(transform.get('y', 0.5)):.5f}"
        start = float(item.get("start") or 0)
        end = float(item.get("end") or start + 1)
        out_label = "vout" if idx == len(resolved) - 1 else f"v{idx}"
        chains.append(
            f"[{in_idx}:v]scale=iw*{scale:.5f}:ih*{scale:.5f},format=rgba,"
            f"colorchannelmixer=aa={opacity:.5f}[ov{idx}];"
            f"[{prev}][ov{idx}]overlay={x}:{y}:enable='between(t,{start:.3f},{end:.3f})'[{out_label}]"
        )
        prev = out_label

    out = tmp / "image_overlays.mp4"
    _ffmpeg(
        *inputs,
        "-filter_complex", ";".join(chains),
        "-map", "[vout]",
        "-map", "0:a?",
        "-c:a", "copy",
        "-c:v", "libx264", "-crf", "22", "-preset", "fast",
        str(out),
    )
    return out


def _ass_ts(t: float) -> str:
    """ASS timestamp H:MM:SS.cc (centiseconds)."""
    t = max(0.0, float(t))
    h = int(t // 3600)
    m = int((t % 3600) // 60)
    s = t % 60
    return f"{h:d}:{m:02d}:{s:05.2f}"


def _ass_bgr(color: str) -> str:
    """#RRGGBB -> ASS &HBBGGRR& (ASS stores colour byte-reversed)."""
    h = str(color or "#FFFFFF").lstrip("#")
    if len(h) >= 6:
        rr, gg, bb = h[0:2], h[2:4], h[4:6]
    else:
        rr, gg, bb = "FF", "FF", "FF"
    return f"&H{bb}{gg}{rr}&".upper()


def _ass_alpha(opacity: float) -> str:
    """opacity 0..1 -> ASS alpha tag (&H00&=opaque, &HFF&=transparent)."""
    try:
        o = max(0.0, min(1.0, float(opacity)))
    except (TypeError, ValueError):
        o = 1.0
    return f"&H{round((1.0 - o) * 255):02X}&"


def _ass_body(text: str, max_chars: int) -> str:
    """Escape + greedy-wrap text into ASS line(s) joined with \\N."""
    raw = str(text or "").replace("\r", " ").replace("\n", " ")
    raw = raw.replace("\\", "\\\\").replace("{", "(").replace("}", ")")
    lines: list[str] = []
    cur = ""
    for word in raw.split():
        if cur and len(cur) + 1 + len(word) > max_chars:
            lines.append(cur)
            cur = word
        else:
            cur = f"{cur} {word}" if cur else word
    if cur:
        lines.append(cur)
    return "\\N".join(lines)


def _subtitle_items_ass(project: dict, width: int, height: int, font_scale: float) -> tuple[str | None, int]:
    """Build an ASS document from timeline subtitle items, honouring each item's
    font size, colour, opacity and centre position (WYSIWYG with the editor preview)."""
    items = [
        it for it in project.get("items") or []
        if it.get("kind") == "subtitle" and str(it.get("text") or "").strip()
    ]
    items.sort(key=lambda it: float(it.get("start") or 0))
    if not items:
        return None, 0

    header = (
        "[Script Info]\n"
        "ScriptType: v4.00+\n"
        "WrapStyle: 0\n"
        "ScaledBorderAndShadow: yes\n"
        f"PlayResX: {width}\n"
        f"PlayResY: {height}\n"
        "\n[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
        "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
        "Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: EdSub,{_ass_fontname()},48,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,"
        "0,0,0,0,100,100,0,0,1,2,1,5,0,0,0,1\n"
        "\n[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )

    events: list[str] = []
    for it in items:
        start = float(it.get("start") or 0)
        end = float(it.get("end") or start + 1)
        if end <= start:
            continue
        style = it.get("style") or {}
        transform = it.get("transform") or {}
        fs = _font_size(it, font_scale)
        x = int(_clamp01(transform.get("x", 0.5)) * width)
        y = int(_clamp01(transform.get("y", 0.85), 0.85) * height)
        bold = 1 if style.get("bold", True) else 0
        italic = 1 if style.get("italic", False) else 0
        color = _ass_bgr(style.get("color") or "#FFFFFF")
        alpha = _ass_alpha(transform.get("opacity", 1))
        # \an5 = centre anchor → \pos(x,y) places the text block centre at (x,y).
        override = (
            f"{{\\an5\\pos({x},{y})\\fs{fs}\\b{bold}\\i{italic}"
            f"\\1c{color}\\1a{alpha}\\3c&H000000&\\bord2\\shad1}}"
        )
        max_chars = max(8, int(width * 0.92 / max(1.0, fs * 0.56)))
        body = _ass_body(it.get("text"), max_chars)
        if body:
            events.append(
                f"Dialogue: 0,{_ass_ts(start)},{_ass_ts(end)},EdSub,,0,0,0,,{override}{body}"
            )

    if not events:
        return None, 0
    return header + "\n".join(events) + "\n", len(events)


def _apply_subtitle_items(
    video_path: Path,
    project: dict,
    tmp: Path,
    aspect_ratio: str,
    font_scale: float,
    log: Callable[[str], None],
) -> Path:
    """Burn timeline subtitle items (size/colour/position from the editor) over the video."""
    width, height = _resolution(aspect_ratio)
    ass_text, n = _subtitle_items_ass(project, width, height, font_scale)
    if not ass_text or n == 0:
        return video_path
    log(f"Burning {n} subtitle(s) from timeline (size/colour/position)…")
    (tmp / "editor_subs.ass").write_text(ass_text, encoding="utf-8")
    out = tmp / "subtitled.mp4"
    # Run with cwd=tmp so libass gets a relative, ASCII-safe path to the .ass file
    # (Windows libass breaks on Unicode/emoji in absolute paths — same trick as the assembler).
    _ffmpeg(
        "-i", str(video_path),
        "-vf", "ass=editor_subs.ass",
        "-c:a", "copy",
        "-c:v", "libx264", "-crf", "20", "-preset", "fast",
        str(out),
        cwd=tmp,
    )
    return out


def _apply_clip_speeds(
    clips: list, segments: list[dict], tmp: Path, log: Callable[[str], None]
) -> list:
    """Pre-retime video clips whose segment declares a non-1.0 speed (slow-mo / fast).
    Returns a new clips list with retimed paths swapped in (others untouched)."""
    out = list(clips)
    for i, seg in enumerate(segments):
        try:
            speed = float(seg.get("speed") or 1.0)
        except (TypeError, ValueError):
            speed = 1.0
        if abs(speed - 1.0) < 1e-3 or i >= len(out) or not out[i]:
            continue
        speed = max(0.25, min(4.0, speed))
        src = Path(str(out[i]))
        if not src.is_file():
            continue
        dst = tmp / f"speed_{i:02d}.mp4"
        log(f"Retiming clip {i + 1} to {speed:.2f}x ...")
        try:
            _ffmpeg(
                "-i", str(src),
                "-filter:v", f"setpts=PTS/{speed:.5f}",
                "-an",
                "-c:v", "libx264", "-crf", "20", "-preset", "fast",
                str(dst),
            )
            out[i] = dst
        except Exception as exc:
            log(f"⚠️ Speed retime failed for clip {i + 1}, using original: {exc}")
    return out


def render_editor_v2(run_dir: Path, project: dict, log: Callable[[str], None]) -> Path:
    errors = validate_editor_v2(project, run_dir)
    if errors:
        raise ValueError("Editor project is not exportable:\n" + "\n".join(errors[:12]))

    segments, clips = _legacy_segments_from_v2(project)
    if not segments:
        raise ValueError("No primary video items found for export")

    audio_path = run_dir / "voiceover_recorded.mp3"
    if not audio_path.is_file():
        audio_path = run_dir / "voiceover.mp3"
    if not audio_path.is_file():
        audio_path = run_dir / "voiceover_processed.mp3"
    if not audio_path.is_file():
        raise FileNotFoundError("voiceover.mp3 not found")

    bg_music_path = None
    bg_music_val = project.get("bg_music")
    if bg_music_val:
        p = Path(str(bg_music_val))
        if not p.is_file():
            p = get_writable_path("assets/stock/music") / str(bg_music_val)
        if p.is_file():
            bg_music_path = p
        else:
            log(f"⚠️ Background music not found, skipping: {bg_music_val}")

    aspect_ratio = str(project.get("aspect_ratio") or config.get("aspect_ratio", "9:16"))

    # Convert authored (preview-pixel) font sizes to output-pixel sizes. The editor
    # sends the preview canvas size it was edited at; fall back to 1:1 for older projects.
    _, out_h = _resolution(aspect_ratio)
    preview = project.get("preview") or {}
    try:
        preview_h = float(preview.get("height") or 0)
    except (TypeError, ValueError):
        preview_h = 0.0
    font_scale = max(0.2, min(6.0, out_h / preview_h)) if preview_h > 10 else 1.0

    # Subtitles set on the timeline (position/size/colour) take over from the legacy
    # voiceover-derived bottom burn so the export matches what the user laid out.
    burn = bool(project.get("burn_subtitles", wants_burned_subtitles(config)))
    has_subtitle_items = any(
        it.get("kind") == "subtitle" and str(it.get("text") or "").strip()
        for it in project.get("items") or []
    )
    use_timeline_subs = burn and has_subtitle_items

    tmp_dir = Path(tempfile.mkdtemp(prefix="ghost_editor_v2_"))
    try:
        clips = _apply_clip_speeds(clips, segments, tmp_dir, log)
        base = assemble_documentary(
            clips=clips,
            audio_path=audio_path,
            segments=segments,
            output_dir=tmp_dir,
            output_filename="base.mp4",
            aspect_ratio=aspect_ratio,
            progress_callback=log,
            playback_speed=float(config.get("documentary.playback_speed", 1.0)),
            burn_subtitles=burn and not use_timeline_subs,
            subtitle_style=project.get("subtitle_style"),
            bg_music_path=bg_music_path,
            bg_music_volume=float(project.get("bg_music_volume", 0.25) or 0.25),
            logo_watermark={"enabled": False},
        )
        overlaid = _apply_text_overlays(base, project, tmp_dir, log, font_scale)
        overlaid = _apply_image_overlays(overlaid, project, run_dir, tmp_dir, log)
        if use_timeline_subs:
            overlaid = _apply_subtitle_items(overlaid, project, tmp_dir, aspect_ratio, font_scale, log)
        out_name = f"documentary_reedit_{datetime.now().strftime('%Y%m%d_%H%M%S')}.mp4"
        final = run_dir / out_name
        shutil.copy2(overlaid, final)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    he = run_dir / "history_entry.json"
    if he.exists():
        try:
            h = json.loads(he.read_text(encoding="utf-8"))
            h["video_path"] = str(final)
            he.write_text(json.dumps(h, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception as exc:
            log_v2.warning("Failed to update history_entry.json after re-render: %s", exc)
    return final

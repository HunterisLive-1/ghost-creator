"""FFmpeg filter helpers for editor segment transition/effect/color presets."""

from __future__ import annotations

# Editor transition label (lowercased) → ffmpeg xfade transition name.
_XFADE_NAMES = {
    "cross dissolve": "fade",
    "dissolve": "dissolve",
    "fade": "fade",
    "fade to black": "fadeblack",
    "fade to white": "fadewhite",
    "wipe left": "wipeleft",
    "wipe right": "wiperight",
    "wipe up": "wipeup",
    "wipe down": "wipedown",
    "slide left": "slideleft",
    "slide right": "slideright",
    "circle open": "circleopen",
    "circle close": "circleclose",
    "zoom in": "zoomin",
    "smooth left": "smoothleft",
    "smooth right": "smoothright",
    "pixelize": "pixelize",
    # legacy labels
    "zoom blur": "zoomin",
    "whip pan": "slideleft",
}

_EFFECT_MAP = {
    "b&w film": "grayscale",
    "grayscale": "grayscale",
    "sepia": "sepia",
    "cinematic grain": "grain",
    "dream blur": "blur",
    "sharpen": "sharpen",
    "vignette": "vignette",
    "warm": "warm",
    "cool": "cool",
    "retro glow": "glow",
    "vhs overlay": "vhs",
}


def normalize_transition(name: str | None) -> str | None:
    """Return the ffmpeg xfade name for a transition label, or None."""
    if not name:
        return None
    return _XFADE_NAMES.get(str(name).strip().lower())


def normalize_effect(name: str | None) -> str | None:
    if not name:
        return None
    return _EFFECT_MAP.get(str(name).strip().lower())


def append_effect_to_vf(base_vf: str, effect: str | None) -> str:
    """Append a per-segment visual effect filter chain to the scale vf chain."""
    key = normalize_effect(effect)
    if not key:
        return base_vf
    if key == "grayscale":
        return f"{base_vf},hue=s=0"
    if key == "sepia":
        return f"{base_vf},colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131"
    if key == "grain":
        return f"{base_vf},noise=alls=18:allf=t+u"
    if key == "blur":
        return f"{base_vf},gblur=sigma=6"
    if key == "sharpen":
        return f"{base_vf},unsharp=5:5:1.0:5:5:0.0"
    if key == "vignette":
        return f"{base_vf},vignette=PI/4"
    if key == "warm":
        return f"{base_vf},colorbalance=rs=.15:gs=.05:bs=-.15"
    if key == "cool":
        return f"{base_vf},colorbalance=rs=-.15:gs=0:bs=.15"
    if key == "glow":
        return f"{base_vf},gblur=sigma=3:steps=2,eq=brightness=0.04:saturation=1.25"
    if key == "vhs":
        return f"{base_vf},noise=alls=24:allf=t,curves=preset=vintage"
    return base_vf


def append_color_to_vf(base_vf: str, color: dict | None) -> str:
    """Append an `eq` color-grade filter from a color dict (brightness/contrast/saturation/gamma)."""
    if not color or not isinstance(color, dict):
        return base_vf
    try:
        b = max(-1.0, min(1.0, float(color.get("brightness", 0) or 0)))
        c = max(0.0, min(3.0, float(color.get("contrast", 1) or 1)))
        s = max(0.0, min(3.0, float(color.get("saturation", 1) or 1)))
        g = max(0.1, min(3.0, float(color.get("gamma", 1) or 1)))
    except (TypeError, ValueError):
        return base_vf
    # Skip when it's a no-op grade.
    if abs(b) < 1e-3 and abs(c - 1) < 1e-3 and abs(s - 1) < 1e-3 and abs(g - 1) < 1e-3:
        return base_vf
    return f"{base_vf},eq=brightness={b:.3f}:contrast={c:.3f}:saturation={s:.3f}:gamma={g:.3f}"


def append_fade_out_to_vf(vf: str, duration: float, fade_sec: float = 0.5) -> str:
    """Fade clip to black at tail."""
    fade = min(max(0.2, fade_sec), max(0.2, duration * 0.4))
    start = max(0.0, duration - fade)
    return f"{vf},fade=t=out:st={start:.3f}:d={fade:.3f}"


def segment_trim_vf(
    base_vf: str,
    duration: float,
    effect: str | None,
    transition: str | None,
    color: dict | None = None,
) -> str:
    """Build vf for one segment: scale + effect + color grade. Transitions are
    handled at concat time via xfade (see build_xfade_filter_complex)."""
    vf = append_effect_to_vf(base_vf, effect)
    vf = append_color_to_vf(vf, color)
    return vf


def xfade_transition_name(transition: str | None) -> str:
    """Map editor transition label to ffmpeg xfade transition name (default fade)."""
    return normalize_transition(transition) or "fade"


def _seg_xfade_dur(seg: dict, default: float) -> float:
    try:
        d = float(seg.get("transition_duration") or default)
    except (TypeError, ValueError):
        d = default
    return max(0.1, min(3.0, d))


def build_xfade_filter_complex(
    input_count: int,
    durations: list[float],
    segments: list[dict],
    xfade_dur: float = 0.5,
) -> tuple[str, str]:
    """Build filter_complex for chained xfade between consecutive clips, honoring
    per-segment transition name + duration. Returns (filter_complex, output_label)."""
    if input_count < 2:
        return "", "[0:v]"

    parts: list[str] = []
    prev_label = "[0:v]"
    cum = durations[0] if durations else 0.0
    dur0 = _seg_xfade_dur(segments[1], xfade_dur) if len(segments) > 1 else xfade_dur
    offset = cum - dur0

    for i in range(1, input_count):
        seg = segments[i] if i < len(segments) else {}
        tname = xfade_transition_name(seg.get("transition"))
        tdur = _seg_xfade_dur(seg, xfade_dur)
        out_label = f"[v{i}]"
        parts.append(
            f"{prev_label}[{i}:v]xfade=transition={tname}:duration={tdur:.3f}:"
            f"offset={max(0.0, offset):.3f}{out_label}"
        )
        prev_label = out_label
        if i < len(durations):
            nxt = segments[i + 1] if i + 1 < len(segments) else {}
            next_dur = _seg_xfade_dur(nxt, xfade_dur)
            offset += durations[i] - next_dur

    return ";".join(parts), prev_label


def any_xfade_transitions(segments: list[dict]) -> bool:
    """True when at least one segment (index > 0) declares a transition."""
    for i, seg in enumerate(segments):
        if i == 0:
            continue
        if normalize_transition(seg.get("transition")):
            return True
    return False

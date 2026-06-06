"""
modules/tts_lang_support.py
=============================
Pipeline narration language helpers: map ISO/codes to OmniVoice API tags,
and validate that the configured TTS backend can speak the selected language.
"""

from __future__ import annotations

import re

from core.config_manager import config

# Inline non-verbal sound tags that k2-fsa OmniVoice renders as actual sounds
# (NOT read aloud). Source: OmniVoice docs / repo. Generic emotion tags like
# [happy] / [excited] are NOT supported by the base model and WOULD be read out,
# so they must be stripped before synthesis.
OMNIVOICE_NONVERBAL_TAGS: frozenset[str] = frozenset({
    "[laughter]", "[sigh]", "[confirmation-en]",
    "[question-en]", "[question-ah]", "[question-oh]", "[question-ei]", "[question-yi]",
    "[surprise-ah]", "[surprise-oh]", "[surprise-wa]", "[surprise-yo]",
    "[dissatisfaction-hnn]",
})

# Tags safe + natural to encourage in narration (subset of the above).
OMNIVOICE_NARRATION_TAGS: tuple[str, ...] = ("[laughter]", "[sigh]")

_BRACKET_RE = re.compile(r"\[[^\[\]]{0,40}\]")
_ANGLE_RE = re.compile(r"<[^<>]{0,60}>")
_EMPHASIS_RE = re.compile(r"[*`]+")


def _tidy_spaces(text: str) -> str:
    text = re.sub(r"[ \t]{2,}", " ", text)
    text = re.sub(r"\s+([.!?,;:।॥])", r"\1", text)
    return text.strip()


def sanitize_omnivoice_text(text: str, keep_nonverbal: bool = True) -> str:
    """Make text safe for OmniVoice: strip any markup / emotion tag that the model
    would otherwise read aloud. Keeps the official non-verbal sound tags (lower-cased)
    when ``keep_nonverbal`` is True.
    """
    if not text:
        return text

    def _sub_bracket(m: re.Match) -> str:
        tok = m.group(0).strip().lower()
        if keep_nonverbal and tok in OMNIVOICE_NONVERBAL_TAGS:
            return tok
        return " "

    out = _BRACKET_RE.sub(_sub_bracket, text)
    out = _ANGLE_RE.sub(" ", out)
    out = _EMPHASIS_RE.sub("", out)
    return _tidy_spaces(out)


def strip_speech_tags(text: str) -> str:
    """Remove ALL non-verbal / markup tags — for clean subtitles and display."""
    if not text:
        return text
    out = _BRACKET_RE.sub(" ", text)
    out = _ANGLE_RE.sub(" ", out)
    out = _EMPHASIS_RE.sub("", out)
    return _tidy_spaces(out)

# Languages exposed in Settings → narration (must match GUI + scripter).
SUPPORTED_PIPELINE_LANGS: frozenset[str] = frozenset({
    "hi",
    "hinglish",
    "en",
    "mr",
    "bn",
    "gu",
    "ta",
    "te",
    "or",
})


def normalize_pipeline_language(code: str | None) -> str:
    return (code or "hi").lower().strip()


# Unicode script ranges → pipeline language code (for detecting the script of
# the OmniVoice reference transcript / narration text).
_SCRIPT_RANGES: tuple[tuple[str, int, int], ...] = (
    ("hi", 0x0900, 0x097F),  # Devanagari (Hindi / Marathi — ambiguous)
    ("bn", 0x0980, 0x09FF),  # Bengali
    ("or", 0x0B00, 0x0B7F),  # Odia
    ("ta", 0x0B80, 0x0BFF),  # Tamil
    ("te", 0x0C00, 0x0C7F),  # Telugu
    ("gu", 0x0A80, 0x0AFF),  # Gujarati
)

# Devanagari is shared by Hindi and Marathi — can't be told apart by script alone.
_DEVANAGARI_LANGS = frozenset({"hi", "mr"})


def detect_text_language(text: str) -> str:
    """Best-effort pipeline language from the dominant Unicode script of ``text``.

    Returns 'en' for predominantly Latin text, or '' when undetectable.
    """
    if not text:
        return ""
    counts: dict[str, int] = {}
    latin = 0
    for ch in text:
        cp = ord(ch)
        if 0x41 <= cp <= 0x5A or 0x61 <= cp <= 0x7A:
            latin += 1
            continue
        for code, lo, hi in _SCRIPT_RANGES:
            if lo <= cp <= hi:
                counts[code] = counts.get(code, 0) + 1
                break
    if counts:
        best = max(counts, key=counts.get)
        if counts[best] >= 3:          # need a meaningful amount of native script
            return best
    return "en" if latin >= 3 else ""


def _omnivoice_clone_active() -> bool:
    """True when OmniVoice is the selected backend in clone (voice-cloning) mode."""
    if (config.get("tts.backend", "") or "").strip().lower() != "omnivoice":
        return False
    mode = (config.get("tts.omnivoice_mode", "clone") or "").strip().lower()
    return mode not in {"design", "sound_design", "sound-design"}


def omnivoice_reference_transcript() -> str:
    return (config.get("tts.omnivoice_ref_transcript", "") or "").strip()


def effective_narration_language(pipeline_lang: str) -> str:
    """Narration language to actually write/speak in.

    The genuinely broken case for OmniVoice voice-cloning is 'hinglish' (Hindi
    written in Roman/Latin script): the cloned voice mispronounces it. When the
    reference transcript is in a native (Indic) script, switch 'hinglish' to that
    script's language (Devanagari → 'hi') so pronunciation matches. Explicit
    language choices (hi/mr/bn/en/…), other backends, and Latin/empty references
    are all respected unchanged.
    """
    lang = normalize_pipeline_language(pipeline_lang)
    if lang != "hinglish" or not _omnivoice_clone_active():
        return lang
    detected = detect_text_language(omnivoice_reference_transcript())
    if not detected or detected == "en":
        return lang  # Latin / empty reference → keep hinglish (Roman)
    return "hi" if detected in _DEVANAGARI_LANGS else detected


def resolve_omnivoice_language_tag(pipeline_lang: str, language_hint: str = "") -> str:
    """
    Map Ghost pipeline language (and optional Settings language hint) to the
    `language` field expected by k2-fsa OmniVoice WebUI / pip API.

    See OmniVoice ``docs/languages.md`` / ``lang_id_name_map.tsv``:
    Odia → ory; Telugu → te; Tamil → ta; etc.
    """
    raw = (language_hint or "").strip()
    if not raw or raw.lower() in ("auto", "none", "default"):
        raw = normalize_pipeline_language(pipeline_lang)
    s = raw.lower().strip()
    if "_" in s:
        s = s.split("_")[0]

    aliases: dict[str, str] = {
        "or": "ory",
        "odia": "ory",
        "oriya": "ory",
        "ory": "ory",
        "odi": "ory",
        "tel": "te",
        "telugu": "te",
        "tam": "ta",
        "tamil": "ta",
        "hinglish": "en",
        "english": "en",
        "hindi": "hi",
        "hin": "hi",
    }
    if s in aliases:
        return aliases[s]
    return raw



# Default Edge voices (India Neural). Hindi follows tts.edge_tts_voice when lang is hi/hinglish.
EDGE_DEFAULT_VOICE_BY_LANG: dict[str, str] = {
    "en": "en-US-GuyNeural",
    "mr": "mr-IN-ManoharNeural",
    "bn": "bn-IN-BashkarNeural",
    "gu": "gu-IN-NiranjanNeural",
    "ta": "ta-IN-ValluvarNeural",
    "te": "te-IN-MohanNeural",
    "or": "or-IN-JagaNeural",
}

# Edge: Hindi/Hinglish use ``tts.edge_tts_voice``; other codes use defaults above.
EDGE_TTS_SUPPORTED_LANGS: frozenset[str] = frozenset(EDGE_DEFAULT_VOICE_BY_LANG.keys()) | {"hi", "hinglish"}


def edge_tts_voice_for_language(language_code: str | None) -> str:
    """Resolve Edge voice short name. Hindi + Hinglish use ``tts.edge_tts_voice``."""
    lang = normalize_pipeline_language(language_code)
    if lang in ("hi", "hindi", "hinglish"):
        return str(config.get("tts.edge_tts_voice", "hi-IN-MadhurNeural"))
    return EDGE_DEFAULT_VOICE_BY_LANG.get(lang, "en-US-GuyNeural")


def assert_tts_backend_supports_language(backend_name: str | None, pipeline_lang: str | None) -> None:
    """
    Raise ValueError with a user-facing message if this backend cannot
    synthesize the pipeline language in Ghost.

    - OmniVoice:  multilingual (Telugu/Odia supported; Odia uses tag ``ory``).
    - ElevenLabs: ``eleven_multilingual_v2`` — allowed (choose a multilingual voice).
    - Edge TTS:   only languages with a known Neural voice mapping.
    """
    b = (backend_name or "").strip().lower()
    lang = normalize_pipeline_language(pipeline_lang)

    if lang not in SUPPORTED_PIPELINE_LANGS:
        raise ValueError(
            f"Narration language {lang!r} is not supported in Ghost. "
            f"Choose one of: {', '.join(sorted(SUPPORTED_PIPELINE_LANGS))} in Settings."
        )

    if b == "edge_tts":
        if lang not in EDGE_TTS_SUPPORTED_LANGS:
            raise ValueError(
                f"Edge TTS does not have a preset voice for language {lang!r}. "
                f"Switch TTS to OmniVoice or ElevenLabs in Settings, or use: "
                f"{', '.join(sorted(EDGE_TTS_SUPPORTED_LANGS))}."
            )
        return

    if b in ("omnivoice", "elevenlabs"):
        return

<div align="center">

# Ghost Creator AI v4.5.0

### Stateful Agentic Documentary Pipeline — Electron + React GUI
### by [HunterIsLive](https://github.com/HunterisLive-1)

[![Python](https://img.shields.io/badge/Python-3.10%2B-blue?logo=python&logoColor=white)](https://python.org)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Electron](https://img.shields.io/badge/GUI-Electron%20%2B%20React-47848F?logo=electron&logoColor=white)](https://www.electronjs.org)
[![LangGraph](https://img.shields.io/badge/Orchestration-LangGraph-1C3C3C)](https://langchain-ai.github.io/langgraph/)
[![Gemini](https://img.shields.io/badge/Google-Gemini-4285F4?logo=google&logoColor=white)](https://ai.google.dev)
[![FFmpeg](https://img.shields.io/badge/FFmpeg-Video%20Assembly-green?logo=ffmpeg&logoColor=white)](https://ffmpeg.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Windows](https://img.shields.io/badge/Windows-10%2F11-0078D6?logo=windows)](https://microsoft.com)

> **Research → Script → Critic → Review → Voice + Footage → SEO → Edit → Assemble → Upload.**
> A stateful **LangGraph** pipeline with self-healing error recovery and SQLite checkpoint resuming,
> wrapped in a **Cyber-Teal glass** Electron/React desktop app with a built-in **pro NLE timeline editor**.
> Free and open source (MIT). Hindi + 8 regional languages. No license key required.

</div>

---

## Table of Contents

- [What It Does](#what-it-does)
- [Architecture: Two Processes, One Machine](#architecture-two-processes-one-machine)
- [The LangGraph Pipeline](#the-langgraph-pipeline)
- [Resuming & SQLite Checkpoints](#resuming--sqlite-checkpoints)
- [Error Recovery & Self-Healing](#error-recovery--self-healing)
- [Progress: WebSocket with HTTP-Polling Fallback](#progress-websocket-with-http-polling-fallback)
- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Launching the App](#launching-the-app)
- [GUI User Guide](#gui-user-guide)
- [The Ghost Editor (Pro NLE)](#the-ghost-editor-pro-nle)
- [Configuration](#configuration)
- [TTS Backends](#tts-backends)
- [Footage Sources](#footage-sources)
- [Languages](#languages)
- [CLI Reference](#cli-reference)
- [Project Structure](#project-structure)
- [Troubleshooting](#troubleshooting)
- [License](#license)

---

## What It Does

Ghost Creator AI turns a single **topic** into a finished **documentary-style short or long video** — research, narration, voiceover, footage, subtitles, assembly, and optional YouTube upload — through a stateful agentic graph.

| Step | Node | What happens |
|------|------|--------------|
| **1. Research** | `research_node` | Gathers facts / trending angles for the topic |
| **2. Script** | `script_node` | Drafts a natural TTS narration, B-roll prompts, title & metadata |
| **3. Critic** | `script_critic_node` | Scores hook / pacing / retention; loops back to rewrite if below threshold |
| **4. Review** | `human_review_node` | **Interrupt** — pauses for you to edit & approve the script (optional) |
| **5a. Voice** | `voiceover_worker` | Synthesizes narration (OmniVoice / Edge / ElevenLabs) — *runs in parallel* |
| **5b. Footage** | `image_worker` / `clip_prep` | Fetches stock video, AI video, or AI image slides — *runs in parallel* |
| **6. SEO** | `seo_node` | Builds the YouTube title, description & tags |
| **7. Edit** | `editor_prep_node` | **Interrupt** — opens the Ghost Editor timeline (optional) |
| **8. Assemble** | `assemble_node` | Concats clips, muxes voiceover + music, burns subtitles via FFmpeg |
| **9. Upload** | `upload_node` | Logs into YouTube Studio via Playwright using a saved Chrome profile |

```mermaid
flowchart TD
    START --> Research[research_node]
    Research --> c1{error?}
    c1 -->|yes| R[error_recovery_node]
    c1 -->|no| Script[script_node]
    Script --> c2{error?}
    c2 -->|yes| R
    c2 -->|no| Critic[script_critic_node]
    Critic -->|needs_work| Script
    Critic -->|ok| Review[[human_review · interrupt]]
    Review --> Spawn{{parallel_spawn}}
    Spawn --> Voice[voiceover_worker]
    Spawn --> Image[image_worker]
    Voice --> SEO[seo_node]
    Image --> SEO
    SEO --> EditPrep[[editor_prep · interrupt]]
    EditPrep --> Assemble[assemble_node]
    Assemble --> Upload[upload_node]
    Upload --> END
    R -.retry / fallback / skip / abort.-> Spawn
```

**Modes**
* **SHORT** — 30–60 s, vertical **9:16** (default).
* **LONG** — minutes to hours, horizontal **16:9**, with automated subtitle burn-in.

---

## Architecture: Two Processes, One Machine

The Electron main process spawns the Python API as a child process and talks to it over HTTP/WebSocket on `127.0.0.1:8766`.

* **`electron/python-bridge.ts`** resolves which Python to run, in order: `venv` (dev) → packaged `GhostCreatorAPI.exe` → system `python`. It health-checks `/health` and **reuses an already-running server**, so a manually started `python -m api.server` is adopted by the GUI.
* **`api/server.py`** is the FastAPI app. Its lifespan eagerly compiles the LangGraph pipeline, bootstraps FFmpeg, and binds the progress broadcaster. Routers live in `api/routes/` (`pipeline`, `config`, `history`, `upload`, `workshop`, `system`, `docs`, `misc`).
* **`src/`** is the Vite/React UI. Tabs in `src/tabs/` map to the GUI sections (Documentary, Editor, History, Direct Upload, Settings).

---

## The LangGraph Pipeline

`graph/pipeline.py` wires all nodes and compiles the graph with a **`SqliteSaver`** checkpointer. The shared state is a `TypedDict` in `graph/state.py`; nodes live in `graph/nodes/`.

* **Parallel workers** — after review, `voiceover_worker` and `image_worker` fan out from a `parallel_spawn` node and run concurrently, then join at `seo_node`.
* **Interrupts** — the graph compiles with `interrupt_before=["human_review"]`. Both **Human Review** and the **Ghost Editor** (`editor_prep`) are interrupts: `graph.invoke()` returns early and the run stays paused in SQLite until resumed.
* **Error routing keys on `last_failed_node`** (not the accumulating `errors` list). Each node sets `last_failed_node` to its name on failure and `""` on success; the `check_*_error` routers and `error_recovery_node` read that field.
* **Runs are keyed by `thread_id = "run_<run_id>"`.** Resuming, retrying, and editor edits all mutate the same checkpoint thread.

---

## Resuming & SQLite Checkpoints

By compiling the graph with an SQLite checkpointer, every run is tracked statefully:
* **Database**: `ghost_runs.db` (+ `-shm` / `-wal`), created automatically. In dev it sits in the project root; when packaged it lives under `%LOCALAPPDATA%\GhostCreatorAI\`.
* **Checkpoint resuming**: state snapshots are saved around every node. If a run is interrupted (crash, shutdown, or a review/editor pause), it resumes from the last successful node via its `thread_id`.
* **Persistent edits**: retries and review-modal edits write directly onto the checkpoint and continue.

---

## Error Recovery & Self-Healing

* **Script Critic** runs the draft through an LLM checklist (hook, emotional pull, pacing, retention). Below the auto-approve threshold it routes back to regenerate with feedback.
* **`error_recovery_node`** inspects `last_failed_node` and its trace, then picks an action that `route_error_recovery` maps back into the graph:
  1. **Retry** — re-run the same node (up to max attempts). Retrying a parallel worker routes through `parallel_spawn`.
  2. **Fallback** — swap providers (e.g. AI images → stock footage).
  3. **Skip** — bypass non-critical nodes (e.g. SEO or upload).
  4. **Abort** — stop cleanly when unrecoverable.

---

## Progress: WebSocket with HTTP-Polling Fallback

On Windows, `localhost` may resolve to IPv6 `::1` while uvicorn binds IPv4 `127.0.0.1`, which can break WebSockets. The updater is dual-channel:
* **Monotonic sequence buffer** — `api/services/progress_broadcaster.py` keeps a sequence-numbered (`_seq`) sliding history of events.
* **Polling fallback** — `src/hooks/usePipelineWebSocket.ts` uses the WS feed but falls back to polling `/api/pipeline/progress?after=N` if the socket drops.
* **Dedup** — sequence numbers dedupe across both channels, so events are never doubled.

---

## Prerequisites

* **Python 3.10 – 3.12**
* **Node.js 18+**
* **Google Chrome** (for automated YouTube upload)
* **FFmpeg** — auto-downloaded into `%LOCALAPPDATA%\GhostCreatorAI\ffmpeg\` on first launch; never assumed on `PATH`.
* **Gemini API key** — free at [aistudio.google.com/app/apikey](https://aistudio.google.com/app/apikey)
* *(optional)* **Pexels API key** for stock footage.

---

## Installation

```powershell
git clone https://github.com/HunterisLive-1/ghost-creator.git
cd ghost-creator
setup.bat        :: creates venv, installs Python requirements, runs npm install
```

> Run `setup.bat` as Administrator if you want Windows Long-Path support.

---

## Launching the App

```powershell
:: 1) Dev GUI (Electron + React + auto-started Python API)
npm run electron:dev          :: or: run.bat

:: 2) Python API alone (debug the backend / missing-lib errors)
python -m api.server          :: serves 127.0.0.1:8766 (override with GHOST_API_PORT)

:: 3) Frontend only (Vite dev server, no Electron)
npm run dev
```

---

## GUI User Guide

### 1. Documentary Tab
The command center. Pick the mode (Short / Long), enter a topic, choose language and audio engine, then hit **ROLL FILM**.
* **Review Modal** — opens when the script is ready; edit narration lines and clip queries, then **Approve** to resume the graph.
* **Cinema Terminal** — live node updates over WS/HTTP polling.

### 2. Editor Tab
The **Ghost Editor** — a full timeline NLE for re-cutting any completed run. See the next section.

### 3. History Tab
Lists recent runs. Re-open output folders or **Re-render** a project from its stored `documentary_editor.json`.

### 4. Direct Upload Tab
Stand-alone uploads: pick a file, fill metadata (or let Gemini **AI Fill** from the filename), and publish.

### 5. Settings Tab
API keys, model choices (Gemini / local Ollama), TTS backend, footage source, watermark/logo, subtitle defaults, and the active YouTube Chrome profile.

---

## The Ghost Editor (Pro NLE)

A timeline editor built into the Editor Tab for fine-cutting a finished run before (re-)export — no external tools required.

* **Multi-track timeline** — video, overlay, audio, music, and subtitle tracks with drag, trim, snap, zoom, and undo/redo.
* **Transitions & effects** — cross-dissolve, fades, wipes, slides, zoom, plus looks like B&W, Sepia, Cinematic Grain, Vignette, VHS, and more.
* **Color grade & speed** — per-clip brightness/contrast/saturation/gamma and slow-mo / fast-motion retiming.
* **Keyframes** — animate overlay position/scale/opacity/rotation over time.
* **WYSIWYG preview** — a live canvas that mirrors the FFmpeg output, with drag-to-move / drag-to-resize overlays.
* **Audio** — multi-track audio + music preview, per-item volume, NCS search or local music import.
* **Subtitles, true WYSIWYG** — the size, colour, and on-screen **position** you set for a subtitle on the timeline are burned into the exported video exactly as shown in the preview.

Export re-assembles the run via FFmpeg and updates the run's `history_entry.json` so the new cut becomes the active video.

---

## Configuration

There are two config layers — don't confuse them:

* **`config.py`** — module-level constants and path resolution: `APP_VERSION`, video dimensions, FFmpeg discovery, the logger factory, and frozen-vs-dev path redirection.
* **`core/config_manager.py`** — the runtime settings store (`from core.config_manager import config`). A singleton over `config.json` with **dot-notation** access: `config.get("tts.backend")`, `config.set("pipeline.upload_enabled", True)`. `DEFAULT_CONFIG` is the source of truth; new defaults auto-merge into an existing `config.json`, and a human-editable `.env.local` mirror is synced from it.

**Frozen vs. dev paths** — when packaged the app can't write beside the EXE, so `config.json`, `output/`, `temp/`, the FFmpeg cache, and `ghost_runs.db` are redirected to `%LOCALAPPDATA%\GhostCreatorAI\`.

| Common key | Default | Description |
|------------|---------|-------------|
| `api_keys.gemini` | `""` | Google Gemini key |
| `api_keys.pexels` | `""` | Pexels key (stock footage) |
| `tts.backend` | `"omnivoice"` | `omnivoice` \| `edge_tts` \| `elevenlabs` |
| `script_provider` | `"gemini"` | `gemini` \| `ollama` |
| `pipeline.language` | `"hi"` | Voice / script language code |
| `documentary.footage_source` | `"stock"` | `stock` \| `meta_ai` \| `grok` \| `ai_images` |
| `documentary.burn_subtitles` | `false` | Burn subtitles into the video |
| `pipeline.error_recovery_enabled` | `true` | LangGraph self-healing routing |

---

## TTS Backends

1. **OmniVoice (default)** — local voice cloning via a separate external server (`tts.omnivoice_url`); clones from `my_voice_reference.wav`. *(Intentionally not in `requirements.txt` — only the HTTP client lives here.)*
2. **Edge TTS** — zero-config Microsoft neural voices.
3. **ElevenLabs** — premium cloud TTS (API key required).

---

## Footage Sources

Selected by `documentary.footage_source`:
* **`stock`** — Pexels API downloads, with **yt-dlp** B-roll search as a complement.
* **`meta_ai`** — AI-generated video via Meta AI.
* **`grok`** — AI-generated video via Grok Imagine.
* **`ai_images`** — Gemini **Imagen** still slides (Ken-Burns style).

Image prompts are always generated in English regardless of narration language.

---

## Languages

First-class voice + script languages: `hi` (Hindi), `hinglish`, `en`, `mr` (Marathi), `bn` (Bengali), `gu` (Gujarati), `ta` (Tamil), `te` (Telugu), `or` (Odia). Indic number/text normalization is handled before TTS.

---

## CLI Reference

Headless execution (review/editor interrupts are forced off):

```powershell
python main.py --topic "OpenAI reasoning models" --upload
python main.py --from-video --video-file "output\film.mp4"
```

---

## Project Structure

```
ghost-creator/
├── electron/        # Electron main process + Python bridge
├── src/             # React UI (Vite)
│   ├── tabs/        # Documentary, Editor, History, DirectUpload, Settings
│   ├── editor/      # Ghost Editor timeline NLE
│   └── hooks/       # usePipelineWebSocket (WS + polling)
├── api/             # FastAPI app
│   ├── routes/      # pipeline, config, history, upload, workshop, system, docs, misc
│   └── services/    # progress broadcaster, editor renderer, re-render
├── graph/           # Stateful LangGraph pipeline
│   ├── nodes/       # research, script, critic, review, voice, image, seo, editor_prep, assemble, upload, error_recovery
│   ├── pipeline.py  # graph compiler with SqliteSaver
│   └── state.py     # shared state schema
├── core/            # config_manager, pipeline_runner, ffmpeg bootstrap, clip_manager
├── modules/         # researcher, scripter, documentary_assembler, uploader, thumbnail_maker, …
├── backends/        # pluggable TTS + image backends
├── config.py        # constants + path resolution (APP_VERSION)
└── main.py          # CLI entry point
```

---

## Troubleshooting

**App stuck at "Initializing Neural Interface…"**
Port **8766** is the usual culprit. `api/server.py` distinguishes "already healthy" (reused) from "port taken but dead" — free the port or run `python -m api.server` manually to see the real error.

**FFmpeg errors**
The packaged app downloads FFmpeg on first launch. To do it by hand, run `ensure_ffmpeg.ps1`. The app always resolves FFmpeg via `config.get_ffmpeg_executable()` (user cache → beside-EXE → PATH).

**Subtitles look wrong in the export**
In the Ghost Editor, size/colour/position from the subtitle track are burned in as previewed. Make sure burn-subtitles is enabled and you exported after your edits.

---

## License

MIT License — free to use, modify, and distribute. Stay Ghost. Stay Consistent.

---

<div align="center">

**Made with care by [HunterIsLive](https://github.com/HunterisLive-1)**

</div>

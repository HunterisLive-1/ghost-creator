"""
core/auto_scheduler.py — Auto Mode background coordinator
=========================================================
A lightweight asyncio task (started from the FastAPI lifespan) that drives the
``auto_queue`` through its lifecycle without blocking the event loop:

    pending → generating → ready (MP4 held) → uploading → done / failed

It is a *coordinator*, not a worker. The heavy lifting reuses existing
machinery:
  • generation  → ``api.routes.pipeline.start_run(..., skip_upload=True)``
                  (the upload node no-ops; the finished MP4 is held)
  • upload      → ``modules.uploader.upload_to_youtube`` on the held MP4,
                  run via ``asyncio.to_thread`` so the loop stays responsive

Sequencing rules:
  • Only one pipeline run at a time (respects ``pipeline._active_run_thread``),
    so Auto Mode never collides with a manual GUI run.
  • Generations that pause at the human-review or Ghost-Editor interrupts are
    auto-resumed (Auto Mode = fully unattended).
  • Due uploads are processed before starting new generations.
"""

from __future__ import annotations

import asyncio
from datetime import datetime
from pathlib import Path
from typing import Any

from config import get_logger
from core.config_manager import config
from core import auto_queue

log = get_logger("auto_scheduler")

_TICK_SECONDS = 30

_task: asyncio.Task | None = None
_loop: asyncio.AbstractEventLoop | None = None
_upload_busy = False   # True while we own an upload thread


# ── helpers ──────────────────────────────────────────────────────────────────

def _parse_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except (ValueError, TypeError):
        return None


def _is_due(item: dict[str, Any]) -> bool:
    dt = _parse_dt(item.get("scheduled_upload_time"))
    return dt is not None and datetime.now() >= dt


def _pipeline_busy(pipe) -> bool:
    """True if a pipeline run thread is currently executing (auto or manual)."""
    th = pipe._active_run_thread
    return th is not None and th.is_alive()


def _get_pipeline():
    """Lazily resolve the compiled LangGraph pipeline (indirection for testing)."""
    from graph.pipeline import get_pipeline
    return get_pipeline()


# ── state transitions ────────────────────────────────────────────────────────

def _reconcile_generating(item: dict[str, Any], pipe) -> None:
    """Advance an item whose generation run has paused, finished, or failed."""
    thread_id = item.get("run_id")
    if not thread_id:
        auto_queue.update(item["id"], status="failed", error="missing run id")
        return

    # Still executing → let it run.
    if _pipeline_busy(pipe) and pipe._active_thread_id == thread_id:
        return

    try:
        graph = _get_pipeline()
        cfg = {"configurable": {"thread_id": thread_id}}
        state = graph.get_state(cfg)
    except Exception as exc:
        log.error(f"Cannot read run state for {thread_id}: {exc}")
        auto_queue.update(item["id"], status="failed", error=f"run state missing: {exc}")
        return

    values = state.values or {}
    next_nodes = tuple(state.next or ())

    # Paused at the human-review interrupt → auto-approve and resume.
    if "human_review" in next_nodes:
        log.info(f"[auto] auto-approving script review for {thread_id}")
        from langgraph.types import Command
        pipe._active_thread_id = thread_id
        pipe._run_graph_in_background(thread_id, Command(resume={"action": "approved"}))
        return

    # Paused at the Ghost-Editor interrupt → continue and resume.
    if pipe._get_editor_interrupt_payload(state):
        log.info(f"[auto] auto-continuing Ghost Editor for {thread_id}")
        from langgraph.types import Command
        pipe._active_thread_id = thread_id
        pipe._run_graph_in_background(thread_id, Command(resume={"action": "continue"}))
        return

    # Paused at some other (unexpected) interrupt — leave it for a later tick.
    if next_nodes:
        log.warning(f"[auto] run {thread_id} paused at {next_nodes}; not auto-handled")
        return

    # Finished. Did we get a video?
    video_path = values.get("video_path", "")
    if video_path and Path(video_path).exists():
        from graph.nodes.upload_node import build_metadata_from_state
        metadata = build_metadata_from_state(values)
        auto_queue.update(
            item["id"],
            status="ready",
            video_path=video_path,
            metadata=metadata,
            error=None,
        )
        log.info(f"[auto] generation ready (held): {item['topic']!r} → {video_path}")
    else:
        errors = values.get("errors") or []
        err = "; ".join(errors) or values.get("last_failed_node", "") or "no video produced"
        auto_queue.update(item["id"], status="failed", error=err)
        log.error(f"[auto] generation failed for {item['topic']!r}: {err}")


def _start_generation(item: dict[str, Any], pipe) -> None:
    """Kick off a held-MP4 generation run for a pending item."""
    log.info(f"[auto] starting generation: {item['topic']!r}")
    auto_queue.update(item["id"], status="generating", error=None)

    # Per-item footage source override (read from config by worker nodes).
    if item.get("footage_source"):
        config.set("documentary.footage_source", item["footage_source"])

    try:
        _run_id, thread_id = pipe.start_run(
            topic=item["topic"],
            mode=item.get("mode") or "shorts",
            skip_upload=True,
            language=item.get("language") or None,
        )
    except Exception as exc:
        log.error(f"[auto] failed to start generation: {exc}", exc_info=True)
        auto_queue.update(item["id"], status="failed", error=f"start failed: {exc}")
        return

    auto_queue.update(item["id"], run_id=thread_id)


async def _do_upload(item: dict[str, Any]) -> None:
    """Upload a held MP4 at its scheduled time."""
    global _upload_busy
    from modules.uploader import upload_to_youtube
    import api.routes.pipeline as pipe

    video_path = item.get("video_path") or ""
    metadata = item.get("metadata") or {}
    if not video_path or not Path(video_path).exists():
        auto_queue.update(item["id"], status="failed", error="held video missing")
        return

    _upload_busy = True
    auto_queue.update(item["id"], status="uploading", error=None)
    log.info(f"[auto] uploading {item['topic']!r} → {video_path}")

    broadcaster = pipe.get_broadcaster()

    def _progress(msg: str) -> None:
        if broadcaster:
            broadcaster.put({
                "step": 6,
                "message": f"[Auto] {msg}",
                "level": "INFO",
                "timestamp": datetime.now().isoformat(),
                "run_id": item.get("run_id", ""),
            })

    try:
        await asyncio.to_thread(
            upload_to_youtube,
            Path(video_path),
            metadata,
            _progress,
            1,
        )
        auto_queue.update(item["id"], status="done", error=None)
        log.info(f"[auto] upload complete: {item['topic']!r}")
    except Exception as exc:
        log.error(f"[auto] upload failed for {item['topic']!r}: {exc}", exc_info=True)
        auto_queue.update(item["id"], status="failed", error=f"upload failed: {exc}")
    finally:
        _upload_busy = False


# ── tick loop ────────────────────────────────────────────────────────────────

async def _tick() -> None:
    if not config.get("auto_mode.enabled", False):
        return
    if _upload_busy:
        return

    import api.routes.pipeline as pipe

    items = auto_queue.list_items()

    # 1) Reconcile an in-flight generation (one at a time).
    gen = next((it for it in items if it.get("status") == "generating"), None)
    if gen:
        _reconcile_generating(gen, pipe)
        return

    # 2) Process the earliest due upload.
    due = sorted(
        (it for it in items if it.get("status") == "ready" and _is_due(it)),
        key=lambda it: it.get("scheduled_upload_time") or "",
    )
    if due:
        await _do_upload(due[0])
        return

    # 3) Start the next pending generation if the pipeline is free.
    if _pipeline_busy(pipe):
        return
    pending = sorted(
        (it for it in items if it.get("status") == "pending"),
        key=lambda it: it.get("scheduled_upload_time") or "",
    )
    if pending:
        _start_generation(pending[0], pipe)


async def _run_loop() -> None:
    log.info("Auto Mode scheduler loop started.")
    while True:
        try:
            await _tick()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.error(f"Auto scheduler tick error: {exc}", exc_info=True)
        await asyncio.sleep(_TICK_SECONDS)


def start_scheduler(loop: asyncio.AbstractEventLoop) -> None:
    """Start the scheduler task on the given event loop (idempotent)."""
    global _task, _loop
    if _task is not None and not _task.done():
        return
    _loop = loop
    _task = loop.create_task(_run_loop())


def stop_scheduler() -> None:
    global _task
    if _task is not None and not _task.done():
        _task.cancel()
    _task = None

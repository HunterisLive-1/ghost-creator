"""
core/auto_queue.py — Auto Mode persistent topic queue
=====================================================
Stores the list of scheduled topics for unattended ("Auto Mode") operation.

Each item is generated ahead of time (the finished MP4 is *held*) and then
uploaded to YouTube at its own ``scheduled_upload_time`` by ``auto_scheduler``.

The queue is persisted as JSON in the app's writable data dir so it survives
restarts and works when the app is packaged in Program Files (see
``config.get_writable_path`` / the frozen-vs-dev rule in ``config.py``).
"""

from __future__ import annotations

import json
import os
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from config import get_logger, get_writable_path

log = get_logger("auto_queue")

# Valid lifecycle states for a queue item.
#   pending    → not yet generated
#   generating → generation run in flight
#   ready       → MP4 generated and held, waiting for scheduled_upload_time
#   uploading  → upload to YouTube in progress
#   done       → uploaded successfully
#   failed     → generation or upload failed (see "error")
STATUSES = ("pending", "generating", "ready", "uploading", "done", "failed")

_QUEUE_FILE = "auto_queue.json"
_lock = threading.Lock()


def _path() -> Path:
    return get_writable_path(_QUEUE_FILE)


def _read() -> list[dict[str, Any]]:
    p = _path()
    if not p.exists():
        return []
    try:
        with p.open("r", encoding="utf-8") as fh:
            data = json.load(fh)
        if isinstance(data, list):
            return data
        log.warning("auto_queue.json is not a list — ignoring.")
    except Exception as exc:  # corrupt file etc.
        log.error(f"Failed to read auto_queue.json: {exc}")
    return []


def _write(items: list[dict[str, Any]]) -> None:
    p = _path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".json.tmp")
    with tmp.open("w", encoding="utf-8") as fh:
        json.dump(items, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, p)  # atomic on Windows + POSIX


def list_items() -> list[dict[str, Any]]:
    """Return all queue items (newest interactions reflected)."""
    with _lock:
        return _read()


def get(item_id: str) -> dict[str, Any] | None:
    with _lock:
        for it in _read():
            if it.get("id") == item_id:
                return it
    return None


def add(
    topic: str,
    scheduled_upload_time: str,
    *,
    mode: str = "shorts",
    language: str = "",
    footage_source: str = "",
) -> dict[str, Any]:
    """Append a new pending item and return it."""
    item = {
        "id": uuid.uuid4().hex,
        "topic": topic,
        "mode": mode,
        "language": language,
        "footage_source": footage_source,
        "scheduled_upload_time": scheduled_upload_time,  # ISO 8601 local datetime
        "status": "pending",
        "run_id": None,        # thread_id of the generation run
        "video_path": None,    # held MP4 once ready
        "metadata": None,      # title/description/tags/thumbnail from SEO node
        "error": None,
        "created_at": datetime.now().isoformat(),
    }
    with _lock:
        items = _read()
        items.append(item)
        _write(items)
    log.info(f"Queued auto item {item['id']} — {topic!r} @ {scheduled_upload_time}")
    return item


def update(item_id: str, **fields: Any) -> dict[str, Any] | None:
    """Patch an existing item's fields. Returns the updated item or None."""
    with _lock:
        items = _read()
        updated = None
        for it in items:
            if it.get("id") == item_id:
                it.update(fields)
                updated = it
                break
        if updated is not None:
            _write(items)
        return updated


def remove(item_id: str) -> bool:
    with _lock:
        items = _read()
        new_items = [it for it in items if it.get("id") != item_id]
        if len(new_items) == len(items):
            return False
        _write(new_items)
        return True


def counts() -> dict[str, int]:
    """Return a count of items per status (handy for the UI/status endpoint)."""
    result = {s: 0 for s in STATUSES}
    for it in list_items():
        st = it.get("status")
        if st in result:
            result[st] += 1
    return result

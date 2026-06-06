"""FastAPI Auto Mode routes — scheduled topic queue + scheduler toggle."""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from core import auto_queue
from core.config_manager import config

router = APIRouter(prefix="/api/auto", tags=["auto"])


class AddItemBody(BaseModel):
    topic: str
    scheduled_upload_time: str                 # ISO 8601 local datetime
    mode: str = "shorts"                        # shorts | documentary | custom_script
    language: str = ""
    footage_source: str = ""


class PatchItemBody(BaseModel):
    topic: str | None = None
    scheduled_upload_time: str | None = None
    mode: str | None = None
    language: str | None = None
    footage_source: str | None = None
    retry: bool = False                         # re-queue a failed item


class EnabledBody(BaseModel):
    enabled: bool


@router.get("/queue")
def get_queue() -> dict:
    return {"items": auto_queue.list_items()}


@router.post("/queue")
def add_item(body: AddItemBody) -> dict:
    item = auto_queue.add(
        topic=body.topic.strip(),
        scheduled_upload_time=body.scheduled_upload_time,
        mode=body.mode,
        language=body.language,
        footage_source=body.footage_source,
    )
    return {"ok": True, "item": item}


@router.patch("/queue/{item_id}")
def patch_item(item_id: str, body: PatchItemBody) -> dict:
    fields = {k: v for k, v in body.model_dump().items() if k != "retry" and v is not None}
    if body.retry:
        # Re-queue a failed item from scratch.
        fields.update(status="pending", run_id=None, video_path=None, error=None)
    updated = auto_queue.update(item_id, **fields)
    if updated is None:
        return {"ok": False, "error": "item not found"}
    return {"ok": True, "item": updated}


@router.delete("/queue/{item_id}")
def delete_item(item_id: str) -> dict:
    return {"ok": auto_queue.remove(item_id)}


@router.post("/enabled")
def set_enabled(body: EnabledBody) -> dict:
    config.set("auto_mode.enabled", body.enabled)
    config.save()
    return {"ok": True, "enabled": body.enabled}


@router.get("/status")
def get_status() -> dict:
    items = auto_queue.list_items()
    active = next(
        (it for it in items if it.get("status") in ("generating", "uploading")),
        None,
    )
    return {
        "enabled": bool(config.get("auto_mode.enabled", False)),
        "autostart_enabled": bool(config.get("auto_mode.autostart_enabled", False)),
        "active_item": active,
        "counts": auto_queue.counts(),
    }

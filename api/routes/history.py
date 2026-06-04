"""History list + re-render routes."""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, Form, File, UploadFile
from pydantic import BaseModel

from api.services.job_manager import job_manager
from core.config_manager import config
from core.pipeline_runner import resolve_output_base
from api.services.history_rerender import rerender_run
from api.services.editor_snapshot import ensure_editor_json, run_is_editable
from config import get_logger

router = APIRouter(prefix="/api/history", tags=["history"])
log = get_logger("history_routes")


class RerenderBody(BaseModel):
    run_dir: str


class FetchMusicBody(BaseModel):
    run_dir: str
    query: str  # search terms, or a direct YouTube/NCS URL


def _load_json(path: Path) -> dict:
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _find_latest_video(run_dir: Path) -> str:
    mp4s = sorted(run_dir.glob("*.mp4"), key=lambda p: p.stat().st_mtime, reverse=True)
    return str(mp4s[0]) if mp4s else ""


def _infer_run_metadata(run_dir: Path) -> dict | None:
    """Build metadata for older runs that finished before metadata.json was written."""
    video_path = _find_latest_video(run_dir)
    if not video_path and not (run_dir / "voiceover.mp3").is_file():
        return None

    editor = _load_json(run_dir / "documentary_editor.json")
    title = editor.get("title") or run_dir.name.replace("_", " ")
    description = ""
    tags: list[str] | str = []
    if editor.get("segments"):
        description = " ".join(
            str(seg.get("voiceover", ""))[:120]
            for seg in editor["segments"][:2]
            if isinstance(seg, dict)
        ).strip()

    return {
        "title": title,
        "description": description,
        "tags": tags,
        "video_path": video_path,
        "timestamp": datetime.fromtimestamp(run_dir.stat().st_mtime).isoformat(),
    }


def _ensure_metadata_json(run_dir: Path, meta: dict) -> dict:
    """Persist inferred metadata so future scans are cheap."""
    meta_path = run_dir / "metadata.json"
    if meta_path.is_file():
        return meta
    try:
        meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError:
        pass
    return meta


@router.get("")
def list_history() -> dict:
    config.load()
    base = resolve_output_base()
    entries = []
    if not base.is_dir():
        return {"entries": []}

    run_dirs = sorted(
        [p for p in base.iterdir() if p.is_dir()],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )[:10]

    for run_dir in run_dirs:
        meta = _load_json(run_dir / "metadata.json")
        if not meta:
            inferred = _infer_run_metadata(run_dir)
            if not inferred:
                continue
            meta = _ensure_metadata_json(run_dir, inferred)

        hist = _load_json(run_dir / "history_entry.json")
        video_path = meta.get("video_path", "") or _find_latest_video(run_dir)

        ts = hist.get("timestamp") or meta.get("timestamp", "")
        if not ts:
            ts = datetime.fromtimestamp(run_dir.stat().st_mtime).isoformat()

        editor_json = run_dir / "documentary_editor.json"
        editable = run_is_editable(run_dir)
        if editable and not editor_json.is_file():
            ensure_editor_json(run_dir)

        entries.append({
            "run_dir": str(run_dir),
            "title": meta.get("title") or hist.get("title", run_dir.name),
            "topic": hist.get("topic", ""),
            "timestamp": ts,
            "description": meta.get("description", ""),
            "tags": meta.get("tags", ""),
            "video_path": video_path or hist.get("video_path", ""),
            "duration": hist.get("duration", ""),
            "can_rerender": editable,
        })

    return {"entries": entries}


@router.post("/rerender")
def history_rerender(body: RerenderBody) -> dict:
    run_dir = Path(body.run_dir)

    def run(log) -> None:
        log(f"Re-rendering from {run_dir.name}…", "INFO")
        try:
            out = rerender_run(run_dir, lambda m: log(m, "INFO"))
            log(f"✅ Re-render complete: {out}", "SUCCESS", done=True, result={"video_path": str(out)})
        except Exception as exc:
            log(f"❌ Re-render failed: {exc}", "ERROR", done=True)

    job_id = job_manager.create(run)
    return {"job_id": job_id}


@router.get("/job/{job_id}")
def history_job_logs(job_id: str, offset: int = 0) -> dict:
    logs, done = job_manager.get_logs_since(job_id, offset)
    return {"logs": logs, "done": done}


class SaveEditorBody(BaseModel):
    run_dir: str
    data: dict


@router.get("/load-editor")
def load_editor(run_dir: str) -> dict:
    from fastapi import HTTPException

    run_path = Path(run_dir)
    p = ensure_editor_json(run_path)
    if not p or not p.is_file():
        raise HTTPException(
            status_code=404,
            detail="No editable clips found — complete a video pipeline run first.",
        )
    try:
        with open(p, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/save-editor")
def save_editor(body: SaveEditorBody) -> dict:
    from fastapi import HTTPException
    from api.services.editor_v2_renderer import validate_editor_v2

    run_dir = Path(body.run_dir)
    data = dict(body.data or {})

    # Normalise + validate the schema. A project with tracks+items is v2.
    if data.get("tracks") and data.get("items"):
        data["schema_version"] = 2
        errors = validate_editor_v2(data, run_dir)
        if errors:
            raise HTTPException(status_code=400, detail=f"Invalid editor project: {errors[0]}")
    elif "schema_version" not in data:
        data["schema_version"] = 1

    p = run_dir / "documentary_editor.json"
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)

        # Sync title back to metadata.json / history_entry.json if present
        title = data.get("title")
        if title:
            for fname in ("metadata.json", "history_entry.json"):
                fp = run_dir / fname
                if fp.is_file():
                    try:
                        obj = json.loads(fp.read_text(encoding="utf-8"))
                        obj["title"] = title
                        fp.write_text(json.dumps(obj, indent=2, ensure_ascii=False), encoding="utf-8")
                    except Exception as exc:
                        log.warning("save-editor: failed to sync title into %s: %s", fname, exc)

        return {"ok": True}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.get("/list-clips")
def list_clips(run_dir: str) -> dict:
    run_path = Path(run_dir)
    edit_clips = []
    stock_clips = []

    folders_to_check = [
        ("clips_for_edit", run_path / "clips_for_edit"),
        ("clips", run_path / "clips"),
    ]

    seen_edit: set[str] = set()
    seen_stock: set[str] = set()
    for category, folder in folders_to_check:
        if not folder.is_dir():
            continue
        for f in folder.glob("*.mp4"):
            if "documentary" in f.name:
                continue
            if category == "clips_for_edit":
                if f.name in seen_edit:
                    continue
                seen_edit.add(f.name)
                edit_clips.append({
                    "name": f.name,
                    "path": str(f.resolve()),
                    "category": category,
                    "role": "edit",
                    "size_mb": round(f.stat().st_size / (1024 * 1024), 2),
                })
            else:
                if f.name in seen_stock or f.name in seen_edit:
                    continue
                seen_stock.add(f.name)
                stock_clips.append({
                    "name": f.name,
                    "path": str(f.resolve()),
                    "category": category,
                    "role": "stock",
                    "size_mb": round(f.stat().st_size / (1024 * 1024), 2),
                })

    return {"edit_clips": edit_clips, "stock_clips": stock_clips, "clips": edit_clips}


@router.get("/clip-thumb")
def clip_thumb(path: str):
    """Return a cached thumbnail frame for a video clip."""
    from fastapi import HTTPException
    from fastapi.responses import FileResponse
    from api.services.editor_media import extract_thumbnail

    src = Path(path)
    if not src.is_file():
        raise HTTPException(status_code=404, detail="clip not found")
    try:
        thumb = extract_thumbnail(src)
    except Exception as exc:
        log.warning("clip-thumb failed for %s: %s", src, exc)
        raise HTTPException(status_code=500, detail="thumbnail failed")
    return FileResponse(str(thumb), media_type="image/jpeg")


@router.get("/clip-waveform")
def clip_waveform(path: str, buckets: int = 240) -> dict:
    """Return normalized audio peak data for drawing a waveform."""
    from fastapi import HTTPException
    from api.services.editor_media import compute_waveform

    src = Path(path)
    if not src.is_file():
        raise HTTPException(status_code=404, detail="clip not found")
    try:
        return {"peaks": compute_waveform(src, buckets)}
    except Exception as exc:
        log.warning("clip-waveform failed for %s: %s", src, exc)
        return {"peaks": []}


@router.post("/upload-music")
async def upload_music(
    run_dir: str = Form(...),
    file: UploadFile = File(...)
) -> dict:
    """Save a user-provided local music file into the run's editor music folder."""
    from fastapi import HTTPException
    p = Path(run_dir)
    if not p.is_dir():
        raise HTTPException(status_code=404, detail="Run directory not found")
    music_dir = p / "editor_assets" / "music"
    music_dir.mkdir(parents=True, exist_ok=True)
    out_path = music_dir / (file.filename or "music.mp3")
    try:
        out_path.write_bytes(await file.read())
        return {"ok": True, "filename": out_path.name, "path": str(out_path.resolve())}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/fetch-music")
def fetch_music(body: FetchMusicBody) -> dict:
    """Download royalty-free background music (NCS/YouTube) via yt-dlp into the run.

    Accepts a direct URL or free-text search terms (searched against
    NoCopyrightSounds). Downloads audio-only as mp3. NCS tracks are free to use
    with attribution — credit the artist in your video description.
    """
    from fastapi import HTTPException
    from modules.video_fetcher import _run_yt_dlp

    p = Path(body.run_dir)
    if not p.is_dir():
        raise HTTPException(status_code=404, detail="Run directory not found")
    music_dir = p / "editor_assets" / "music"
    music_dir.mkdir(parents=True, exist_ok=True)

    q = (body.query or "").strip()
    if not q:
        raise HTTPException(status_code=400, detail="Empty music query")
    target = q if q.lower().startswith("http") else f"ytsearch1:NoCopyrightSounds {q}"

    before = {f.name for f in music_dir.glob("*.mp3")}
    out_tmpl = str(music_dir / "%(title).80s.%(ext)s")
    args = [
        "-x", "--audio-format", "mp3", "--no-playlist",
        "--max-filesize", "40M",
        "-o", out_tmpl, target,
    ]
    rc, _out, err = _run_yt_dlp(args, timeout=240)
    if rc != 0:
        log.warning("fetch-music failed (%s): %s", q, (err or "")[-300:])
        raise HTTPException(status_code=502, detail="Music download failed. Check the URL/query or that yt-dlp is installed.")

    new = [f for f in music_dir.glob("*.mp3") if f.name not in before]
    chosen = max(new, key=lambda f: f.stat().st_mtime) if new else max(
        music_dir.glob("*.mp3"), key=lambda f: f.stat().st_mtime, default=None
    )
    if not chosen:
        raise HTTPException(status_code=502, detail="No audio file produced by the download.")
    return {"ok": True, "filename": chosen.name, "path": str(chosen.resolve())}


@router.post("/upload-audio")
async def upload_audio(
    run_dir: str = Form(...),
    file: UploadFile = File(...)
) -> dict:
    from fastapi import HTTPException
    p = Path(run_dir)
    if not p.is_dir():
        raise HTTPException(status_code=404, detail="Run directory not found")
    out_path = p / file.filename
    try:
        content = await file.read()
        out_path.write_bytes(content)
        return {
            "ok": True,
            "filename": file.filename,
            "path": str(out_path.resolve())
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/upload-clip")
async def upload_clip(
    run_dir: str = Form(...),
    file: UploadFile = File(...)
) -> dict:
    from fastapi import HTTPException
    p = Path(run_dir)
    if not p.is_dir():
        raise HTTPException(status_code=404, detail="Run directory not found")
    
    cfe_dir = p / "clips_for_edit"
    cfe_dir.mkdir(parents=True, exist_ok=True)
    out_path = cfe_dir / file.filename
    try:
        content = await file.read()
        out_path.write_bytes(content)
        return {
            "ok": True,
            "filename": file.filename,
            "path": str(out_path.resolve())
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/upload-image")
async def upload_image(
    run_dir: str = Form(...),
    file: UploadFile = File(...)
) -> dict:
    from fastapi import HTTPException
    p = Path(run_dir)
    if not p.is_dir():
        raise HTTPException(status_code=404, detail="Run directory not found")

    allowed = {".png", ".jpg", ".jpeg", ".webp"}
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in allowed:
        raise HTTPException(status_code=400, detail="Only PNG, JPG, JPEG, and WEBP images are supported")

    asset_dir = p / "editor_assets" / "images"
    asset_dir.mkdir(parents=True, exist_ok=True)
    out_path = asset_dir / Path(file.filename).name
    try:
        content = await file.read()
        out_path.write_bytes(content)
        return {
            "ok": True,
            "filename": out_path.name,
            "path": str(out_path.resolve())
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.get("/stock-assets")
def get_stock_assets() -> dict:
    from config import get_writable_path
    music_dir = get_writable_path("assets/stock/music")
    sfx_dir = get_writable_path("assets/stock/sfx")
    
    music = []
    if music_dir.is_dir():
        for f in music_dir.glob("*.mp3"):
            music.append({
                "name": f.stem.replace("_", " ").title(),
                "filename": f.name,
                "path": str(f.resolve())
            })
            
    sfx = []
    if sfx_dir.is_dir():
        for f in sfx_dir.glob("*.mp3"):
            sfx.append({
                "name": f.stem.replace("_", " ").title(),
                "filename": f.name,
                "path": str(f.resolve())
            })
            
    return {"music": music, "sfx": sfx}


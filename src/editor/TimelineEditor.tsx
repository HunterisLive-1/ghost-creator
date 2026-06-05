import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, CSSProperties, MouseEvent as ReactMouseEvent } from "react";
import {
  Timeline,
  TimelineState,
  TransportBar,
  useTimelinePlayer,
} from "@keplar-404/react-timeline-editor";
import type { TimelineRow } from "@keplar-404/react-timeline-editor";
import "@keplar-404/react-timeline-editor/dist/react-timeline-editor.css";
import { api, getApiBaseUrl } from "../api/client";
import { theme } from "../theme/tokens";
import {
  clipMediaUrl,
  editorJsonToTimeline,
  ensureV2EditorJson,
  makeEditorId,
  timelineToEditorJson,
} from "./projectAdapter";
import type {
  ClipAsset,
  EditorAsset,
  EditorColor,
  EditorItemKind,
  EditorJson,
  EditorTimelineItem,
  EditorTrack,
  EditorTransform,
  SegmentActionData,
} from "./types";
import {
  DEFAULT_COLOR,
  DEFAULT_OVERLAY_TRANSFORM,
  DEFAULT_SUBTITLE_STYLE,
  EFFECT_PRESETS,
  TRANSITION_PRESETS,
} from "./types";

interface Props {
  runDir: string;
  editorData: EditorJson;
  editClips: ClipAsset[];
  stockClips: ClipAsset[];
  onEditorDataChange: (data: EditorJson) => void;
  onSave: () => void;
  onExport: (project?: EditorJson) => void;
  onBack: () => void;
  saving: boolean;
  rerendering: boolean;
  logs: string[];
}

type UploadKind = "video" | "audio" | "image";

const TRACK_LABELS: Record<string, string> = {
  video: "Video",
  overlay: "Overlay",
  audio: "Audio",
  music: "Music",
  subtitle: "Subtitle",
};

const waveCache = new Map<string, number[]>();

/** Lightweight audio waveform drawn inside an audio/music clip on the timeline. */
function WaveformBars({ path }: { path: string }) {
  const [peaks, setPeaks] = useState<number[]>(() => waveCache.get(path) ?? []);
  useEffect(() => {
    if (waveCache.has(path)) {
      setPeaks(waveCache.get(path)!);
      return;
    }
    let alive = true;
    fetch(`${getApiBaseUrl()}/api/history/clip-waveform?path=${encodeURIComponent(path)}&buckets=120`)
      .then((r) => r.json())
      .then((d) => {
        if (alive && Array.isArray(d.peaks)) {
          waveCache.set(path, d.peaks);
          setPeaks(d.peaks);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [path]);
  if (!peaks.length) return null;
  return (
    <svg
      width="100%"
      height="100%"
      preserveAspectRatio="none"
      viewBox={`0 0 ${peaks.length} 100`}
      style={{ position: "absolute", inset: 0, opacity: 0.55 }}
    >
      {peaks.map((p, i) => {
        const h = Math.max(2, p * 100);
        return <rect key={i} x={i} y={(100 - h) / 2} width={0.9} height={h} fill={theme.accentSec} />;
      })}
    </svg>
  );
}

/** Build a CSS `filter` string approximating the FFmpeg effect + color grade (WYSIWYG). */
function cssFilterForItem(item?: EditorTimelineItem | null): string {
  if (!item) return "none";
  const parts: string[] = [];
  const fx = (item.effect || "").toLowerCase();
  if (fx.includes("b&w") || fx.includes("grayscale")) parts.push("grayscale(1)");
  else if (fx === "sepia") parts.push("sepia(0.85)");
  else if (fx.includes("dream") || fx === "dream blur") parts.push("blur(3px)");
  else if (fx === "sharpen") parts.push("contrast(1.15)");
  else if (fx === "vignette") parts.push("brightness(0.9)");
  else if (fx === "warm") parts.push("sepia(0.25) saturate(1.2)");
  else if (fx === "cool") parts.push("hue-rotate(-12deg) saturate(1.1)");
  else if (fx.includes("glow") || fx === "retro glow") parts.push("brightness(1.1) saturate(1.25)");
  else if (fx.includes("vhs")) parts.push("saturate(1.3) contrast(1.1)");
  const c = item.color;
  if (c) {
    parts.push(`brightness(${(1 + (c.brightness ?? 0)).toFixed(3)})`);
    parts.push(`contrast(${(c.contrast ?? 1).toFixed(3)})`);
    parts.push(`saturate(${(c.saturation ?? 1).toFixed(3)})`);
  }
  return parts.length ? parts.join(" ") : "none";
}

/** Interpolate an overlay's transform from its keyframes at the given timeline time. */
function transformAtTime(item: EditorTimelineItem, time: number): EditorTransform {
  const base = item.transform ?? DEFAULT_OVERLAY_TRANSFORM;
  const kfs = item.keyframes;
  if (!kfs || kfs.length === 0) return base;
  const sorted = [...kfs].sort((a, b) => a.time - b.time);
  if (time <= sorted[0].time) return { ...base, ...sorted[0].transform };
  const last = sorted[sorted.length - 1];
  if (time >= last.time) return { ...base, ...last.transform };
  let a = sorted[0];
  let b = last;
  for (let i = 0; i < sorted.length - 1; i++) {
    if (time >= sorted[i].time && time <= sorted[i + 1].time) {
      a = sorted[i];
      b = sorted[i + 1];
      break;
    }
  }
  const span = b.time - a.time || 1;
  const f = Math.max(0, Math.min(1, (time - a.time) / span));
  const lerp = (k: keyof EditorTransform) => {
    const av = (a.transform[k] ?? base[k]) as number;
    const bv = (b.transform[k] ?? base[k]) as number;
    return av + (bv - av) * f;
  };
  return { x: lerp("x"), y: lerp("y"), scale: lerp("scale"), opacity: lerp("opacity"), rotation: lerp("rotation") };
}

export function TimelineEditor({
  runDir,
  editorData,
  editClips,
  stockClips,
  onEditorDataChange,
  onSave,
  onExport,
  onBack,
  saving,
  rerendering,
  logs,
}: Props) {
  const timelineRef = useRef<TimelineState>(null!);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const timelineWrapRef = useRef<HTMLDivElement>(null);
  const loadedVideoUrlRef = useRef("");
  const pendingSeekRef = useRef<number | null>(null);
  const historyRef = useRef<EditorJson[]>([]);
  const redoRef = useRef<EditorJson[]>([]);
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  const previewWrapRef = useRef<HTMLDivElement>(null);
  const audioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const dragRef = useRef<{ id: string; mode: "move" | "resize"; startX: number; startY: number; startT: EditorTransform } | null>(null);

  const project = useMemo(
    () => ensureV2EditorJson(editorData, editClips, stockClips, `${runDir}/voiceover.mp3`),
    [editorData, editClips, stockClips, runDir]
  );
  const projectRef = useRef(project);
  projectRef.current = project;
  const onChangeRef = useRef(onEditorDataChange);
  onChangeRef.current = onEditorDataChange;
  const [timelineRows, setTimelineRows] = useState<TimelineRow[]>([]);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [scaleWidth, setScaleWidth] = useState(project.timeline_settings?.zoom ?? 80);
  const [previewError, setPreviewError] = useState("");
  const [stockMusic, setStockMusic] = useState<{ name: string; filename: string; path: string }[]>([]);
  const [debugOpen, setDebugOpen] = useState(false);
  const [uploading, setUploading] = useState<UploadKind | "">("");
  const [historyLen, setHistoryLen] = useState(0);
  const [redoLen, setRedoLen] = useState(0);
  const [ncsQuery, setNcsQuery] = useState("");
  const [musicBusy, setMusicBusy] = useState(false);

  const { editorData: initialRows, effects, totalDuration } = useMemo(
    () => editorJsonToTimeline(project, editClips),
    [project, editClips]
  );

  useEffect(() => {
    setTimelineRows(initialRows);
  }, [initialRows]);

  useEffect(() => {
    api.getStockAssets().then((res) => setStockMusic(res.music)).catch(() => undefined);
  }, []);

  useEffect(() => {
    const el = timelineWrapRef.current;
    if (!el || totalDuration <= 0) return;
    const updateScale = () => {
      const zoom = project.timeline_settings?.zoom ?? 80;
      const fit = (el.clientWidth || 700) / Math.max(1, totalDuration);
      setScaleWidth(Math.max(36, Math.min(180, Math.max(fit, zoom))));
    };
    updateScale();
    const ro = new ResizeObserver(updateScale);
    ro.observe(el);
    return () => ro.disconnect();
  }, [project.timeline_settings?.zoom, totalDuration]);

  const player = useTimelinePlayer(timelineRef, {
    seekStep: 2,
    loop: { enabled: false, start: 0, end: Math.max(0.1, totalDuration) },
  });

  const assetsById = useMemo(() => new Map((project.assets ?? []).map((asset) => [asset.id, asset])), [project.assets]);
  const tracksById = useMemo(() => new Map((project.tracks ?? []).map((track) => [track.id, track])), [project.tracks]);

  const selectedItem = useMemo(
    () => (project.items ?? []).find((item) => item.id === selectedItemId) ?? null,
    [project.items, selectedItemId]
  );

  const voiceoverUrl = useMemo(() => {
    const base = `${runDir}/voiceover.mp3`.replace(/\\/g, "/");
    return `${getApiBaseUrl()}/api/local-file?path=${encodeURIComponent(base)}`;
  }, [runDir]);

  const commitProject = useCallback(
    (next: EditorJson, pushHistory = true) => {
      if (pushHistory) {
        historyRef.current = [...historyRef.current.slice(-49), project];
        redoRef.current = [];
        setHistoryLen(historyRef.current.length);
        setRedoLen(0);
      }
      onEditorDataChange(next);
    },
    [onEditorDataChange, project]
  );

  const updateProjectItems = (updater: (items: EditorTimelineItem[]) => EditorTimelineItem[]) => {
    const next = { ...project, items: updater([...(project.items ?? [])]) };
    commitProject(timelineToEditorJson(editorJsonToTimeline(next, editClips).editorData, next));
  };

  const updateProjectTracks = (updater: (tracks: EditorTrack[]) => EditorTrack[]) => {
    commitProject({ ...project, tracks: updater([...(project.tracks ?? [])]) });
  };

  const undo = () => {
    const previous = historyRef.current.pop();
    if (!previous) return;
    redoRef.current = [...redoRef.current, project];
    setHistoryLen(historyRef.current.length);
    setRedoLen(redoRef.current.length);
    onEditorDataChange(previous);
  };

  const redo = () => {
    const next = redoRef.current.pop();
    if (!next) return;
    historyRef.current = [...historyRef.current, project];
    setHistoryLen(historyRef.current.length);
    setRedoLen(redoRef.current.length);
    onEditorDataChange(next);
  };

  const handleExportClick = () => {
    // Capture the preview canvas size so the renderer can scale authored subtitle/text
    // font sizes (which are in preview px) up to the output resolution → true WYSIWYG.
    const rect = previewWrapRef.current?.getBoundingClientRect();
    const preview =
      rect && rect.height > 10 ? { width: Math.round(rect.width), height: Math.round(rect.height) } : undefined;
    onExport(preview ? { ...project, preview } : project);
  };

  const handleTimelineChange = (rows: TimelineRow[]) => {
    const next = timelineToEditorJson(rows, project);
    commitProject(next);
  };

  const addTrack = (type: EditorTrack["type"]) => {
    const count = (project.tracks ?? []).filter((track) => track.type === type).length + 1;
    const track: EditorTrack = {
      id: `${type}-${makeEditorId("track")}`,
      type,
      name: `${TRACK_LABELS[type]} ${count}`,
    };
    updateProjectTracks((tracks) => [...tracks, track]);
  };

  const toggleTrack = (trackId: string, key: "muted" | "locked") => {
    updateProjectTracks((tracks) => tracks.map((track) => (track.id === trackId ? { ...track, [key]: !track[key] } : track)));
  };

  const removeEmptyTrack = (trackId: string) => {
    if ((project.items ?? []).some((item) => item.trackId === trackId)) {
      alert("Track has timeline items. Delete or move them first.");
      return;
    }
    updateProjectTracks((tracks) => tracks.filter((track) => track.id !== trackId));
  };

  const firstTrackOfType = (type: EditorTrack["type"]) =>
    (project.tracks ?? []).find((track) => track.type === type)?.id ?? (project.tracks ?? [])[0]?.id ?? "video-main";

  const insertItem = (partial: Partial<EditorTimelineItem> & Pick<EditorTimelineItem, "kind">) => {
    const start = Math.max(0, player.currentTime || 0);
    const item: EditorTimelineItem = {
      id: makeEditorId(partial.kind),
      trackId: partial.trackId ?? firstTrackOfType(partial.kind === "video" ? "video" : partial.kind === "audio" ? "audio" : partial.kind === "music" ? "music" : "overlay"),
      start,
      end: start + 5,
      transform: partial.kind === "text" || partial.kind === "image" || partial.kind === "logo" ? DEFAULT_OVERLAY_TRANSFORM : undefined,
      ...partial,
    };
    updateProjectItems((items) => [...items, item]);
    setSelectedItemId(item.id);
  };

  const insertAsset = (asset: EditorAsset) => {
    const kind: EditorItemKind = asset.type === "audio" ? "audio" : asset.type === "image" ? "image" : "video";
    insertItem({ kind, assetId: asset.id, trackId: firstTrackOfType(kind === "video" ? "video" : kind === "audio" ? "audio" : "overlay") });
  };

  const addTextOverlay = () => {
    insertItem({
      kind: "text",
      text: "New Text",
      trackId: firstTrackOfType("overlay"),
      style: { ...DEFAULT_SUBTITLE_STYLE, font_size: 48 },
    });
  };

  const updateSelectedItem = (patch: Partial<EditorTimelineItem>) => {
    if (!selectedItem) return;
    updateProjectItems((items) => items.map((item) => (item.id === selectedItem.id ? { ...item, ...patch } : item)));
  };

  const splitSelectedOrAtPlayhead = () => {
    const t = player.currentTime || 0;
    const target = selectedItem ?? (project.items ?? []).find((item) => t > item.start + 0.1 && t < item.end - 0.1);
    if (!target || t <= target.start + 0.1 || t >= target.end - 0.1) return;
    const second: EditorTimelineItem = {
      ...target,
      id: makeEditorId(target.kind),
      start: t,
      sourceStart: (target.sourceStart ?? 0) + (t - target.start),
    };
    const first = { ...target, end: t, sourceEnd: (target.sourceStart ?? 0) + (t - target.start) };
    updateProjectItems((items) => items.flatMap((item) => (item.id === target.id ? [first, second] : [item])));
    setSelectedItemId(second.id);
  };

  const duplicateSelected = () => {
    if (!selectedItem) return;
    const copy: EditorTimelineItem = {
      ...selectedItem,
      id: makeEditorId(selectedItem.kind),
      start: selectedItem.end,
      end: selectedItem.end + (selectedItem.end - selectedItem.start),
    };
    updateProjectItems((items) => [...items, copy]);
    setSelectedItemId(copy.id);
  };

  const deleteSelected = () => {
    if (!selectedItem) return;
    updateProjectItems((items) => items.filter((item) => item.id !== selectedItem.id));
    setSelectedItemId(null);
  };

  // Ripple delete: remove the clip and pull later clips on the same track left.
  const rippleDeleteSelected = () => {
    if (!selectedItem) return;
    const { id, trackId, start, end } = selectedItem;
    const gap = end - start;
    updateProjectItems((items) =>
      items
        .filter((item) => item.id !== id)
        .map((item) =>
          item.trackId === trackId && item.start >= end
            ? { ...item, start: Math.max(0, item.start - gap), end: Math.max(0.1, item.end - gap) }
            : item
        )
    );
    setSelectedItemId(null);
  };

  const updateColor = (key: keyof EditorColor, value: number) => {
    if (!selectedItem) return;
    const color: EditorColor = { ...DEFAULT_COLOR, ...(selectedItem.color ?? {}), [key]: value };
    updateSelectedItem({ color });
  };

  const removeKeyframeAt = (index: number) => {
    if (!selectedItem?.keyframes) return;
    updateSelectedItem({ keyframes: selectedItem.keyframes.filter((_, i) => i !== index) });
  };

  // Drag/resize an overlay (text/image) directly in the preview panel.
  const beginOverlayDrag = (e: ReactMouseEvent, item: EditorTimelineItem, mode: "move" | "resize") => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedItemId(item.id);
    // single undo snapshot at the start of the gesture
    historyRef.current = [...historyRef.current.slice(-49), projectRef.current];
    redoRef.current = [];
    setHistoryLen(historyRef.current.length);
    setRedoLen(0);
    dragRef.current = {
      id: item.id,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      startT: { ...DEFAULT_OVERLAY_TRANSFORM, ...(item.transform ?? {}) },
    };
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      const wrap = previewWrapRef.current;
      if (!d || !wrap) return;
      const rect = wrap.getBoundingClientRect();
      let patch: Partial<EditorTransform>;
      if (d.mode === "move") {
        patch = {
          x: Math.max(0, Math.min(1, d.startT.x + (e.clientX - d.startX) / rect.width)),
          y: Math.max(0, Math.min(1, d.startT.y + (e.clientY - d.startY) / rect.height)),
        };
      } else {
        patch = { scale: Math.max(0.1, Math.min(4, d.startT.scale + (e.clientX - d.startX) / 250)) };
      }
      const cur = projectRef.current;
      onChangeRef.current({
        ...cur,
        items: (cur.items ?? []).map((i) =>
          i.id === d.id ? { ...i, transform: { ...DEFAULT_OVERLAY_TRANSFORM, ...(i.transform ?? {}), ...patch } } : i
        ),
      });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  const addKeyframe = () => {
    if (!selectedItem) return;
    const transform = selectedItem.transform ?? DEFAULT_OVERLAY_TRANSFORM;
    const keyframes = [...(selectedItem.keyframes ?? []), { time: player.currentTime || selectedItem.start, transform }].sort(
      (a, b) => a.time - b.time
    );
    updateSelectedItem({ keyframes });
  };

  const removeLastKeyframe = () => {
    if (!selectedItem?.keyframes?.length) return;
    updateSelectedItem({ keyframes: selectedItem.keyframes.slice(0, -1) });
  };

  const updateSubtitleStyle = (key: keyof typeof DEFAULT_SUBTITLE_STYLE, value: unknown) => {
    const style = { ...(project.subtitle_style || DEFAULT_SUBTITLE_STYLE), [key]: value };
    commitProject({ ...project, subtitle_style: style });
  };

  const addUploadedAsset = (kind: UploadKind, filename: string, path: string) => {
    const asset: EditorAsset = {
      id: `asset-${kind}-${filename.replace(/[^a-z0-9_-]/gi, "_")}`,
      type: kind === "image" ? "image" : kind === "audio" ? "audio" : "video",
      name: filename,
      path,
      category: "uploaded",
      role: "uploaded",
      size_mb: 0,
    };
    commitProject({ ...project, assets: [...(project.assets ?? []).filter((a) => a.id !== asset.id), asset] });
  };

  const setBgMusic = (path: string) => {
    // Drop the previous music mirror so injectMediaItems recreates it for the new track.
    const items = (project.items ?? []).filter((i) => i.id !== "music-bg");
    const assets = (project.assets ?? []).filter((a) => a.id !== "asset-bgmusic");
    commitProject({
      ...project,
      items,
      assets,
      bg_music: path || undefined,
      bg_music_volume: project.bg_music_volume ?? 0.25,
    });
  };

  const handleLocalMusic = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setMusicBusy(true);
    try {
      const res = await api.uploadMusic(runDir, file);
      setBgMusic(res.path);
    } catch (err) {
      alert(`Music upload failed: ${err}`);
    } finally {
      setMusicBusy(false);
      e.target.value = "";
    }
  };

  const handleNcsFetch = async () => {
    if (!ncsQuery.trim() || musicBusy) return;
    setMusicBusy(true);
    try {
      const res = await api.fetchMusic(runDir, ncsQuery.trim());
      setBgMusic(res.path);
      setNcsQuery("");
    } catch (err) {
      alert(`Music fetch failed: ${err}`);
    } finally {
      setMusicBusy(false);
    }
  };

  const handleUpload = async (kind: UploadKind, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(kind);
    try {
      const res =
        kind === "image"
          ? await api.uploadImage(runDir, file)
          : kind === "audio"
            ? await api.uploadAudio(runDir, file)
            : await api.uploadClip(runDir, file);
      addUploadedAsset(kind, res.filename, res.path);
    } catch (err) {
      alert(`Upload failed: ${err}`);
    } finally {
      setUploading("");
      e.target.value = "";
    }
  };

  const activeVideoItem = useMemo(() => {
    const t = player.currentTime || 0;
    return (project.items ?? [])
      .filter((item) => item.kind === "video" && t >= item.start && t < item.end)
      .sort((a, b) => a.trackId.localeCompare(b.trackId))[0];
  }, [player.currentTime, project.items]);

  const overlayItems = useMemo(() => {
    const t = player.currentTime || 0;
    return (project.items ?? []).filter(
      (item) => ["text", "image", "logo", "subtitle"].includes(item.kind) && t >= item.start && t < item.end
    );
  }, [player.currentTime, project.items]);

  // Audio/music items that the preview should play (narration handled separately).
  const previewAudioItems = useMemo(
    () =>
      (project.items ?? []).filter(
        (i) => (i.kind === "audio" || i.kind === "music") && i.id !== "vo-main" && i.assetId && assetsById.has(i.assetId)
      ),
    [project.items, assetsById]
  );

  const syncVideoToTime = useCallback(
    (time: number) => {
      const item = (project.items ?? []).find((candidate) => candidate.kind === "video" && time >= candidate.start && time < candidate.end);
      const asset = item?.assetId ? assetsById.get(item.assetId) : undefined;
      const url = asset ? clipMediaUrl(asset.path) : "";
      const el = videoRef.current;
      if (!el || !url || !item) return;
      const offset = Math.max(0, (item.sourceStart ?? 0) + time - item.start);
      if (loadedVideoUrlRef.current !== url) {
        loadedVideoUrlRef.current = url;
        el.src = url;
        el.load();
        pendingSeekRef.current = offset;
        setPreviewError("");
      } else if (el.readyState >= 2 && Math.abs(el.currentTime - offset) > (player.isPlaying ? 0.4 : 0.05)) {
        el.currentTime = offset;
      }
      if (el.readyState >= 2) {
        if (player.isPlaying && el.paused) void el.play().catch(() => setPreviewError("Preview clip failed to play."));
        if (!player.isPlaying && !el.paused) el.pause();
      }
      const audio = audioRef.current;
      if (audio && audio.readyState >= 1) {
        if (Math.abs(audio.currentTime - time) > 0.2) audio.currentTime = time;
        if (player.isPlaying && audio.paused) void audio.play().catch(() => undefined);
        if (!player.isPlaying && !audio.paused) audio.pause();
      }

      // Multi-track audio: play every audio/music timeline item (except the
      // narration item "vo-main", which the dedicated voiceover element handles).
      for (const item of project.items ?? []) {
        if (item.kind !== "audio" && item.kind !== "music") continue;
        if (item.id === "vo-main") continue;
        const el = audioElsRef.current.get(item.id);
        if (!el) continue;
        const vol = item.id === "music-bg" ? (project.bg_music_volume ?? 0.25) : (item.volume ?? 1);
        el.volume = Math.max(0, Math.min(1, vol));
        const within = time >= item.start && time < item.end && !item.muted;
        if (within && el.readyState >= 1) {
          const off = Math.max(0, (item.sourceStart ?? 0) + time - item.start);
          if (Math.abs(el.currentTime - off) > 0.3) el.currentTime = off;
          if (player.isPlaying && el.paused) void el.play().catch(() => undefined);
          if (!player.isPlaying && !el.paused) el.pause();
        } else if (!el.paused) {
          el.pause();
        }
      }
    },
    [assetsById, player.isPlaying, project.items, project.bg_music_volume]
  );

  useEffect(() => {
    syncVideoToTime(player.currentTime || 0);
  }, [player.currentTime, syncVideoToTime]);

  useEffect(() => {
    const scrollLeft = Math.max(0, (player.currentTime || 0) * scaleWidth - 160);
    const id = requestAnimationFrame(() => timelineRef.current?.setScrollLeft(scrollLeft));
    return () => cancelAnimationFrame(id);
  }, [player.currentTime, scaleWidth]);

  // Keep the latest handler in a ref so the listener registers exactly once
  // (avoids re-binding on every render) while always using fresh closures.
  keyHandlerRef.current = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement)?.tagName?.match(/INPUT|TEXTAREA|SELECT/)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      redo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      onSave();
    } else if (e.key === " ") {
      e.preventDefault();
      player.isPlaying ? player.pause() : player.play();
    } else if (e.key.toLowerCase() === "s") {
      splitSelectedOrAtPlayhead();
    } else if (e.key === "Delete" || e.key === "Backspace") {
      deleteSelected();
    }
  };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => keyHandlerRef.current?.(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const selectedAsset = selectedItem?.assetId ? assetsById.get(selectedItem.assetId) : undefined;

  return (
    <div style={styles.root}>
      <header style={styles.header}>
        <button type="button" style={styles.backBtn} onClick={onBack}>Back</button>
        <input
          style={styles.titleInput}
          value={project.title}
          onChange={(e) => commitProject({ ...project, title: e.target.value })}
          aria-label="Project title"
        />
        <span style={styles.meta}>{project.aspect_ratio} | {(project.tracks ?? []).length} tracks | {totalDuration.toFixed(1)}s</span>
        <div style={styles.headerActions}>
          <button type="button" style={styles.toolBtn} onClick={undo} disabled={!historyLen}>Undo</button>
          <button type="button" style={styles.toolBtn} onClick={redo} disabled={!redoLen}>Redo</button>
          <button type="button" style={styles.saveBtn} onClick={onSave} disabled={saving || rerendering}>{saving ? "Saving..." : "Save"}</button>
          <button type="button" style={styles.exportBtn} onClick={handleExportClick} disabled={saving || rerendering}>{rerendering ? "Exporting..." : "Export"}</button>
        </div>
      </header>

      <div style={styles.toolbar}>
        <button type="button" style={styles.toolBtn} onClick={splitSelectedOrAtPlayhead}>✂ Split</button>
        <button type="button" style={styles.toolBtn} onClick={duplicateSelected} disabled={!selectedItem}>Duplicate</button>
        <button type="button" style={styles.dangerBtn} onClick={deleteSelected} disabled={!selectedItem}>Delete</button>
        <button type="button" style={styles.dangerBtn} onClick={rippleDeleteSelected} disabled={!selectedItem}>Ripple Del</button>
        <button type="button" style={styles.toolBtn} onClick={addTextOverlay}>Text</button>
        {(["video", "overlay", "audio", "music", "subtitle"] as EditorTrack["type"][]).map((type) => (
          <button key={type} type="button" style={styles.toolBtn} onClick={() => addTrack(type)}>+ {TRACK_LABELS[type]}</button>
        ))}
        <label style={styles.uploadBtn}>Upload Video<input hidden type="file" accept="video/*" onChange={(e) => void handleUpload("video", e)} /></label>
        <label style={styles.uploadBtn}>Upload Audio<input hidden type="file" accept="audio/*" onChange={(e) => void handleUpload("audio", e)} /></label>
        <label style={styles.uploadBtn}>Upload Image<input hidden type="file" accept="image/*" onChange={(e) => void handleUpload("image", e)} /></label>
        {uploading && <span style={styles.meta}>Uploading {uploading}...</span>}
      </div>

      <div style={styles.main}>
        <aside style={styles.mediaBin}>
          <section style={styles.panel}>
            <h3 style={styles.panelTitle}>Media Bin</h3>
            <div style={styles.assetList}>
              {(project.assets ?? []).map((asset) => (
                <button key={asset.id} type="button" style={styles.assetRow} onClick={() => insertAsset(asset)} title={asset.path}>
                  <span style={styles.assetType}>{asset.type}</span>
                  <span style={styles.assetName}>{asset.name}</span>
                </button>
              ))}
            </div>
          </section>

          <section style={styles.panel}>
            <h3 style={styles.panelTitle}>Background Music</h3>
            <label style={styles.label}>Stock library</label>
            <select
              style={styles.input}
              value={stockMusic.some((m) => m.path === project.bg_music) ? project.bg_music : ""}
              onChange={(e) => setBgMusic(e.target.value)}
            >
              <option value="">None</option>
              {stockMusic.map((m) => <option key={m.filename} value={m.path}>{m.name}</option>)}
            </select>

            <label style={styles.label}>From computer</label>
            <label style={{ ...styles.uploadBtn, display: "inline-block", textAlign: "center" }}>
              {musicBusy ? "Working…" : "🎵 Choose music file"}
              <input hidden type="file" accept="audio/*" disabled={musicBusy} onChange={(e) => void handleLocalMusic(e)} />
            </label>

            <label style={styles.label}>NCS / YouTube (royalty-free)</label>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                style={{ ...styles.input, flex: 1 }}
                placeholder="search or paste URL"
                value={ncsQuery}
                disabled={musicBusy}
                onChange={(e) => setNcsQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void handleNcsFetch(); }}
              />
              <button type="button" style={styles.toolBtn} disabled={musicBusy || !ncsQuery.trim()} onClick={() => void handleNcsFetch()}>
                {musicBusy ? "…" : "Get"}
              </button>
            </div>
            <p style={styles.hint}>NCS tracks are free to use — credit the artist in your description.</p>

            {project.bg_music && (
              <p style={{ ...styles.hint, color: theme.accentSec, marginTop: 6 }}>
                ♪ {String(project.bg_music).split(/[\\/]/).pop()}
                <button type="button" style={{ ...styles.iconBtn, marginLeft: 6 }} onClick={() => setBgMusic("")}>x</button>
              </p>
            )}

            <label style={styles.label}>Music Volume ({Math.round((project.bg_music_volume ?? 0.25) * 100)}%)</label>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={project.bg_music_volume ?? 0.25}
              onChange={(e) => commitProject({ ...project, bg_music_volume: parseFloat(e.target.value) })}
            />
          </section>

          <section style={styles.panel}>
            <h3 style={styles.panelTitle}>Subtitles</h3>
            <label style={styles.label}>Font size</label>
            <input type="number" style={styles.input} value={project.subtitle_style?.font_size ?? DEFAULT_SUBTITLE_STYLE.font_size} onChange={(e) => updateSubtitleStyle("font_size", parseInt(e.target.value, 10) || 28)} />
            <label style={styles.label}>Color</label>
            <input type="color" style={styles.colorInput} value={project.subtitle_style?.color ?? DEFAULT_SUBTITLE_STYLE.color} onChange={(e) => updateSubtitleStyle("color", e.target.value)} />
          </section>
        </aside>

        <div style={styles.center}>
          <div ref={previewWrapRef} style={styles.previewWrap}>
            <video
              ref={videoRef}
              style={{ ...styles.previewVideo, filter: cssFilterForItem(activeVideoItem) }}
              muted
              playsInline
              onLoadedData={() => {
                const el = videoRef.current;
                if (el && pendingSeekRef.current !== null) {
                  el.currentTime = pendingSeekRef.current;
                  pendingSeekRef.current = null;
                }
                if (el && player.isPlaying && el.paused) void el.play().catch(() => undefined);
              }}
              onError={() => setPreviewError("Clip failed to load: " + (videoRef.current?.src || ""))}
            />
            {!activeVideoItem && <div style={styles.emptyPreview}>No video item at playhead</div>}
            {overlayItems.map((item) => {
              const tf = transformAtTime(item, player.currentTime || 0);
              const asset = item.assetId ? assetsById.get(item.assetId) : undefined;
              const selected = selectedItemId === item.id;
              const wrapperStyle: CSSProperties = {
                position: "absolute",
                left: `${tf.x * 100}%`,
                top: `${tf.y * 100}%`,
                transform: "translate(-50%, -50%)",
                pointerEvents: "auto",
                cursor: "move",
                outline: selected ? `1px dashed ${theme.accentSec}` : "none",
                outlineOffset: 4,
              };
              const innerStyle: CSSProperties = {
                transform: `scale(${tf.scale}) rotate(${tf.rotation}deg)`,
                opacity: tf.opacity,
              };
              const content =
                item.kind === "image" || item.kind === "logo"
                  ? asset
                    ? <img src={clipMediaUrl(asset.path)} draggable={false} style={{ ...innerStyle, maxWidth: "45vmin", maxHeight: "45vmin", display: "block" }} />
                    : null
                  : <div style={{ ...innerStyle, color: item.style?.color ?? "#fff", fontSize: item.style?.font_size ?? 48, fontWeight: 800, textShadow: "0 2px 8px #000", whiteSpace: "pre-wrap", textAlign: "center", maxWidth: "80vw" }}>{item.text}</div>;
              return (
                <div key={item.id} style={wrapperStyle} onMouseDown={(e) => beginOverlayDrag(e, item, "move")}>
                  {content}
                  {selected && (
                    <div
                      onMouseDown={(e) => beginOverlayDrag(e, item, "resize")}
                      style={{ position: "absolute", right: -7, bottom: -7, width: 13, height: 13, background: theme.accentSec, borderRadius: 3, cursor: "nwse-resize", boxShadow: "0 0 6px rgba(0,229,199,0.6)" }}
                    />
                  )}
                </div>
              );
            })}
            <audio ref={audioRef} src={voiceoverUrl} preload="auto" />
            {previewAudioItems.map((item) => {
              const asset = assetsById.get(item.assetId!);
              return (
                <audio
                  key={item.id}
                  ref={(el) => {
                    if (el) audioElsRef.current.set(item.id, el);
                    else audioElsRef.current.delete(item.id);
                  }}
                  src={asset ? clipMediaUrl(asset.path) : undefined}
                  preload="auto"
                />
              );
            })}
            {previewError && <div style={styles.previewError}>{previewError}</div>}
          </div>
          <TransportBar player={player} />
          <div ref={timelineWrapRef} style={styles.timelineWrap}>
            <div style={styles.trackLabels}>
              {(project.tracks ?? []).map((track) => (
                <div key={track.id} style={styles.trackLabel}>
                  <span style={styles.trackName}>{track.name}</span>
                  <button type="button" style={styles.iconBtn} onClick={() => toggleTrack(track.id, "muted")}>{track.muted ? "M" : "m"}</button>
                  <button type="button" style={styles.iconBtn} onClick={() => toggleTrack(track.id, "locked")}>{track.locked ? "L" : "l"}</button>
                  <button type="button" style={styles.iconBtn} onClick={() => removeEmptyTrack(track.id)}>x</button>
                </div>
              ))}
            </div>
            <div style={styles.timelineInner}>
              <Timeline
                ref={timelineRef}
                style={{ width: "100%", height: "100%" }}
                editorData={timelineRows}
                effects={effects}
                scale={1}
                scaleWidth={scaleWidth}
                scaleSplitCount={5}
                rowHeight={48}
                gridSnap={project.timeline_settings?.snap ?? true}
                dragLine
                autoScroll
                enableRowDrag
                enableCrossRowDrag
                onChange={handleTimelineChange}
                onClickAction={(_e, { action }) => {
                  const data = (action?.data ?? {}) as Partial<SegmentActionData>;
                  setSelectedItemId(data.itemId ?? action.id);
                }}
                onCursorDrag={(time) => syncVideoToTime(time)}
                getActionRender={(action) => {
                  const data = (action?.data ?? {}) as Partial<SegmentActionData>;
                  const item = (project.items ?? []).find((i) => i.id === (data.itemId ?? action.id));
                  const asset = item?.assetId ? assetsById.get(item.assetId) : undefined;
                  const isVideo = data.kind === "video" && !!asset;
                  const isAudio = (data.kind === "audio" || data.kind === "music") && !!asset;
                  const thumbUrl = isVideo
                    ? `${getApiBaseUrl()}/api/history/clip-thumb?path=${encodeURIComponent(asset!.path)}`
                    : "";
                  return (
                    <div
                      style={{
                        ...styles.actionBlock,
                        ...(selectedItemId === action.id ? styles.actionBlockActive : {}),
                        ...(thumbUrl
                          ? {
                              backgroundImage: `linear-gradient(rgba(2,8,10,0.30), rgba(2,8,10,0.6)), url("${thumbUrl}")`,
                              backgroundSize: "cover",
                              backgroundPosition: "center",
                            }
                          : {}),
                        position: "relative",
                      }}
                    >
                      {isAudio && asset && <WaveformBars path={asset.path} />}
                      <span style={{ ...styles.actionTitle, position: "relative", zIndex: 1 }}>{data.text || data.clipName || data.kind || "Item"}</span>
                      {data.transition && <span style={{ ...styles.actionBadge, position: "relative", zIndex: 1 }}>T</span>}
                      {data.effect && <span style={{ ...styles.actionBadge, position: "relative", zIndex: 1 }}>FX</span>}
                    </div>
                  );
                }}
              />
            </div>
          </div>
        </div>

        <aside style={styles.inspector}>
          <section style={styles.panel}>
            <h3 style={styles.panelTitle}>Inspector</h3>
            {!selectedItem && <p style={styles.hint}>Select an item on the timeline.</p>}
            {selectedItem && (
              <>
                <div style={styles.selectedTitle}>{selectedItem.kind} {selectedAsset ? `| ${selectedAsset.name}` : ""}</div>
                <label style={styles.label}>Track</label>
                <select style={styles.input} value={selectedItem.trackId} onChange={(e) => updateSelectedItem({ trackId: e.target.value })}>
                  {(project.tracks ?? []).map((track) => <option key={track.id} value={track.id}>{track.name}</option>)}
                </select>
                <div style={styles.grid2}>
                  <label style={styles.label}>Start<input type="number" step={0.1} style={styles.input} value={selectedItem.start} onChange={(e) => updateSelectedItem({ start: parseFloat(e.target.value) || 0 })} /></label>
                  <label style={styles.label}>End<input type="number" step={0.1} style={styles.input} value={selectedItem.end} onChange={(e) => updateSelectedItem({ end: parseFloat(e.target.value) || selectedItem.start + 1 })} /></label>
                </div>
                {selectedItem.kind === "video" && (
                  <>
                    <label style={styles.label}>Voiceover</label>
                    <textarea style={styles.textarea} rows={3} value={selectedItem.voiceover ?? ""} onChange={(e) => updateSelectedItem({ voiceover: e.target.value })} />
                    <label style={styles.label}>Transition</label>
                    <select style={styles.input} value={selectedItem.transition ?? ""} onChange={(e) => updateSelectedItem({ transition: e.target.value || undefined })}>
                      <option value="">None</option>
                      {TRANSITION_PRESETS.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                    {selectedItem.transition && (
                      <>
                        <label style={styles.label}>Transition duration (s)</label>
                        <input type="number" min={0.1} max={3} step={0.1} style={styles.input}
                          value={selectedItem.transition_duration ?? 0.5}
                          onChange={(e) => updateSelectedItem({ transition_duration: parseFloat(e.target.value) || 0.5 })} />
                      </>
                    )}
                    <label style={styles.label}>Effect</label>
                    <select style={styles.input} value={selectedItem.effect ?? ""} onChange={(e) => updateSelectedItem({ effect: e.target.value || undefined })}>
                      <option value="">None</option>
                      {EFFECT_PRESETS.map((fx) => <option key={fx} value={fx}>{fx}</option>)}
                    </select>
                    <label style={styles.label}>Speed ({(selectedItem.speed ?? 1).toFixed(2)}x)</label>
                    <input type="range" min={0.25} max={4} step={0.05} value={selectedItem.speed ?? 1}
                      onChange={(e) => updateSelectedItem({ speed: parseFloat(e.target.value) })} />
                    <h3 style={styles.panelTitle}>Color Grade</h3>
                    {([
                      ["brightness", -1, 1, 0.02],
                      ["contrast", 0, 2, 0.02],
                      ["saturation", 0, 3, 0.02],
                      ["gamma", 0.1, 3, 0.02],
                    ] as const).map(([key, min, max, step]) => (
                      <label key={key} style={styles.label}>{key} ({((selectedItem.color ?? DEFAULT_COLOR)[key]).toFixed(2)})
                        <input type="range" min={min} max={max} step={step}
                          value={(selectedItem.color ?? DEFAULT_COLOR)[key]}
                          onChange={(e) => updateColor(key, parseFloat(e.target.value))} />
                      </label>
                    ))}
                    {selectedItem.color && (
                      <button type="button" style={styles.toolBtn} onClick={() => updateSelectedItem({ color: undefined })}>Reset color</button>
                    )}
                  </>
                )}
                {(selectedItem.kind === "text" || selectedItem.kind === "subtitle") && (
                  <>
                    <label style={styles.label}>Text</label>
                    <textarea style={styles.textarea} rows={3} value={selectedItem.text ?? ""} onChange={(e) => updateSelectedItem({ text: e.target.value })} />
                    <label style={styles.label}>Font size</label>
                    <input type="number" style={styles.input} value={selectedItem.style?.font_size ?? 48} onChange={(e) => updateSelectedItem({ style: { ...(selectedItem.style ?? {}), font_size: parseInt(e.target.value, 10) || 48 } })} />
                  </>
                )}
                {(selectedItem.kind === "audio" || selectedItem.kind === "music") && (
                  <label style={styles.label}>Volume<input type="range" min={0} max={2} step={0.05} value={selectedItem.volume ?? 1} onChange={(e) => updateSelectedItem({ volume: parseFloat(e.target.value) })} /></label>
                )}
                {(selectedItem.kind === "text" || selectedItem.kind === "image" || selectedItem.kind === "logo") && (
                  <>
                    <h3 style={styles.panelTitle}>Motion</h3>
                    {(["x", "y", "scale", "opacity", "rotation"] as const).map((key) => (
                      <label key={key} style={styles.label}>{key}
                        <input
                          type="number"
                          step={key === "rotation" ? 1 : 0.05}
                          style={styles.input}
                          value={(selectedItem.transform ?? DEFAULT_OVERLAY_TRANSFORM)[key]}
                          onChange={(e) => updateSelectedItem({ transform: { ...(selectedItem.transform ?? DEFAULT_OVERLAY_TRANSFORM), [key]: parseFloat(e.target.value) || 0 } })}
                        />
                      </label>
                    ))}
                    <div style={styles.row}>
                      <button type="button" style={styles.toolBtn} onClick={addKeyframe}>+ Keyframe @ playhead</button>
                      <button type="button" style={styles.toolBtn} onClick={removeLastKeyframe} disabled={!selectedItem.keyframes?.length}>Remove Last</button>
                    </div>
                    {(selectedItem.keyframes ?? []).map((kf, i) => (
                      <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
                        <span style={{ ...styles.hint, flex: 1 }}>#{i + 1} @ {kf.time.toFixed(2)}s</span>
                        <button type="button" style={styles.iconBtn} onClick={() => removeKeyframeAt(i)}>x</button>
                      </div>
                    ))}
                    <p style={styles.hint}>{selectedItem.keyframes?.length ?? 0} keyframes</p>
                  </>
                )}
              </>
            )}
          </section>
          <button type="button" style={styles.debugToggle} onClick={() => setDebugOpen((v) => !v)}>Logs</button>
          {debugOpen && logs.length > 0 && <pre style={styles.logs}>{logs.join("\n")}</pre>}
        </aside>
      </div>
    </div>
  );
}

const glassPanel: CSSProperties = {
  background: theme.glassBg,
  backdropFilter: `blur(${theme.blur})`,
  WebkitBackdropFilter: `blur(${theme.blur})`,
};
const neuBtn: CSSProperties = {
  background: theme.bgCard,
  border: `1px solid ${theme.glassBorder}`,
  color: theme.textSec,
  cursor: "pointer",
  fontSize: 11,
  borderRadius: theme.radiusSm,
  boxShadow: theme.neuRaisedSm,
  transition: "all 0.16s ease",
};

const styles: Record<string, CSSProperties> = {
  root: { display: "flex", flexDirection: "column", height: "100%", background: theme.bgMain, color: theme.textPri, minWidth: 0 },
  header: { ...glassPanel, display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", borderBottom: `1px solid ${theme.glassBorder}` },
  backBtn: { ...neuBtn, padding: "6px 12px", fontSize: 12 },
  titleInput: { flex: 1, background: theme.glassBg, border: `1px solid ${theme.glassBorder}`, color: theme.textPri, padding: "7px 11px", fontSize: 14, fontWeight: 700, borderRadius: theme.radiusSm },
  meta: { fontSize: 11, color: theme.textHint, whiteSpace: "nowrap", letterSpacing: 0.3 },
  headerActions: { display: "flex", gap: 6, marginLeft: "auto" },
  toolbar: { ...glassPanel, display: "flex", alignItems: "center", gap: 6, padding: "8px 14px", borderBottom: `1px solid ${theme.glassBorder}`, overflowX: "auto" },
  toolBtn: { ...neuBtn, padding: "6px 10px" },
  dangerBtn: { padding: "6px 10px", background: "rgba(255,92,108,0.12)", border: "1px solid rgba(255,92,108,0.45)", color: theme.accentRed, cursor: "pointer", fontSize: 11, borderRadius: theme.radiusSm, boxShadow: theme.neuRaisedSm },
  saveBtn: { padding: "7px 16px", background: theme.gradAccent, border: "1px solid rgba(0,229,199,0.45)", color: "#04181A", cursor: "pointer", fontSize: 12, fontWeight: 800, borderRadius: theme.radiusSm, boxShadow: theme.neuRaisedSm, letterSpacing: 0.4 },
  exportBtn: { padding: "7px 14px", background: "rgba(34,211,155,0.15)", border: `1px solid ${theme.accentGrn}`, color: theme.accentGrn, cursor: "pointer", fontSize: 12, fontWeight: 800, borderRadius: theme.radiusSm, boxShadow: theme.neuRaisedSm, letterSpacing: 0.4 },
  uploadBtn: { ...neuBtn, padding: "6px 10px", color: theme.accentSec, whiteSpace: "nowrap" },
  main: { display: "flex", flex: 1, minHeight: 0 },
  mediaBin: { width: 260, overflow: "auto", borderRight: `1px solid ${theme.glassBorder}`, ...glassPanel, padding: 12 },
  inspector: { width: 290, overflow: "auto", borderLeft: `1px solid ${theme.glassBorder}`, ...glassPanel, padding: 12 },
  panel: { marginBottom: 16 },
  panelTitle: { fontSize: 11, fontWeight: 800, color: theme.accentSec, margin: "0 0 8px", textTransform: "uppercase", letterSpacing: 0.6 },
  assetList: { display: "flex", flexDirection: "column", gap: 6 },
  assetRow: { display: "flex", gap: 8, alignItems: "center", textAlign: "left", padding: "8px 10px", background: theme.bgCard, border: `1px solid ${theme.glassBorder}`, color: theme.textSec, cursor: "pointer", minWidth: 0, borderRadius: theme.radiusSm, boxShadow: theme.neuRaisedSm },
  assetType: { color: theme.accentSec, fontSize: 9, fontWeight: 700, textTransform: "uppercase", width: 38, letterSpacing: 0.4 },
  assetName: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 11 },
  label: { display: "block", fontSize: 10, color: theme.textHint, marginBottom: 5, marginTop: 8, textTransform: "uppercase", letterSpacing: 0.4 },
  input: { width: "100%", background: theme.glassBg, border: `1px solid ${theme.glassBorder}`, color: theme.textPri, fontSize: 11, padding: 7, boxSizing: "border-box", borderRadius: theme.radiusSm },
  textarea: { width: "100%", background: theme.glassBg, border: `1px solid ${theme.glassBorder}`, color: theme.textPri, fontSize: 11, padding: 7, resize: "vertical", boxSizing: "border-box", borderRadius: theme.radiusSm },
  colorInput: { width: "100%", height: 32, padding: 0, border: `1px solid ${theme.glassBorder}`, borderRadius: theme.radiusSm, cursor: "pointer", background: "transparent" },
  center: { flex: 1, display: "flex", flexDirection: "column", minWidth: 0 },
  previewWrap: { flex: 1, minHeight: 220, background: "radial-gradient(circle at 50% 40%, #07141a 0%, #000 100%)", display: "flex", alignItems: "center", justifyContent: "center", position: "relative", overflow: "hidden" },
  previewVideo: { maxWidth: "100%", maxHeight: "100%", objectFit: "contain" },
  emptyPreview: { position: "absolute", color: theme.textHint, fontSize: 12 },
  previewError: { position: "absolute", bottom: 8, left: 8, right: 8, padding: "6px 10px", background: "rgba(255,92,108,0.85)", color: "#fff", fontSize: 11, textAlign: "center", borderRadius: theme.radiusSm },
  timelineWrap: { height: 260, borderTop: `1px solid ${theme.glassBorder}`, display: "flex", minWidth: 0, background: "rgba(2,8,10,0.4)" },
  trackLabels: { width: 150, flexShrink: 0, borderRight: `1px solid ${theme.glassBorder}`, ...glassPanel, paddingTop: 24 },
  trackLabel: { height: 48, display: "flex", alignItems: "center", gap: 4, padding: "0 8px", borderBottom: `1px solid ${theme.glassBorder}` },
  trackName: { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 10, color: theme.textSec },
  iconBtn: { width: 20, height: 20, padding: 0, background: theme.bgCard, border: `1px solid ${theme.glassBorder}`, color: theme.textHint, cursor: "pointer", fontSize: 10, borderRadius: 6 },
  timelineInner: { flex: 1, minWidth: 0, overflow: "hidden" },
  actionBlock: { height: "100%", display: "flex", alignItems: "center", gap: 4, padding: "0 8px", background: "linear-gradient(135deg, rgba(20,184,166,0.35), rgba(59,130,246,0.30))", border: "1px solid rgba(0,229,199,0.5)", borderRadius: theme.radiusSm, fontSize: 10, overflow: "hidden", color: theme.textPri },
  actionBlockActive: { borderColor: theme.accentSec, boxShadow: `0 0 0 1px ${theme.accentSec} inset, 0 0 12px rgba(0,229,199,0.4)` },
  actionTitle: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  actionBadge: { fontSize: 9, color: theme.accentWarn },
  selectedTitle: { color: theme.textPri, fontSize: 12, fontWeight: 700, marginBottom: 8 },
  grid2: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 },
  row: { display: "flex", gap: 6, marginTop: 8 },
  hint: { color: theme.textHint, fontSize: 11, lineHeight: 1.4 },
  debugToggle: { ...neuBtn, width: "100%", padding: "6px 8px", background: "transparent", boxShadow: "none" },
  logs: { maxHeight: 120, overflow: "auto", margin: "8px 0 0", padding: 8, fontSize: 10, background: "rgba(2,8,10,0.6)", border: `1px solid ${theme.glassBorder}`, color: theme.textSec, borderRadius: theme.radiusSm },
};

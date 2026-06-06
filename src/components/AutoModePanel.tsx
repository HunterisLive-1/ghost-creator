import { useCallback, useEffect, useRef, useState } from "react";
import { api, type AutoQueueItem, type AutoStatus } from "../api/client";
import { theme } from "../theme/tokens";

const MODES = [
  { id: "shorts", label: "Shorts" },
  { id: "documentary", label: "Documentary" },
];

const LANGUAGES = [
  { code: "", label: "Default (settings)" },
  { code: "hi", label: "Hindi" },
  { code: "hinglish", label: "Hinglish" },
  { code: "en", label: "English" },
  { code: "mr", label: "Marathi" },
  { code: "bn", label: "Bengali" },
  { code: "gu", label: "Gujarati" },
  { code: "ta", label: "Tamil" },
  { code: "te", label: "Telugu" },
  { code: "or", label: "Odia" },
];

const STATUS_COLOR: Record<AutoStatus, string> = {
  pending: theme.textSec,
  generating: theme.accentWarn,
  ready: theme.accentGlow,
  uploading: theme.accentWarn,
  done: theme.accentGrn,
  failed: theme.accentRed,
};

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function AutoModePanel() {
  const [enabled, setEnabled] = useState(false);
  const [autostart, setAutostart] = useState(false);
  const [items, setItems] = useState<AutoQueueItem[]>([]);
  const [topic, setTopic] = useState("");
  const [when, setWhen] = useState("");
  const [mode, setMode] = useState("shorts");
  const [language, setLanguage] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const isElectron = typeof window !== "undefined" && !!window.electronAPI;

  const refresh = useCallback(async () => {
    try {
      const [status, queue] = await Promise.all([api.autoStatus(), api.autoQueue()]);
      setEnabled(status.enabled);
      setItems(queue.items);
    } catch {
      /* backend may be starting — ignore */
    }
  }, []);

  // Initial load + autostart state (from Electron main process).
  useEffect(() => {
    void refresh();
    if (isElectron) {
      window.electronAPI?.getAutostart().then((v) => setAutostart(!!v)).catch(() => {});
    }
  }, [refresh, isElectron]);

  // Poll the queue so status badges stay live.
  const timer = useRef<number | null>(null);
  useEffect(() => {
    timer.current = window.setInterval(() => void refresh(), 5000);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [refresh]);

  const toggleEnabled = async (next: boolean) => {
    setEnabled(next);
    try {
      await api.autoSetEnabled(next);
    } catch (e) {
      setErr(String(e));
      setEnabled(!next);
    }
  };

  const toggleAutostart = async (next: boolean) => {
    if (!isElectron) {
      setErr("Auto-start is only available in the desktop app.");
      return;
    }
    setAutostart(next);
    const res = await window.electronAPI!.setAutostart(next);
    if (!res.ok) {
      setErr(res.error || "Failed to update auto-start.");
      setAutostart(!next);
      return;
    }
    try {
      await api.patchConfig({ "auto_mode.autostart_enabled": next });
      await api.saveConfig();
    } catch {
      /* informational mirror only */
    }
  };

  const addItem = async () => {
    setErr("");
    if (!topic.trim()) {
      setErr("Enter a topic.");
      return;
    }
    if (!when) {
      setErr("Pick an upload date & time.");
      return;
    }
    setBusy(true);
    try {
      await api.autoAdd({
        topic: topic.trim(),
        scheduled_upload_time: new Date(when).toISOString(),
        mode,
        language,
      });
      setTopic("");
      setWhen("");
      await refresh();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const removeItem = async (id: string) => {
    await api.autoDelete(id);
    await refresh();
  };

  const retryItem = async (id: string) => {
    await api.autoPatch(id, { retry: true });
    await refresh();
  };

  return (
    <div>
      <p style={st.hint}>
        Queue topics with a per-video upload time. Each video is generated ahead of time and
        held; the actual YouTube upload runs at its scheduled time.{" "}
        <strong style={{ color: theme.accentWarn }}>
          The PC must be on (and the app running) at upload time.
        </strong>
      </p>

      {/* Toggles */}
      <div style={st.toggleRow}>
        <label style={st.check}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => void toggleEnabled(e.target.checked)}
          />
          Enable Auto Mode (run the queue)
        </label>
        <label style={{ ...st.check, opacity: isElectron ? 1 : 0.5 }}>
          <input
            type="checkbox"
            checked={autostart}
            disabled={!isElectron}
            onChange={(e) => void toggleAutostart(e.target.checked)}
          />
          Start Ghost Creator on Windows boot (minimized)
        </label>
      </div>

      {/* Add form */}
      <div style={st.form}>
        <div style={{ flex: "2 1 220px" }}>
          <label style={st.label}>Topic</label>
          <input
            style={st.input}
            value={topic}
            placeholder="e.g. The rise of AI agents"
            onChange={(e) => setTopic(e.target.value)}
          />
        </div>
        <div style={{ flex: "1 1 180px" }}>
          <label style={st.label}>Upload time</label>
          <input
            type="datetime-local"
            style={st.input}
            value={when}
            onChange={(e) => setWhen(e.target.value)}
          />
        </div>
        <div style={{ flex: "0 1 130px" }}>
          <label style={st.label}>Mode</label>
          <select style={st.input} value={mode} onChange={(e) => setMode(e.target.value)}>
            {MODES.map((m) => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
          </select>
        </div>
        <div style={{ flex: "0 1 150px" }}>
          <label style={st.label}>Language</label>
          <select style={st.input} value={language} onChange={(e) => setLanguage(e.target.value)}>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>{l.label}</option>
            ))}
          </select>
        </div>
        <button type="button" style={st.addBtn} disabled={busy} onClick={() => void addItem()}>
          {busy ? "..." : "+ Add"}
        </button>
      </div>

      {err && <div style={st.err}>{err}</div>}

      {/* Queue list */}
      {items.length === 0 ? (
        <div style={st.empty}>No scheduled topics yet.</div>
      ) : (
        <div style={{ marginTop: 10 }}>
          {items.map((it) => (
            <div key={it.id} style={st.item}>
              <span style={{ ...st.badge, color: STATUS_COLOR[it.status], borderColor: STATUS_COLOR[it.status] }}>
                {it.status}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={st.itemTopic} title={it.topic}>{it.topic}</div>
                <div style={st.itemMeta}>
                  ⏰ {fmtTime(it.scheduled_upload_time)} · {it.mode}
                  {it.error ? <span style={{ color: theme.accentRed }}> · {it.error}</span> : null}
                </div>
              </div>
              {it.status === "failed" && (
                <button type="button" style={st.smallBtn} onClick={() => void retryItem(it.id)}>
                  Retry
                </button>
              )}
              <button
                type="button"
                style={{ ...st.smallBtn, color: theme.accentRed }}
                onClick={() => void removeItem(it.id)}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const st: Record<string, React.CSSProperties> = {
  hint: { color: theme.textHint, fontSize: 11, lineHeight: 1.6, marginBottom: 12 },
  toggleRow: { display: "flex", flexWrap: "wrap", gap: 16, marginBottom: 14 },
  check: { display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: theme.textPri },
  form: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-end",
    gap: 10,
    padding: 12,
    background: "rgba(2,8,10,0.45)",
    border: `1px solid ${theme.glassBorder}`,
    borderRadius: theme.radiusSm,
  },
  label: { display: "block", color: theme.textSec, fontSize: 10, marginBottom: 4 },
  input: {
    width: "100%",
    padding: "7px 9px",
    background: theme.bgCard,
    border: `1px solid ${theme.glassBorder}`,
    color: theme.textPri,
    fontSize: 12,
    borderRadius: theme.radiusSm,
    boxSizing: "border-box",
  },
  addBtn: {
    padding: "8px 16px",
    background: theme.gradAccent,
    color: "#04181A",
    border: "1px solid rgba(0,229,199,0.45)",
    fontWeight: 700,
    fontSize: 12,
    borderRadius: theme.radiusSm,
    cursor: "pointer",
    height: 34,
  },
  err: { color: theme.accentRed, fontSize: 11, marginTop: 8 },
  empty: { color: theme.textHint, fontSize: 12, marginTop: 12, fontStyle: "italic" },
  item: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: "8px 10px",
    marginTop: 6,
    background: theme.bgCard,
    border: `1px solid ${theme.glassBorder}`,
    borderRadius: theme.radiusSm,
  },
  badge: {
    fontSize: 9,
    fontWeight: 700,
    textTransform: "uppercase",
    letterSpacing: 0.5,
    padding: "3px 7px",
    border: "1px solid",
    borderRadius: 4,
    whiteSpace: "nowrap",
  },
  itemTopic: {
    color: theme.textPri,
    fontSize: 12,
    fontWeight: 600,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  itemMeta: { color: theme.textSec, fontSize: 10, marginTop: 2 },
  smallBtn: {
    padding: "5px 9px",
    background: "transparent",
    border: `1px solid ${theme.glassBorder}`,
    color: theme.accentSec,
    fontSize: 11,
    borderRadius: theme.radiusSm,
    cursor: "pointer",
  },
};

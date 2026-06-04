import { useCallback, useEffect, useState } from "react";
import { api, setApiBaseUrl } from "./api/client";
import { theme, SystemState, stateColors } from "./theme/tokens";
import { StatusBar } from "./components/StatusBar";
import { PipelineLiveBanner, PipelineLiveState } from "./components/PipelineLiveBanner";
import { DocumentaryTab } from "./tabs/DocumentaryTab";
import { DirectUploadTab } from "./tabs/DirectUploadTab";
import { SettingsTab } from "./tabs/SettingsTab";
import { HistoryTab } from "./tabs/HistoryTab";
import { EditorTab } from "./tabs/EditorTab";

type TabId = "documentary" | "upload" | "settings" | "history" | "editor";

const TABS: { id: TabId; label: string }[] = [
  { id: "documentary", label: "🎬 DOCUMENTARY" },
  { id: "upload", label: "📤 UPLOAD" },
  { id: "settings", label: "⚙ SETTINGS" },
  { id: "history", label: "📋 HISTORY" },
  { id: "editor", label: "✂️ EDITOR" },
];

const IDLE_PIPELINE: PipelineLiveState = {
  running: false, step: 0, stepName: "", progress: 0, lastMsg: "", level: "INFO",
};

export default function App() {
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<TabId>("documentary");
  const [systemState, setSystemState] = useState<SystemState>("READY");
  const [version, setVersion] = useState("4.3.0");
  const [ttsBackend, setTtsBackend] = useState("OMNIVOICE");
  const [uploadPrefill, setUploadPrefill] = useState<{ path: string; title?: string } | null>(null);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);
  const [editorRunDir, setEditorRunDir] = useState<string | null>(null);

  // Global pipeline live state — persists across tab switches
  const [pipelineLive, setPipelineLive] = useState<PipelineLiveState>(IDLE_PIPELINE);

  useEffect(() => {
    const init = async (baseUrl: string) => {
      setApiBaseUrl(baseUrl);
      try {
        const health = await api.health();
        setVersion(health.version);
        const cfg = await api.getConfig() as { tts?: { backend?: string } };
        setTtsBackend((cfg.tts?.backend || "omnivoice").toUpperCase());
      } catch {
        /* API unavailable — UI still loads */
      }
      setReady(true);
    };

    if (window.electronAPI) {
      window.electronAPI.onApiReady(({ baseUrl }) => init(baseUrl));
    } else {
      init("");
    }
  }, []);

  const refreshBackendLabel = useCallback(async () => {
    const cfg = await api.getConfig();
    const tts = cfg as { tts?: { backend?: string } };
    setTtsBackend((tts.tts?.backend || "omnivoice").toUpperCase());
  }, []);

  const openDirectUpload = useCallback((videoPath: string, titleHint?: string) => {
    setUploadPrefill({ path: videoPath, title: titleHint });
    setTab("upload");
  }, []);

  const openInEditor = useCallback((runDir: string) => {
    setEditorRunDir(runDir);
    setTab("editor");
  }, []);

  const onPipelineDone = useCallback(() => {
    setHistoryRefreshKey((k) => k + 1);
  }, []);

  const handlePipelineStateChange = useCallback((state: PipelineLiveState) => {
    setPipelineLive(state);
  }, []);

  if (!ready) {
    return (
      <div style={styles.loading}>
        <span style={styles.brandText}>Initializing Neural Interface…</span>
      </div>
    );
  }

  return (
    <div style={styles.root}>
      <header style={styles.topBar}>
        <span style={{ fontSize: 16 }}>👻</span>
        <span style={styles.brandText}>GHOST CREATOR AI</span>
        <span className="gc-chip" style={{ fontFamily: "monospace" }}>v{version}</span>
        <div style={styles.statusWrap}>
          <span style={{ color: theme.textSec, fontFamily: "monospace", fontSize: 12, letterSpacing: 0.5 }}>
            {systemState === "READY" ? "SYSTEM READY" : systemState === "PROCESSING" ? "PROCESSING" : "SYSTEM ERROR"}
          </span>
          <span style={{ ...styles.dot, background: stateColors[systemState], boxShadow: `0 0 10px ${stateColors[systemState]}` }} />
        </div>
      </header>
      <div style={styles.accentLine} />

      <nav style={styles.tabs}>
        {TABS.map((t) => {
          const active = tab === t.id;
          const liveElsewhere = t.id === "documentary" && pipelineLive.running && !active;
          return (
            <button
              key={t.id}
              type="button"
              className={`gc-tab${active ? " is-active" : ""}`}
              style={liveElsewhere ? { boxShadow: theme.glowAccent } : undefined}
              onClick={() => setTab(t.id)}
            >
              {t.label}
              {liveElsewhere && <span style={styles.liveDot} />}
            </button>
          );
        })}
      </nav>

      {/* ── PERSISTENT PIPELINE BANNER — visible on ALL tabs ── */}
      <PipelineLiveBanner
        state={pipelineLive}
        onGoToPipeline={() => setTab("documentary")}
      />

      {/* ── TABS — all kept mounted, hidden via display:none ── */}
      <main style={styles.content}>
        {/* Documentary always mounted so pipeline & WebSocket never unmount */}
        <div style={{ display: tab === "documentary" ? "block" : "none", height: "100%" }}>
          <DocumentaryTab
            setSystemState={setSystemState}
            onPipelineDone={onPipelineDone}
            onPipelineStateChange={handlePipelineStateChange}
            onOpenEditor={openInEditor}
          />
        </div>

        {tab === "upload" && (
          <div className="gc-fade-in" style={styles.tabPane}>
            <DirectUploadTab prefill={uploadPrefill} onPrefillConsumed={() => setUploadPrefill(null)} />
          </div>
        )}
        {tab === "settings" && (
          <div className="gc-fade-in" style={styles.tabPane}>
            <SettingsTab onBackendChange={refreshBackendLabel} />
          </div>
        )}
        {tab === "history" && (
          <div className="gc-fade-in" style={styles.tabPane}>
            <HistoryTab
              refreshKey={historyRefreshKey}
              onOpenUpload={openDirectUpload}
              onOpenEditor={openInEditor}
            />
          </div>
        )}
        {tab === "editor" && (
          <div className="gc-fade-in" style={styles.tabPane}>
            <EditorTab
              runDir={editorRunDir}
              onClearRunDir={() => setEditorRunDir(null)}
            />
          </div>
        )}
      </main>

      <StatusBar ttsBackend={ttsBackend} />
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: { display: "flex", flexDirection: "column", height: "100%", background: "transparent" },
  loading: { display: "flex", alignItems: "center", justifyContent: "center", height: "100%" },
  topBar: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    padding: "11px 20px",
    background: theme.glassBg,
    backdropFilter: "blur(14px)",
    WebkitBackdropFilter: "blur(14px)",
    borderBottom: `1px solid ${theme.glassBorder}`,
  },
  brandText: {
    fontWeight: 800,
    fontSize: 16,
    letterSpacing: 1,
    backgroundImage: theme.gradAccent,
    WebkitBackgroundClip: "text",
    backgroundClip: "text",
    WebkitTextFillColor: "transparent",
    color: "transparent",
  },
  statusWrap: { marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 },
  dot: { width: 10, height: 10, borderRadius: "50%", display: "inline-block" },
  accentLine: { height: 2, background: theme.gradAccent },
  tabs: {
    display: "flex",
    gap: 6,
    padding: "10px 15px 0",
    background: "transparent",
  },
  liveDot: {
    position: "absolute",
    top: 6,
    right: 4,
    width: 6,
    height: 6,
    borderRadius: "50%",
    background: theme.accentSec,
    boxShadow: `0 0 6px ${theme.accentSec}`,
    animation: "dotPulse 1s ease-in-out infinite",
  },
  content: { flex: 1, overflow: "hidden", padding: "0 15px 5px" },
  tabPane: { height: "100%" },
};

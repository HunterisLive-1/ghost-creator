import { useEffect, useRef } from "react";
import { theme } from "../theme/tokens";

export interface PipelineLiveState {
  running: boolean;
  step: number;           // 1-6, 0 = idle
  stepName: string;
  progress: number;       // 0..1
  lastMsg: string;
  level: string;          // INFO | SUCCESS | ERROR | WARNING
}

interface Props {
  state: PipelineLiveState;
  onGoToPipeline: () => void;
}

const STEP_ICONS = ["🔍", "📝", "🎙", "🎬", "⚙️", "📤"];

const levelColor: Record<string, string> = {
  ERROR: theme.accentRed,
  SUCCESS: theme.accentGrn,
  WARNING: theme.accentWarn,
  INFO: theme.textSec,
};

export function PipelineLiveBanner({ state, onGoToPipeline }: Props) {
  const { running, step, stepName, progress, lastMsg, level } = state;
  const tickRef = useRef<number>(0);

  // Pulse animation tick
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => { tickRef.current++; }, 500);
    return () => clearInterval(id);
  }, [running]);

  if (!running) return null;

  const pct = Math.round(progress * 100);
  const icon = step >= 1 && step <= 6 ? STEP_ICONS[step - 1] : "⚡";
  const msgColor = levelColor[level] || levelColor.INFO;

  return (
    <div style={styles.wrap}>
      {/* Animated left accent */}
      <div style={styles.accent} />

      {/* Step badge */}
      <div style={styles.stepBadge}>
        <span style={styles.stepIcon}>{icon}</span>
        <div style={styles.stepText}>
          <span style={styles.stepNum}>STEP {step}/6</span>
          <span style={styles.stepName}>{stepName.toUpperCase()}</span>
        </div>
      </div>

      {/* Divider */}
      <div style={styles.divider} />

      {/* Progress section */}
      <div style={styles.progressWrap}>
        <div style={styles.progressBar}>
          <div style={{ ...styles.progressFill, width: `${pct}%` }} />
          {/* Moving shimmer */}
          <div style={styles.shimmer} />
        </div>
        <span style={styles.pct}>{pct}%</span>
      </div>

      {/* Divider */}
      <div style={styles.divider} />

      {/* Last log message */}
      <div style={styles.logWrap}>
        <span style={styles.logDot}>●</span>
        <span style={{ ...styles.logMsg, color: msgColor }}>
          {lastMsg ? (lastMsg.length > 60 ? lastMsg.slice(0, 60) + "…" : lastMsg) : "Pipeline running…"}
        </span>
      </div>

      {/* Go to pipeline button */}
      <button type="button" style={styles.goBtn} onClick={onGoToPipeline}>
        🎬 VIEW PIPELINE →
      </button>

      {/* Spinner */}
      <div style={styles.spinner} />
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    padding: "6px 16px",
    background: theme.glassBg,
    backdropFilter: "blur(14px)",
    WebkitBackdropFilter: "blur(14px)",
    borderBottom: `1px solid ${theme.glassBorder}`,
    borderTop: "1px solid rgba(0,229,199,0.10)",
    position: "relative",
    overflow: "hidden",
    minHeight: 36,
  },
  accent: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: 3,
    background: theme.gradAccent,
    boxShadow: `0 0 10px ${theme.accentSec}`,
  },
  stepBadge: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 110,
    paddingLeft: 8,
  },
  stepIcon: { fontSize: 16 },
  stepText: {
    display: "flex",
    flexDirection: "column",
    gap: 0,
  },
  stepNum: {
    fontSize: 9,
    color: theme.accentSec,
    fontFamily: "monospace",
    letterSpacing: 1,
    fontWeight: 700,
  },
  stepName: {
    fontSize: 11,
    color: theme.textPri,
    fontFamily: "monospace",
    fontWeight: 700,
    letterSpacing: 0.5,
  },
  divider: {
    width: 1,
    height: 24,
    background: theme.glassBorder,
    flexShrink: 0,
  },
  progressWrap: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 140,
  },
  progressBar: {
    flex: 1,
    height: 6,
    background: "rgba(0,229,199,0.10)",
    borderRadius: 3,
    overflow: "hidden",
    position: "relative",
    border: `1px solid ${theme.glassBorder}`,
  },
  progressFill: {
    height: "100%",
    background: theme.gradAccent,
    backgroundSize: "180% 180%",
    borderRadius: 3,
    transition: "width 0.6s ease",
    boxShadow: `0 0 8px ${theme.accentSec}`,
    animation: "gcGradientShift 2.4s ease infinite",
  },
  shimmer: {
    position: "absolute",
    top: 0,
    width: 30,
    height: "100%",
    background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.35), transparent)",
    animation: "gcShimmer 1.6s ease-in-out infinite",
  },
  pct: {
    fontSize: 11,
    color: theme.accentSec,
    fontFamily: "monospace",
    fontWeight: 700,
    minWidth: 30,
  },
  logWrap: {
    display: "flex",
    alignItems: "center",
    gap: 5,
    flex: 1,
    overflow: "hidden",
  },
  logDot: {
    fontSize: 8,
    color: theme.accentSec,
    animation: "dotPulse 1s ease-in-out infinite",
    flexShrink: 0,
  },
  logMsg: {
    fontSize: 11,
    fontFamily: "monospace",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  goBtn: {
    padding: "5px 12px",
    background: "rgba(0,229,199,0.12)",
    border: `1px solid ${theme.glassBorder}`,
    color: theme.textPri,
    fontSize: 10,
    fontWeight: 700,
    fontFamily: "monospace",
    borderRadius: theme.radiusSm,
    cursor: "pointer",
    whiteSpace: "nowrap",
    letterSpacing: 0.5,
    flexShrink: 0,
    transition: "all 0.2s",
  },
  spinner: {
    width: 14,
    height: 14,
    border: "2px solid rgba(0,229,199,0.2)",
    borderTop: `2px solid ${theme.accentSec}`,
    borderRadius: "50%",
    animation: "spin 0.8s linear infinite",
    flexShrink: 0,
  },
};

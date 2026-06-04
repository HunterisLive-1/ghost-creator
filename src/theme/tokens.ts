export const theme = {
  // ── Base surfaces (Cyber Teal) ────────────────────────────────
  bgMain: "#04090D",
  bgSec: "#0A1418",
  bgCard: "#0E1B20",
  border: "#163038",

  // ── Accents ───────────────────────────────────────────────────
  accentPri: "#14B8A6",
  accentSec: "#00E5C7",
  accentGlow: "#3B82F6",
  accentRed: "#FF5C6C",
  accentWarn: "#F5B544",
  accentGrn: "#22D39B",

  // ── Text ──────────────────────────────────────────────────────
  textPri: "#ECFEFF",
  textSec: "#8FB6BD",
  textHint: "#4E7178",

  // ── Glassmorphism ─────────────────────────────────────────────
  glassBg: "rgba(14, 27, 32, 0.55)",
  glassBgStrong: "rgba(10, 20, 24, 0.78)",
  glassBorder: "rgba(0, 229, 199, 0.18)",
  blur: "14px",

  // ── Neumorphism (dark: deep drop + teal-tinted highlight) ─────
  neuRaised: "6px 6px 14px rgba(0,0,0,0.55), -5px -5px 12px rgba(45,90,98,0.12)",
  neuRaisedSm: "4px 4px 9px rgba(0,0,0,0.5), -3px -3px 8px rgba(45,90,98,0.10)",
  neuInset: "inset 4px 4px 10px rgba(0,0,0,0.6), inset -3px -3px 8px rgba(45,90,98,0.10)",

  // ── Glow / gradients ──────────────────────────────────────────
  glowAccent: "0 0 0 1px rgba(0,229,199,0.25), 0 0 18px rgba(0,229,199,0.25)",
  gradAccent: "linear-gradient(135deg, #14B8A6 0%, #00E5C7 55%, #3B82F6 130%)",

  // ── Geometry ──────────────────────────────────────────────────
  radius: 12,
  radiusSm: 8,
} as const;

export type SystemState = "READY" | "PROCESSING" | "ERROR";

export const stateColors: Record<SystemState, string> = {
  READY: theme.accentSec,
  PROCESSING: theme.accentWarn,
  ERROR: theme.accentRed,
};

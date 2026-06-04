import type { CSSProperties } from "react";
import { theme } from "./tokens";

/**
 * Shared style primitives for the glass + neumorphism design system.
 *
 * Visual/interaction styling (hover, active, focus, blur) lives in the global
 * `gc-*` CSS classes (see globalStyles.ts). These objects cover layout/spacing
 * and any values that classes can't express inline. Prefer pairing a `gc-*`
 * className with these for structure.
 */

export const glassCard: CSSProperties = {
  padding: 16,
  marginBottom: 14,
};

export const sectionCard: CSSProperties = {
  padding: 14,
  marginBottom: 12,
};

export const labelStyle: CSSProperties = {
  display: "block",
  color: theme.textSec,
  fontSize: 11,
  fontWeight: 600,
  letterSpacing: 0.5,
  textTransform: "uppercase",
  marginBottom: 6,
};

export const hintStyle: CSSProperties = {
  fontSize: 11,
  color: theme.textHint,
};

export const terminalStyle: CSSProperties = {
  padding: 12,
  height: 170,
  overflow: "auto",
  marginTop: 8,
  fontSize: 11.5,
  lineHeight: 1.55,
};

export const modalCard: CSSProperties = {
  padding: 24,
  width: 780,
  maxWidth: "95vw",
  maxHeight: "90vh",
  overflow: "auto",
};

export const chip: CSSProperties = {};

export type BtnVariant = "primary" | "danger" | "warn" | "ghost" | "neu";

/** Returns the className string for a button variant (+ optional small size). */
export function btnClass(variant: BtnVariant = "neu", small = false): string {
  const v = variant === "neu" ? "" : ` gc-btn--${variant}`;
  const s = small ? " gc-btn--sm" : "";
  return `gc-btn${v}${s}`;
}

/** Log-line color by level, shared by every terminal/log panel. */
export function logColor(level: string): string {
  const l = (level || "").toUpperCase();
  if (l.includes("ERROR")) return theme.accentRed;
  if (l.includes("SUCCESS")) return theme.accentGrn;
  if (l.includes("WARN")) return theme.accentWarn;
  return theme.textSec;
}

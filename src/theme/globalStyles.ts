import { theme } from "./tokens";

export const globalStyles = `
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  html, body, #root { height: 100%; width: 100%; overflow: hidden; }

  body {
    font-family: "Segoe UI Variable Display", "Segoe UI", Inter, system-ui, sans-serif;
    color: ${theme.textPri};
    -webkit-font-smoothing: antialiased;
    color-scheme: dark;
    /* Base color + static radial depth orbs so frosted glass has something to refract */
    background-color: ${theme.bgMain};
    background-image:
      radial-gradient(900px 600px at 12% -8%, rgba(20,184,166,0.16), transparent 60%),
      radial-gradient(800px 600px at 100% 0%, rgba(59,130,246,0.14), transparent 55%),
      radial-gradient(700px 700px at 50% 120%, rgba(0,229,199,0.10), transparent 60%);
    background-attachment: fixed;
  }

  button { cursor: pointer; font-family: inherit; }

  ::selection { background: rgba(0,229,199,0.30); color: ${theme.textPri}; }

  /* ── Form controls (global → upgrades every input app-wide) ──────────── */
  input, textarea, select {
    font-family: "Cascadia Code", "JetBrains Mono", Consolas, monospace;
    background: ${theme.glassBg};
    color: ${theme.textPri};
    border: 1px solid ${theme.glassBorder};
    border-radius: ${theme.radiusSm}px;
    padding: 9px 11px;
    box-shadow: ${theme.neuInset};
    transition: border-color .18s ease, box-shadow .18s ease, background .18s ease;
  }
  input:focus, textarea:focus, select:focus {
    outline: none;
    border-color: ${theme.accentSec};
    box-shadow: ${theme.neuInset}, 0 0 0 3px rgba(0,229,199,0.16);
  }
  input::placeholder, textarea::placeholder { color: ${theme.textHint}; }
  select option, optgroup { background: ${theme.bgSec}; color: ${theme.textPri}; }
  input[type="checkbox"], input[type="radio"] { accent-color: ${theme.accentSec}; box-shadow: none; }
  input[type="range"] { accent-color: ${theme.accentSec}; box-shadow: none; background: transparent; border: none; padding: 0; }

  /* ── Scrollbars ─────────────────────────────────────────────────────── */
  ::-webkit-scrollbar { width: 10px; height: 10px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: linear-gradient(${theme.accentPri}, ${theme.accentGlow});
    border-radius: 8px;
    border: 2px solid ${theme.bgMain};
  }
  ::-webkit-scrollbar-thumb:hover { background: linear-gradient(${theme.accentSec}, ${theme.accentGlow}); }

  /* ── Glass surfaces ─────────────────────────────────────────────────── */
  .gc-glass {
    background: ${theme.glassBg};
    -webkit-backdrop-filter: blur(${theme.blur});
    backdrop-filter: blur(${theme.blur});
    border: 1px solid ${theme.glassBorder};
    border-radius: ${theme.radius}px;
  }
  .gc-card {
    background: ${theme.glassBg};
    -webkit-backdrop-filter: blur(${theme.blur});
    backdrop-filter: blur(${theme.blur});
    border: 1px solid ${theme.glassBorder};
    border-radius: ${theme.radius}px;
    box-shadow: 0 8px 28px rgba(0,0,0,0.40);
    transition: transform .22s cubic-bezier(.22,1,.36,1), box-shadow .22s ease, border-color .22s ease;
  }
  .gc-card.gc-hover:hover {
    transform: translateY(-3px);
    border-color: rgba(0,229,199,0.40);
    box-shadow: 0 14px 38px rgba(0,0,0,0.50), ${theme.glowAccent};
  }

  /* ── Buttons (neumorph base) ────────────────────────────────────────── */
  .gc-btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 8px;
    font-family: inherit; font-weight: 700; letter-spacing: .4px;
    color: ${theme.textPri};
    background: ${theme.bgCard};
    border: 1px solid ${theme.glassBorder};
    border-radius: ${theme.radiusSm}px;
    padding: 10px 18px;
    box-shadow: ${theme.neuRaisedSm};
    transition: transform .15s ease, box-shadow .18s ease, filter .18s ease, background .18s ease, opacity .18s ease;
  }
  .gc-btn:hover { transform: translateY(-2px); box-shadow: ${theme.neuRaised}, ${theme.glowAccent}; }
  .gc-btn:active { transform: translateY(0); box-shadow: ${theme.neuInset}; }
  .gc-btn:disabled { opacity: .45; cursor: not-allowed; transform: none; box-shadow: ${theme.neuRaisedSm}; }

  .gc-btn--primary {
    background: ${theme.gradAccent};
    background-size: 180% 180%;
    border: 1px solid rgba(0,229,199,0.45);
    color: #04181A;
    text-shadow: 0 1px 0 rgba(255,255,255,0.18);
  }
  .gc-btn--primary:hover { animation: gcGradientShift 2.4s ease infinite; box-shadow: ${theme.neuRaised}, 0 0 24px rgba(0,229,199,0.45); }

  .gc-btn--danger { color: ${theme.accentRed}; border-color: rgba(255,92,108,0.45); background: rgba(255,92,108,0.10); }
  .gc-btn--danger:hover { box-shadow: ${theme.neuRaised}, 0 0 18px rgba(255,92,108,0.35); }
  .gc-btn--warn { color: ${theme.accentWarn}; border-color: rgba(245,181,68,0.45); background: rgba(245,181,68,0.12); }
  .gc-btn--warn:hover { box-shadow: ${theme.neuRaised}, 0 0 18px rgba(245,181,68,0.32); }
  .gc-btn--ghost { background: transparent; box-shadow: none; border-color: ${theme.border}; font-weight: 600; }
  .gc-btn--ghost:hover { background: rgba(0,229,199,0.06); box-shadow: ${theme.glowAccent}; }
  .gc-btn--sm { padding: 6px 12px; font-size: 11px; font-weight: 600; }

  /* ── Tabs ───────────────────────────────────────────────────────────── */
  .gc-tab {
    position: relative;
    background: transparent; border: none;
    color: ${theme.textSec};
    padding: 9px 16px; border-radius: ${theme.radiusSm}px ${theme.radiusSm}px 0 0;
    font-weight: 600; letter-spacing: .4px;
    transition: color .18s ease, background .18s ease, box-shadow .18s ease;
  }
  .gc-tab:hover { color: ${theme.textPri}; background: rgba(0,229,199,0.05); }
  .gc-tab.is-active {
    color: ${theme.textPri};
    background: ${theme.glassBg};
    -webkit-backdrop-filter: blur(${theme.blur}); backdrop-filter: blur(${theme.blur});
    box-shadow: ${theme.neuRaisedSm};
  }
  .gc-tab.is-active::after {
    content: ""; position: absolute; left: 12%; right: 12%; bottom: 0; height: 2px;
    background: ${theme.gradAccent};
    box-shadow: 0 0 10px rgba(0,229,199,0.6);
    border-radius: 2px;
  }

  /* ── Modal ──────────────────────────────────────────────────────────── */
  .gc-modal-overlay {
    position: fixed; inset: 0; z-index: 10000;
    display: flex; align-items: center; justify-content: center;
    background: rgba(2,6,8,0.66);
    -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);
    animation: gcFadeIn .18s ease both;
  }
  .gc-modal {
    background: ${theme.glassBgStrong};
    -webkit-backdrop-filter: blur(20px); backdrop-filter: blur(20px);
    border: 1px solid ${theme.glassBorder};
    border-radius: ${theme.radius}px;
    box-shadow: 0 24px 70px rgba(0,0,0,0.6), ${theme.glowAccent};
    animation: gcFadeInUp .26s cubic-bezier(.22,1,.36,1) both;
  }

  /* ── Terminal / log panel ───────────────────────────────────────────── */
  .gc-terminal {
    background: rgba(2,8,10,0.6);
    -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px);
    border: 1px solid ${theme.glassBorder};
    border-radius: ${theme.radiusSm}px;
    font-family: "Cascadia Code", "JetBrains Mono", Consolas, monospace;
    box-shadow: ${theme.neuInset};
  }

  /* ── Chip / badge ───────────────────────────────────────────────────── */
  .gc-chip {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 3px 10px; border-radius: 999px;
    background: rgba(0,229,199,0.10);
    border: 1px solid ${theme.glassBorder};
    color: ${theme.accentSec};
    font-size: 11px; font-weight: 600; letter-spacing: .4px;
  }

  /* ── Motion utilities ───────────────────────────────────────────────── */
  .gc-fade-in { animation: gcFadeIn .3s ease both; }
  .gc-fade-up { animation: gcFadeInUp .34s cubic-bezier(.22,1,.36,1) both; }

  /* ── Keyframes ──────────────────────────────────────────────────────── */
  @keyframes spin { to { transform: rotate(360deg); } }
  @keyframes gcFadeIn { from { opacity: 0; } to { opacity: 1; } }
  @keyframes gcFadeInUp { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
  @keyframes gcGlowPulse { 0%,100% { box-shadow: 0 0 0 1px rgba(0,229,199,0.18), 0 0 10px rgba(0,229,199,0.18); } 50% { box-shadow: 0 0 0 1px rgba(0,229,199,0.40), 0 0 22px rgba(0,229,199,0.40); } }
  @keyframes gcGradientShift { 0% { background-position: 0% 50%; } 50% { background-position: 100% 50%; } 100% { background-position: 0% 50%; } }
  @keyframes gcShimmer { 0% { transform: translateX(-120%); } 100% { transform: translateX(220%); } }
  @keyframes dotPulse { 0%,100% { opacity: .4; } 50% { opacity: 1; } }

  /* ── Respect reduced motion ─────────────────────────────────────────── */
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation-duration: .001ms !important; animation-iteration-count: 1 !important; transition-duration: .001ms !important; }
  }
`;

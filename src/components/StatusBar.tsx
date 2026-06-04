import { theme } from "../theme/tokens";

interface Props {
  ttsBackend: string;
}

export function StatusBar({ ttsBackend }: Props) {
  return (
    <footer
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        height: 30,
        padding: "0 20px",
        background: theme.glassBg,
        backdropFilter: "blur(14px)",
        WebkitBackdropFilter: "blur(14px)",
        borderTop: `1px solid ${theme.glassBorder}`,
        fontSize: 11,
        fontFamily: "monospace",
        letterSpacing: 0.5,
      }}
    >
      <span style={{ color: theme.textSec }}>NEURAL CORE: HunterIsLive</span>
      <span style={{ color: theme.accentSec }}>AUDIO_SUBROUTINE: [{ttsBackend}]</span>
    </footer>
  );
}

import { useState } from "react";
import { createPortal } from "react-dom";
import { ScriptReviewData } from "../api/client";
import { theme } from "../theme/tokens";

interface Props {
  data: ScriptReviewData;
  mode?: string;
  onApprove: (data: ScriptReviewData) => void;
  onRegenerate: () => void;
  onCancel: () => void;
}

export function ScriptReviewModal({ data, mode, onApprove, onRegenerate, onCancel }: Props) {
  const [title, setTitle] = useState(data?.title || "");
  const [voiceover, setVoiceover] = useState(data?.voiceover || "");
  const [prompts, setPrompts] = useState<string[]>(data?.image_prompts ? [...data.image_prompts] : []);

  const wordCount = (voiceover || "").trim().split(/\s+/).filter(Boolean).length;

  return createPortal(
    <div className="gc-modal-overlay">
      <div className="gc-modal" style={styles.modal}>
        <h2 style={styles.title}>📝 Script Review — Step 2 of 6</h2>
        <p style={{ color: theme.textHint, fontSize: 12, marginBottom: 12 }}>
          Review and edit the script before voice synthesis begins.
        </p>
        {mode === "custom_script" && (
          <div style={{
            marginBottom: 12,
            padding: 10,
            background: "rgba(0, 229, 199, 0.06)",
            border: `1px dashed ${theme.glassBorder}`,
            borderRadius: theme.radiusSm,
            fontSize: 11,
            color: theme.textSec,
          }}>
            📝 <strong>Yeh tumhara polished script hai.</strong> AI ne sirf delivery improve ki hai, original meaning preserve raha hai.
          </div>
        )}

        <label style={styles.label}>Title</label>
        <input value={title} onChange={(e) => setTitle(e.target.value)} style={{ width: "100%", marginBottom: 12 }} />

        <label style={styles.label}>Voiceover ({wordCount} words)</label>
        <textarea
          value={voiceover}
          onChange={(e) => setVoiceover(e.target.value)}
          rows={8}
          style={{ width: "100%", marginBottom: 12, resize: "vertical" }}
        />

        <label style={styles.label}>Image prompts ({prompts.length})</label>
        <div style={{ maxHeight: 200, overflow: "auto", marginBottom: 16 }}>
          {prompts.map((p, i) => (
            <textarea
              key={i}
              value={p}
              onChange={(e) => {
                const next = [...prompts];
                next[i] = e.target.value;
                setPrompts(next);
              }}
              rows={2}
              style={{ width: "100%", marginBottom: 6, fontSize: 11 }}
            />
          ))}
        </div>

        <div style={styles.btnRow}>
          <button type="button" className="gc-btn gc-btn--ghost" onClick={onCancel}>Cancel</button>
          <button type="button" className="gc-btn gc-btn--warn" onClick={onRegenerate}>🔄 Regenerate</button>
          <button
            type="button"
            className="gc-btn gc-btn--primary"
            onClick={() => onApprove({ title, voiceover, image_prompts: prompts })}
          >
            ✅ Approve &amp; Continue
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

const styles: Record<string, React.CSSProperties> = {
  modal: {
    padding: 24,
    width: 780,
    maxWidth: "95vw",
    maxHeight: "90vh",
    overflow: "auto",
  },
  title: {
    fontSize: 18,
    fontWeight: 800,
    marginBottom: 4,
    backgroundImage: theme.gradAccent,
    WebkitBackgroundClip: "text",
    backgroundClip: "text",
    WebkitTextFillColor: "transparent",
    color: "transparent",
  },
  label: { display: "block", color: theme.textSec, fontSize: 11, marginBottom: 4, fontWeight: 600 },
  btnRow: { display: "flex", gap: 8, justifyContent: "flex-end" },
};

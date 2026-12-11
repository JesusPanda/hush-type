import type { CSSProperties, MouseEventHandler } from "react";
import { Check, X } from "lucide-react";
import type { RecordingState } from "../types";

/** Seven strokes, mirrored around the centre one. */
export const BAR_COUNT = 7;
const CENTER = (BAR_COUNT - 1) / 2;
/** The resting silhouette: tallest in the middle, falling off evenly to both sides. */
const REST = Array.from({ length: BAR_COUNT }, (_, index) => 0.86 - Math.abs(index - CENTER) * 0.18);

interface CapsuleProps {
  state: RecordingState;
  color?: string;
  title?: string;
  /** Live microphone levels (0.16–1), already symmetric. Without them the strokes breathe on their own while recording. */
  levels?: number[];
  onCancel?: () => void;
  onMouseDown?: MouseEventHandler<HTMLDivElement>;
  /** Static copy for the settings gallery: not focusable, no cancel action. */
  preview?: boolean;
  /** Custom placement: the pill can be dragged around the screen. */
  draggable?: boolean;
}

const clampLevel = (value: number) => Math.max(0.16, Math.min(1, Number.isFinite(value) ? value : 0.16));

/**
 * The floating pill. While you talk its seven strokes stand up as a mirrored waveform in the
 * mode's pigment; while the model works they lie down into centred lines of text with a
 * caret; when the text lands a check takes their place. Speech, then data, then words.
 */
export function Capsule({ state, color, title, levels, onCancel, onMouseDown, preview, draggable }: CapsuleProps) {
  // Levels normally arrive as exactly seven values; anything else is resampled to fit.
  const sampled = levels?.length
    ? levels.length === BAR_COUNT
      ? levels.map(clampLevel)
      : Array.from({ length: BAR_COUNT }, (_, index) => clampLevel(levels[Math.floor(((index + 0.5) / BAR_COUNT) * levels.length)] ?? 0))
    : undefined;
  return (
    <div
      className={`capsule is-${state} ${sampled ? "is-live" : ""} ${preview ? "is-preview" : ""} ${draggable ? "is-draggable" : ""}`}
      style={color ? ({ "--pig": color } as CSSProperties) : undefined}
      onMouseDown={onMouseDown}
      title={title}
    >
      <span className="capsule-glyph" aria-hidden="true">
        {REST.map((rest, index) => (
          <i
            key={index}
            style={{
              "--n": index,
              "--d": Math.abs(index - CENTER),
              "--rest": rest,
              ...(sampled ? { "--lvl": sampled[index] } : {}),
            } as CSSProperties}
          />
        ))}
        <b className="capsule-mark">
          {state === "success" && <Check size={13} strokeWidth={3} />}
          {state === "error" && "!"}
        </b>
      </span>
      <button
        type="button"
        className="capsule-cancel"
        onClick={onCancel}
        tabIndex={preview ? -1 : undefined}
        title="Cancel and discard"
        aria-label="Cancel and discard"
      >
        <X size={11} strokeWidth={2.6} />
      </button>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Hand, Monitor, MousePointer2, Play, RefreshCw, Star, SquareMousePointer } from "lucide-react";
import { listMonitors, previewOverlay } from "../lib/bridge";
import { OVERLAY_PLACEMENTS, type MonitorOption, type OverlayPlacement } from "../types";
import { errorText } from "../ui/format";

type Anchor = Exclude<OverlayPlacement, "custom">;
const ANCHORS = OVERLAY_PLACEMENTS.filter((item): item is { id: Anchor; label: string; shortLabel: string } => item.id !== "custom");
const CUSTOM = OVERLAY_PLACEMENTS.find((item) => item.id === "custom")!;

const ANCHOR_PHRASE: Record<Anchor, string> = {
  "top-left": "in the top-left corner",
  "top-center": "centered along the top edge",
  "top-right": "in the top-right corner",
  center: "in the middle",
  "bottom-left": "in the bottom-left corner",
  "bottom-center": "centered along the bottom edge",
  "bottom-right": "in the bottom-right corner",
};

/** "Display 1 (Primary) · 1920×1080" → "Display 1". The size is shown on its own line. */
const displayName = (monitor: MonitorOption) => monitor.name.split(" · ")[0].replace(/\s*\(Primary\)$/, "");

const FOLLOW_OPTIONS: Array<{ id: string; label: string; description: string; icon: typeof Monitor }> = [
  { id: "active", label: "Active screen", description: "Follows the window you're typing in", icon: SquareMousePointer },
  { id: "cursor", label: "Cursor screen", description: "Follows the mouse pointer", icon: MousePointer2 },
  { id: "primary", label: "Primary display", description: "Always the main display", icon: Star },
];

interface OverlayPlacementProps {
  placement: OverlayPlacement;
  monitor: string;
  /** Saved spot of a dragged pop-up, in physical screen pixels. */
  position?: { x: number; y: number };
  color: string;
  profileName: string;
  disabled?: boolean;
  onPlacement: (placement: OverlayPlacement) => void;
  onMonitor: (monitor: string) => void;
}

/**
 * Where the floating pill appears: a miniature of your screen with every anchor you can
 * click (the centre included), a drag-anywhere option, the display it follows, and a button
 * that shows the real pill there for a moment.
 */
export function OverlayPlacementControl({ placement, monitor, position, color, profileName, disabled, onPlacement, onMonitor }: OverlayPlacementProps) {
  const [monitors, setMonitors] = useState<MonitorOption[]>([]);
  const [monitorsState, setMonitorsState] = useState<"loading" | "ready" | "error">("loading");
  const [monitorsError, setMonitorsError] = useState("");
  const [previewState, setPreviewState] = useState<"idle" | "showing" | "error">("idle");
  const [previewError, setPreviewError] = useState("");
  const previewTimer = useRef<number | null>(null);

  const refreshMonitors = useCallback(async () => {
    setMonitorsState("loading"); setMonitorsError("");
    try { setMonitors(await listMonitors()); setMonitorsState("ready"); }
    catch (cause) { setMonitorsError(errorText(cause)); setMonitorsState("error"); }
  }, []);

  useEffect(() => { void refreshMonitors(); }, [refreshMonitors]);
  useEffect(() => () => { if (previewTimer.current) window.clearTimeout(previewTimer.current); }, []);

  const showPreview = async () => {
    if (previewTimer.current) window.clearTimeout(previewTimer.current);
    setPreviewState("showing"); setPreviewError("");
    try {
      await previewOverlay({ placement, monitor, color, profileName });
      // The backend hides the preview after about 2.2 s.
      previewTimer.current = window.setTimeout(() => setPreviewState("idle"), 2200);
    } catch (cause) {
      setPreviewError(errorText(cause)); setPreviewState("error");
    }
  };

  const specific = monitors.find((item) => item.id === monitor);
  const primary = monitors.find((item) => item.isPrimary) ?? monitors[0];
  const reference = specific ?? primary;
  const ratio = reference ? Math.max(4 / 3, Math.min(21 / 9, reference.width / Math.max(1, reference.height))) : 16 / 10;
  const isFollow = monitor === "active" || monitor === "cursor";
  const missing = !FOLLOW_OPTIONS.some((item) => item.id === monitor) && !specific && monitorsState === "ready";

  // Where a dragged pill sits, relative to the display it was left on.
  const host = position ? monitors.find((item) => position.x >= item.x && position.x < item.x + item.width && position.y >= item.y && position.y < item.y + item.height) : undefined;
  const customSpot = position && host
    ? { left: `${Math.min(92, Math.max(8, ((position.x - host.x) / host.width) * 100))}%`, top: `${Math.min(90, Math.max(10, ((position.y - host.y) / host.height) * 100))}%` }
    : { left: "50%", top: "86%" };

  const where = placement === "custom"
    ? "Drag the pill while it's showing, during a dictation or a preview. It stays where you leave it."
    : `The pill appears ${ANCHOR_PHRASE[placement]} of ${monitor === "active" ? "the screen you're typing on" : monitor === "cursor" ? "the screen under your pointer" : monitor === "primary" ? "your primary display" : specific ? displayName(specific) : "the saved display"}.`;

  // A rough map of how the displays are arranged, scaled to fit.
  const bounds = monitors.reduce(
    (box, item) => ({ minX: Math.min(box.minX, item.x), minY: Math.min(box.minY, item.y), maxX: Math.max(box.maxX, item.x + item.width), maxY: Math.max(box.maxY, item.y + item.height) }),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
  );
  const spanX = Math.max(1, bounds.maxX - bounds.minX);
  const spanY = Math.max(1, bounds.maxY - bounds.minY);

  return (
    <div className={`placement ${disabled ? "is-disabled" : ""}`} style={{ "--pig": color } as CSSProperties} aria-disabled={disabled}>
      <div className="placement-screen-col">
        <div className="screen" style={{ aspectRatio: `${ratio}` }}>
          <div className="screen-glass" role="radiogroup" aria-label="Pop-up position">
            {ANCHORS.map((anchor) => (
              <button
                type="button"
                role="radio"
                key={anchor.id}
                className={`anchor at-${anchor.id} ${placement === anchor.id ? "is-on" : ""}`}
                aria-checked={placement === anchor.id}
                aria-label={anchor.label}
                title={anchor.label}
                disabled={disabled}
                onClick={() => onPlacement(anchor.id)}
              >
                <span className="mini-pill" aria-hidden="true"><i /><i /><i /></span>
                {anchor.id === "center" && <span className="anchor-note">Center</span>}
              </button>
            ))}
            {placement === "custom" && <span className="mini-pill is-custom" style={customSpot} aria-hidden="true"><i /><i /><i /></span>}
          </div>
        </div>
        <div className="placement-actions">
          <button
            type="button"
            aria-pressed={placement === "custom"}
            className={`btn ${placement === "custom" ? "is-down" : ""}`}
            disabled={disabled}
            onClick={() => onPlacement("custom")}
            title={CUSTOM.label}
          >
            <Hand size={14} /> Drag to place
          </button>
          <button type="button" className="btn primary" disabled={disabled || previewState === "showing"} onClick={() => void showPreview()}>
            <Play size={13} fill="currentColor" strokeWidth={0} /> {previewState === "showing" ? "Showing on screen…" : "Preview on screen"}
          </button>
        </div>
        <p className={`field-hint ${previewState === "error" ? "warn" : ""}`} role="status">{previewState === "error" ? previewError || "Couldn't show the preview." : where}</p>
      </div>

      <div className="placement-display-col">
        <div className="display-head">
          <span className="field-label">Screen</span>
          <button type="button" className="text-btn" onClick={() => void refreshMonitors()} disabled={monitorsState === "loading"}>
            <RefreshCw size={12} className={monitorsState === "loading" ? "spinning" : ""} /> Refresh displays
          </button>
        </div>
        {monitors.length > 1 && (
          <div className="display-map" style={{ width: `min(100%, ${Math.round(84 * Math.max(1.2, Math.min(4, spanX / spanY)))}px)` }} aria-hidden="true">
            {monitors.map((item, index) => {
              const targeted = specific ? specific.id === item.id : monitor === "primary" ? item === primary : false;
              return (
                <span
                  key={item.id}
                  className={`display-tile ${targeted ? "is-target" : ""} ${isFollow ? "is-follow" : ""}`}
                  style={{
                    left: `${((item.x - bounds.minX) / spanX) * 100}%`,
                    top: `${((item.y - bounds.minY) / spanY) * 100}%`,
                    width: `${(item.width / spanX) * 100}%`,
                    height: `${(item.height / spanY) * 100}%`,
                  }}
                >
                  {index + 1}
                </span>
              );
            })}
          </div>
        )}
        <div className="display-options" role="radiogroup" aria-label="Screen for the pop-up">
          {FOLLOW_OPTIONS.map((option) => {
            const Icon = option.icon;
            return (
              <button type="button" role="radio" key={option.id} aria-checked={monitor === option.id} className={`display-option ${monitor === option.id ? "is-on" : ""}`} disabled={disabled} onClick={() => onMonitor(option.id)}>
                <Icon size={14} strokeWidth={2} />
                <span><strong>{option.label}</strong><small>{option.id === "primary" && primary ? `${option.description}, now ${displayName(primary)}` : option.description}</small></span>
              </button>
            );
          })}
          {monitors.map((item, index) => (
            <button type="button" role="radio" key={item.id} aria-checked={monitor === item.id} className={`display-option ${monitor === item.id ? "is-on" : ""}`} disabled={disabled} onClick={() => onMonitor(item.id)}>
              <span className="display-index tnum" aria-hidden="true">{index + 1}</span>
              <span>
                <strong>{displayName(item)}</strong>
                <small className="tnum">{item.width} × {item.height}{item.scaleFactor !== 1 ? `, ${Math.round(item.scaleFactor * 100)}% scale` : ""}{item.isPrimary ? ", primary" : ""}</small>
              </span>
            </button>
          ))}
          {missing && (
            <div className="display-option is-on is-missing" role="status">
              <Monitor size={14} strokeWidth={2} />
              <span><strong>Saved display</strong><small>Not connected right now. Pick another screen above.</small></span>
            </div>
          )}
        </div>
        {monitorsState === "error" && <p className="field-hint warn">{monitorsError || "Couldn't list your displays."}</p>}
      </div>
    </div>
  );
}

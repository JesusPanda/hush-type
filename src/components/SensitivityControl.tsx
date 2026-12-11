import type { CSSProperties, KeyboardEvent, PointerEvent } from "react";
import { useMicrophoneLevel } from "../hooks/useMicrophoneLevel";
import { useRecorderMeter, type RecorderMeterStore } from "../hooks/useRecorder";

const MIN_DB = -60;
const MAX_DB = -20;
const TICKS = [-60, -50, -40, -30, -20];

const toPercent = (db: number) => ((Math.max(MIN_DB, Math.min(MAX_DB, db)) - MIN_DB) / (MAX_DB - MIN_DB)) * 100;

/**
 * Silence threshold with a live input meter. A leaf: it alone listens to the microphone
 * preview (when idle) or to the recorder's meter store (while you dictate).
 */
export function SensitivityControl({ enabled, thresholdDb, isRecording, meter, onEnabled, onThreshold }: {
  enabled: boolean;
  thresholdDb: number;
  isRecording: boolean;
  meter: RecorderMeterStore;
  onEnabled: (enabled: boolean) => void;
  onThreshold: (thresholdDb: number) => void;
}) {
  const microphone = useMicrophoneLevel(enabled && !isRecording);
  const { inputLevelDb } = useRecorderMeter(meter);
  const levelDb = isRecording ? inputLevelDb : microphone.levelDb;
  const monitorState = isRecording ? "active" : microphone.state;
  const voiceDetected = enabled && monitorState === "active" && levelDb >= thresholdDb;
  const status = monitorState === "starting"
    ? "Opening the microphone…"
    : monitorState === "unavailable"
      ? "The microphone preview isn't available"
      : monitorState === "active"
        ? voiceDetected ? "Voice detected" : "Below the cutoff, treated as silence"
        : "Turn on to set the cutoff";

  const updateFromPointer = (event: PointerEvent<HTMLInputElement>) => {
    if (!enabled || (event.type === "pointermove" && event.buttons === 0)) return;
    if (event.type === "pointerdown") event.currentTarget.setPointerCapture(event.pointerId);
    const bounds = event.currentTarget.getBoundingClientRect();
    const position = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    onThreshold(Math.round(MIN_DB + position * (MAX_DB - MIN_DB)));
  };
  const adjustWithKeyboard = (event: KeyboardEvent<HTMLInputElement>) => {
    const next = event.key === "ArrowLeft" || event.key === "ArrowDown"
      ? thresholdDb - 1
      : event.key === "ArrowRight" || event.key === "ArrowUp"
        ? thresholdDb + 1
        : event.key === "Home"
          ? MIN_DB
          : event.key === "End"
            ? MAX_DB
            : null;
    if (next === null) return;
    event.preventDefault();
    onThreshold(Math.max(MIN_DB, Math.min(MAX_DB, next)));
  };

  return (
    <section className={`sensitivity ${enabled ? "" : "is-off"}`}>
      <label className="row switch-row">
        <span className="row-text"><strong>Silence threshold</strong><small>Ignores room noise and trims quiet gaps before the audio is sent.</small></span>
        <input type="checkbox" className="switch" checked={enabled} onChange={(event) => onEnabled(event.target.checked)} />
      </label>
      <div className="sensitivity-body" aria-disabled={!enabled}>
        <div className="sensitivity-readout">
          <span className={`sensitivity-status ${voiceDetected ? "is-voice" : ""}`}><i aria-hidden="true" />{status}</span>
          <strong className="tnum">{thresholdDb} dB</strong>
        </div>
        <div
          className={`sensitivity-meter ${voiceDetected ? "is-voice" : ""}`}
          style={{ "--cut": `${toPercent(thresholdDb)}%`, "--level": `${toPercent(levelDb)}%` } as CSSProperties}
        >
          <span className="meter-quiet" aria-hidden="true" />
          <span className="meter-level" aria-hidden="true" />
          <span className="meter-cut" aria-hidden="true" />
          <input
            aria-label="Silence threshold"
            aria-valuetext={`${thresholdDb} decibels`}
            type="range"
            min={MIN_DB}
            max={MAX_DB}
            step="1"
            value={thresholdDb}
            disabled={!enabled}
            onPointerDown={updateFromPointer}
            onPointerMove={updateFromPointer}
            onKeyDown={adjustWithKeyboard}
            onChange={(event) => onThreshold(Number(event.target.value))}
          />
        </div>
        <div className="sensitivity-scale" aria-hidden="true">
          {TICKS.map((tick) => <span key={tick} style={{ left: `${toPercent(tick)}%` }} className="tnum">{tick}</span>)}
        </div>
        <div className="sensitivity-ends"><span>Keeps quiet speech</span><span>Filters more noise</span></div>
      </div>
    </section>
  );
}

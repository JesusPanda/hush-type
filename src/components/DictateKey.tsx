import type { CSSProperties } from "react";
import { Check, ChevronDown, CircleAlert, FolderOpen, Mic, Sparkles, Square, X } from "lucide-react";
import { showFailedRecording } from "../lib/bridge";
import { useRecorderMeter, type RecorderMeterStore } from "../hooks/useRecorder";
import type { DictationProfile, RecordingState } from "../types";
import { clockTime, formatShortcut, liveTail, pig } from "../ui/format";
import { CopyButton } from "./kit";

export interface ErrorEntry {
  id: string;
  at: number;
  message: string;
  profileName: string;
  /** Saved audio of a recording whose transcription failed. */
  recordingPath?: string;
}

/**
 * Leaf that subscribes to the recorder's meter store. Only this component re-renders at
 * meter rate, so the settings tree stays still while you talk.
 */
function VoiceWave({ meter, count }: { meter: RecorderMeterStore; count: number }) {
  const { levels } = useRecorderMeter(meter);
  const shown = levels.length > count ? levels.slice(-count) : levels;
  return (
    <span className="voice-wave" aria-hidden="true">
      {shown.map((level, index) => (
        <i key={index} style={{ "--lvl": Math.max(0.12, Math.min(1, level)) } as CSSProperties} />
      ))}
    </span>
  );
}

function RecordingButton({ path }: { path?: string }) {
  if (!path) return null;
  return (
    <button type="button" className="btn small" onClick={() => { void showFailedRecording(path); }} title={path}>
      <FolderOpen size={13} /> Show recording
    </button>
  );
}

function ErrorPopover({ current, earlier, onRetry, onClose, onClear }: {
  current?: ErrorEntry;
  earlier: ErrorEntry[];
  onRetry: () => void;
  onClose: () => void;
  onClear: () => void;
}) {
  return (
    <div className="error-slip" role="alertdialog" aria-label="Dictation errors">
      <header className="error-slip-head">
        <span className="error-slip-mark" aria-hidden="true"><CircleAlert size={14} strokeWidth={2.2} /></span>
        <div>
          <strong>{current ? "Couldn't finish this dictation" : "Recent errors"}</strong>
          <small>{current ? <>{current.profileName}, at <time>{clockTime(current.at)}</time></> : `${earlier.length} this session`}</small>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} title="Close" aria-label="Close"><X size={14} /></button>
      </header>
      {current && (
        <>
          <pre className="error-text">{current.message}</pre>
          <div className="error-actions">
            <RecordingButton path={current.recordingPath} />
            <CopyButton text={current.message} />
            <button type="button" className="btn small primary" onClick={onRetry}><Mic size={13} /> Try again</button>
          </div>
        </>
      )}
      {earlier.length > 0 && (
        <div className="error-log">
          {current && <span className="error-log-title">Earlier</span>}
          {earlier.map((entry) => (
            <details key={entry.id}>
              <summary><time>{clockTime(entry.at)}</time><span>{entry.message}</span><ChevronDown size={13} /></summary>
              <pre className="error-text">{entry.message}</pre>
              <div className="error-actions">
                <small>{entry.profileName}</small>
                <RecordingButton path={entry.recordingPath} />
                <CopyButton text={entry.message} />
              </div>
            </details>
          ))}
        </div>
      )}
      <footer className="error-slip-foot"><button type="button" className="text-btn" onClick={onClear}>Clear log</button></footer>
    </div>
  );
}

export interface DictateControlProps {
  state: RecordingState;
  profile: DictationProfile;
  color: string;
  meter: RecorderMeterStore;
  error: string;
  errorLog: ErrorEntry[];
  logOpen: boolean;
  onToggle: () => void;
  onCancel: () => void;
  onOpenLog: () => void;
  onDismissError: () => void;
  onClearLog: () => void;
  /** Interim transcript while recording; shown on the paper tape above the key. */
  liveText?: string;
}

const LEGEND: Record<RecordingState, string> = {
  idle: "Dictate",
  recording: "Listening",
  processing: "Writing",
  success: "Done",
  error: "Couldn't finish",
};

/**
 * The machine's big key. Press it (or the mode's hotkey) to talk; the waveform rises on its
 * face, and your words feed out on a strip of tape above it in italic until they settle.
 */
export function DictateControl({ state, profile, color, meter, error, errorLog, logOpen, onToggle, onCancel, onOpenLog, onDismissError, onClearLog, liveText }: DictateControlProps) {
  const live = state === "recording" && liveText?.trim() ? liveTail(liveText) : null;
  const current = state === "error" ? errorLog[0] : undefined;
  const legend = state === "processing" && profile.cleanupEnabled ? "Rewriting" : LEGEND[state];
  const detail = state === "error"
    ? error || "Something went wrong"
    : state === "processing"
      ? profile.cleanupEnabled ? "Speech to text, then your second model" : "Turning speech into text"
      : state === "success"
        ? profile.pasteAfterDictation ? "Pasted at the cursor" : "Saved to history"
        : profile.name || "Untitled mode";
  const icon = state === "recording"
    ? <Square size={10} fill="currentColor" strokeWidth={0} />
    : state === "processing"
      ? <span className="spinner" />
      : state === "success"
        ? <Check size={14} strokeWidth={2.8} />
        : state === "error"
          ? <CircleAlert size={14} strokeWidth={2.2} />
          : profile.cleanupEnabled ? <Sparkles size={14} strokeWidth={2} /> : <Mic size={14} strokeWidth={2} />;
  return (
    <div className={`dictate is-${state}`} style={pig(color)}>
      {logOpen && (current || errorLog.length > 0) && (
        <ErrorPopover current={current} earlier={current ? errorLog.slice(1) : errorLog} onRetry={onToggle} onClose={onDismissError} onClear={onClearLog} />
      )}
      {live && (
        <p className={`dictate-tape ${live.clipped ? "is-clipped" : ""}`} title={liveText} aria-live="polite">
          <span>{live.text}<i className="caret" aria-hidden="true" /></span>
        </p>
      )}
      {state === "processing" && (
        <p className="dictate-tape is-writing" aria-hidden="true"><i /><i /><i /></p>
      )}
      <div className="dictate-row">
        <button
          type="button"
          className="dictate-key"
          onClick={state === "error" ? onOpenLog : onToggle}
          disabled={state === "processing"}
          title={state === "recording" ? "Press to finish" : state === "idle" ? `Start dictating with ${profile.name || "this mode"}${profile.shortcut ? ` (${formatShortcut(profile.shortcut)})` : ""}` : undefined}
        >
          <span className="dictate-led" aria-hidden="true">{icon}</span>
          <span className="dictate-legend">
            <strong>{legend}</strong>
            {state === "recording" ? <VoiceWave meter={meter} count={16} /> : <small>{detail}</small>}
          </span>
        </button>
        {state === "idle" && errorLog.length > 0 && (
          <button type="button" className="dictate-side is-log" onClick={logOpen ? onDismissError : onOpenLog} title="Recent errors" aria-label={`${errorLog.length} recent errors`}>
            <CircleAlert size={13} strokeWidth={2.2} /><span>{errorLog.length}</span>
          </button>
        )}
        {state !== "idle" && state !== "success" && (
          <button type="button" className="dictate-side" onClick={onCancel} title="Cancel and discard" aria-label="Cancel and discard">
            <X size={14} strokeWidth={2.4} />
          </button>
        )}
      </div>
    </div>
  );
}

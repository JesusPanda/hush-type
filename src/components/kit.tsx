import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, CircleAlert, Copy, X } from "lucide-react";
import { formatShortcut, keyLabel, type SaveState } from "../ui/format";

/** A shortcut drawn as individual keycaps. */
export function Keys({ shortcut, empty = "No hotkey" }: { shortcut: string; empty?: string }) {
  if (!shortcut) return <span className="keys empty">{empty}</span>;
  return (
    <span className="keys" aria-label={formatShortcut(shortcut)}>
      {shortcut.split("+").map((key, index) => <kbd key={`${key}-${index}`}>{keyLabel(key)}</kbd>)}
    </span>
  );
}

const SAVE_COPY: Record<SaveState, string> = {
  idle: "Changes save on their own",
  saving: "Saving",
  saved: "Saved",
  error: "Couldn't save",
};

/** The autosave indicator: a small ink mark that fills as the change is written. */
export function SaveStatus({ state, error }: { state: SaveState; error: string }) {
  return (
    <div className={`save-status is-${state}`} title={state === "error" ? error : undefined} role="status">
      <span className="save-mark" aria-hidden="true">
        {state === "saved" && <Check size={11} strokeWidth={3} />}
        {state === "error" && <CircleAlert size={12} strokeWidth={2.4} />}
      </span>
      <span>{state === "error" ? error || SAVE_COPY.error : SAVE_COPY[state]}</span>
    </div>
  );
}

export function CopyButton({ text, className = "btn small" }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={() => { void navigator.clipboard?.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1200); }}
    >
      {copied ? <Check size={13} strokeWidth={2.4} /> : <Copy size={13} />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** A focusable well that records the next key chord as a global hotkey. */
export function ShortcutRecorder({ value, onChange, label = "Hotkey" }: { value: string; onChange: (value: string) => void; label?: string }) {
  const [capturing, setCapturing] = useState(false);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    if (event.key === "Escape") { setCapturing(false); event.currentTarget.blur(); return; }
    if (event.key === "Backspace" || event.key === "Delete") { onChange(""); return; }
    if (["Control", "Meta", "Shift", "Alt"].includes(event.key)) return;
    const parts: string[] = [];
    if (event.ctrlKey || event.metaKey) parts.push("CommandOrControl");
    if (event.altKey) parts.push("Alt");
    if (event.shiftKey) parts.push("Shift");
    const aliases: Record<string, string> = { " ": "Space", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right" };
    const key = aliases[event.key] ?? (event.key.length === 1 ? event.key.toUpperCase() : event.key);
    parts.push(key);
    onChange(parts.join("+"));
    setCapturing(false);
    event.currentTarget.blur();
  };
  return (
    <div className={`shortcut-recorder ${capturing ? "is-capturing" : ""} ${value ? "" : "is-unset"}`}>
      <input
        readOnly
        aria-label={label}
        value={capturing ? "Press the keys together…" : value ? formatShortcut(value) : "Click, then press a shortcut"}
        onFocus={() => setCapturing(true)}
        onBlur={() => setCapturing(false)}
        onKeyDown={onKeyDown}
      />
      {!capturing && value && <Keys shortcut={value} />}
      {value && <button type="button" className="shortcut-clear" onClick={() => onChange("")} title="Remove hotkey" aria-label="Remove hotkey"><X size={12} strokeWidth={2.4} /></button>}
    </div>
  );
}

/** Native select in a recessed well with a drawn chevron. */
export function SelectField({ value, onChange, children, compact, title, ariaLabel }: {
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  compact?: boolean;
  title?: string;
  ariaLabel?: string;
}) {
  return (
    <div className={`select-wrap ${compact ? "compact" : ""}`}>
      <select value={value} onChange={(event) => onChange(event.target.value)} title={title} aria-label={ariaLabel}>{children}</select>
      <ChevronDown size={14} aria-hidden="true" />
    </div>
  );
}

export interface SegmentOption<T extends string> {
  id: T;
  label: string;
}

/** A row of keys where exactly one is down. */
export function Segmented<T extends string>({ label, value, options, onChange, hint, warn, className = "" }: {
  label: string;
  value: T;
  options: ReadonlyArray<SegmentOption<T>>;
  onChange: (value: T) => void;
  hint?: ReactNode;
  warn?: boolean;
  className?: string;
}) {
  return (
    <div className={`segmented span-two ${className}`} role="radiogroup" aria-label={label}>
      <span className="field-label">{label}</span>
      <div className="segmented-keys">
        {options.map((option) => (
          <button
            type="button"
            role="radio"
            key={option.id}
            aria-checked={option.id === value}
            className={option.id === value ? "is-down" : ""}
            onClick={() => onChange(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
      {hint && <p className={`field-hint ${warn ? "warn" : ""}`}>{hint}</p>}
    </div>
  );
}

/** A labelled row with a switch on the right. The whole row toggles. */
export function SwitchRow({ title, description, checked, onChange, disabled, children }: {
  title: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <label className={`row switch-row ${disabled ? "is-disabled" : ""}`}>
      <span className="row-text"><strong>{title}</strong>{description && <small>{description}</small>}</span>
      {children}
      <input type="checkbox" className="switch" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

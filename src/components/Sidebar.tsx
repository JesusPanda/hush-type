import type { CSSProperties } from "react";
import { Download, History, Plus, SlidersHorizontal, Sparkles, Trash2, X } from "lucide-react";
import type { AppSettings, UpdateInfo, View } from "../types";
import { pigmentFor } from "../types";
import { pig, type UpdateStatus } from "../ui/format";
import { DictateControl, type DictateControlProps } from "./DictateKey";
import { Keys } from "./kit";

/**
 * The mark: three strokes of sound on the left become three lines of text on the right.
 * "Hush" is set leaning, like speech still in the air; "Type" stands upright once it is text.
 */
export function Wordmark({ live = false, color }: { live?: boolean; color?: string }) {
  return (
    <span className={`wordmark ${live ? "is-live" : ""}`} style={color ? pig(color) : undefined}>
      <svg className="wordmark-mark" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
        <rect className="mark-sound" x="2" y="8" width="2.4" height="8" rx="1.2" />
        <rect className="mark-sound" x="6" y="4" width="2.4" height="16" rx="1.2" />
        <rect className="mark-sound" x="10" y="9.5" width="2.4" height="5" rx="1.2" />
        <rect className="mark-text" x="15" y="6" width="7" height="2.2" rx="1.1" />
        <rect className="mark-text" x="15" y="11" width="5" height="2.2" rx="1.1" />
        <rect className="mark-text" x="15" y="16" width="6.2" height="2.2" rx="1.1" />
      </svg>
      <span className="wordmark-word"><em>Hush</em><b>Type</b></span>
    </span>
  );
}

interface SidebarProps {
  view: View;
  settings: AppSettings;
  historyCount: number;
  onView: (view: View) => void;
  onSelectMode: (id: string) => void;
  onAddMode: () => void;
  onDeleteMode: (id: string) => void;
  dictate: DictateControlProps;
  updateInfo: UpdateInfo | null;
  updateStatus: UpdateStatus;
  updateMessage: string;
  updateDismissed: boolean;
  onInstallUpdate: () => void;
  onDismissUpdate: () => void;
}

/** The machine: dark keys you press, as opposed to the paper where text is read and edited. */
export function Sidebar({
  view,
  settings,
  historyCount,
  onView,
  onSelectMode,
  onAddMode,
  onDeleteMode,
  dictate,
  updateInfo,
  updateStatus,
  updateMessage,
  updateDismissed,
  onInstallUpdate,
  onDismissUpdate,
}: SidebarProps) {
  return (
    <aside className="machine">
      <div className="machine-brand" data-tauri-drag-region><Wordmark live={dictate.state === "recording"} color={dictate.color} /></div>

      <div className="machine-group is-modes">
        <div className="machine-heading">
          <span>Modes</span>
          <button type="button" className="machine-add" onClick={onAddMode} title="New mode" aria-label="New mode"><Plus size={13} strokeWidth={2.4} /></button>
        </div>
        <div className="mode-keys">
          {settings.profiles.map((item, index) => {
            const active = view === "mode" && item.id === settings.activeProfileId;
            return (
              <div className={`mode-key ${active ? "is-active" : ""}`} style={{ "--pig": pigmentFor(item, index).hex } as CSSProperties} key={item.id}>
                <button type="button" className="mode-key-face" onClick={() => onSelectMode(item.id)} aria-current={active ? "page" : undefined}>
                  <span className="mode-key-swatch" aria-hidden="true" />
                  <span className="mode-key-text">
                    <strong>
                      <span className="mode-key-name">{item.name || "Untitled mode"}</span>
                      {item.cleanupEnabled && <Sparkles className="mode-key-badge" size={11} strokeWidth={2.2} aria-label="Runs a second model" />}
                    </strong>
                    <Keys shortcut={item.shortcut} />
                  </span>
                  {!item.transcription.apiKeySet && <span className="needs-key" title="Add an API key to use this mode" aria-label="API key missing" />}
                </button>
                {settings.profiles.length > 1 && (
                  <button type="button" className="mode-key-delete" title={`Delete ${item.name || "mode"}`} aria-label={`Delete ${item.name || "mode"}`} onClick={() => onDeleteMode(item.id)}>
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <nav className="machine-group machine-nav" aria-label="Sections">
        <button type="button" className={`nav-key ${view === "history" ? "is-active" : ""}`} onClick={() => onView("history")} aria-current={view === "history" ? "page" : undefined}>
          <History size={14} strokeWidth={2} /><span>History</span>{historyCount > 0 && <span className="nav-count">{historyCount.toLocaleString()}</span>}
        </button>
        <button type="button" className={`nav-key ${view === "general" ? "is-active" : ""}`} onClick={() => onView("general")} aria-current={view === "general" ? "page" : undefined}>
          <SlidersHorizontal size={14} strokeWidth={2} /><span>General</span>
        </button>
      </nav>

      <div className="machine-spacer" />

      {updateInfo?.updateAvailable && !updateDismissed && (
        <div className="update-slip">
          <div className="update-slip-head">
            <button type="button" className="update-slip-info" onClick={() => onView("general")} title="Read the release notes in General">
              <Download size={13} strokeWidth={2.2} />
              <span>Version {updateInfo.latestVersion} is ready</span>
            </button>
            <button type="button" className="icon-btn" onClick={onDismissUpdate} title="Dismiss" aria-label="Dismiss update notification"><X size={13} /></button>
          </div>
          {updateMessage && (updateStatus === "error" || updateStatus === "installed") && (
            <p className={`update-slip-msg ${updateStatus === "error" ? "is-error" : ""}`}>{updateMessage}</p>
          )}
          <button type="button" className="btn small primary" onClick={onInstallUpdate} disabled={updateStatus === "checking" || updateStatus === "installing"}>
            {updateStatus === "installing" ? <><span className="spinner" /> Working…</> : updateInfo.assetName ? "Install update" : "Open release page"}
          </button>
        </div>
      )}

      <div className="machine-foot"><DictateControl {...dictate} /></div>
    </aside>
  );
}

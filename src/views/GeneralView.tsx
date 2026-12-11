import type { CSSProperties } from "react";
import { ChevronDown, Download, ExternalLink, Keyboard, Lock, Monitor, Power, RefreshCw } from "lucide-react";
import pkg from "../../package.json";
import { openExternalUrl } from "../lib/bridge";
import { OVERLAY_PLACEMENTS, pigmentFor, type AppSettings, type AppTheme, type RecordingState, type UpdateInfo } from "../types";
import { formatDuration, pig, type SaveState, type UpdateStatus } from "../ui/format";
import { Capsule } from "../components/Capsule";
import { Keys, SaveStatus, ShortcutRecorder, SwitchRow } from "../components/kit";
import { OverlayPlacementControl } from "../components/OverlayPlacement";
import { DrillRow, SubmenuHead, useSubmenu, type DrillBadge } from "../components/Drill";

/** No levels: every pill in the gallery animates on its own, the listening one included. */
const GALLERY: Array<{ state: RecordingState; label: string }> = [
  { state: "recording", label: "Listening" },
  { state: "processing", label: "Writing" },
  { state: "success", label: "Pasted" },
  { state: "error", label: "Couldn't finish" },
];

const THEMES: Array<{ id: AppTheme; label: string }> = [
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
];

const MONITOR_NAMES: Record<string, string> = {
  active: "Active screen",
  cursor: "Cursor screen",
  primary: "Primary display",
};

type GeneralSub = "popup" | "shortcuts" | "updates";

interface GeneralViewProps {
  settings: AppSettings;
  saveState: SaveState;
  saveError: string;
  onSettings: (settings: AppSettings) => void;
  updateInfo: UpdateInfo | null;
  updateStatus: UpdateStatus;
  updateMessage: string;
  onCheckUpdates: () => void;
  onInstallUpdate: () => void;
}

export function GeneralView({ settings, saveState, saveError, onSettings, updateInfo, updateStatus, updateMessage, onCheckUpdates, onInstallUpdate }: GeneralViewProps) {
  const { sub, open, back, rootRef } = useSubmenu<GeneralSub>();
  const successMs = settings.overlaySuccessDurationMs ?? 650;
  const activeIndex = Math.max(0, settings.profiles.findIndex((item) => item.id === settings.activeProfileId));
  const activeProfile = settings.profiles[activeIndex];
  const color = pigmentFor(activeProfile, activeIndex).hex;
  const theme: AppTheme = settings.theme === "light" ? "light" : "dark";
  const placement = settings.overlayPlacement ?? "bottom-center";
  const monitor = settings.overlayMonitor ?? "active";
  const currentVersion = updateInfo?.currentVersion ?? pkg.version;
  const busy = updateStatus === "checking" || updateStatus === "installing";
  const statusText = updateStatus === "checking"
    ? "Checking GitHub Releases…"
    : updateStatus === "installing"
      ? updateInfo?.assetName ? "Preparing the installer…" : "Opening the release page…"
      : updateStatus === "installed"
        ? updateMessage || "Installer started."
        : updateStatus === "error"
          ? updateMessage || "Couldn't check for updates."
          : updateInfo?.updateAvailable
            ? `Version ${updateInfo.latestVersion} is available${updateInfo.releaseName && updateInfo.releaseName !== `v${updateInfo.latestVersion}` ? `: ${updateInfo.releaseName}` : ""}`
            : updateInfo
              ? `You have the latest version (${updateInfo.currentVersion})`
              : updateMessage || "Updates come from GitHub Releases.";
  const statusTone = updateStatus === "error" ? "is-error" : updateStatus === "installed" ? "is-installed" : updateInfo?.updateAvailable ? "is-available" : "";
  const status = <SaveStatus state={saveState} error={saveError} />;

  const placementName = placement === "custom"
    ? "Dragged into place"
    : OVERLAY_PLACEMENTS.find((item) => item.id === placement)?.label ?? "Bottom center";
  const popupSummary = settings.overlayEnabled
    ? `${placementName} · ${MONITOR_NAMES[monitor] ?? "A chosen display"}`
    : `Pop-up is off · ${placementName}`;
  const hotkeyCount = settings.profiles.filter((item) => item.shortcut).length;
  const updateSummary = updateStatus === "checking"
    ? `v${currentVersion} · Checking…`
    : updateStatus === "installing"
      ? `v${currentVersion} · Installing…`
      : updateStatus === "error"
        ? `v${currentVersion} · Couldn't check`
        : updateInfo?.updateAvailable
          ? `v${currentVersion} · v${updateInfo.latestVersion} available`
          : updateInfo
            ? `v${currentVersion} · Up to date`
            : `v${currentVersion} · Not checked yet`;
  const updateBadge: DrillBadge | null = updateInfo?.updateAvailable && updateStatus !== "installed" ? { text: "Update ready", tone: "accent" } : null;

  if (sub === "popup") {
    return (
      <main className="paper general-page is-sub" style={pig(color)} ref={rootRef}>
        <SubmenuHead parent="General" title="Pop-up position & display" lede="Pick a spot on the screen, or drag the pill anywhere. Then choose which display it follows." status={status} onBack={back} />
        <div className="sub-body rows">
          {!settings.overlayEnabled && (
            <div className="row sub-notice">
              <span className="row-text"><strong>The floating pop-up is off</strong><small>These settings apply once it's on.</small></span>
              <button type="button" className="btn small" onClick={() => onSettings({ ...settings, overlayEnabled: true })}><Power size={13} /> Turn on</button>
            </div>
          )}
          <section className="row-group" aria-label="Where the pop-up appears">
            <OverlayPlacementControl
              placement={placement}
              monitor={monitor}
              position={settings.overlayPosition}
              color={color}
              profileName={activeProfile?.name || "Preview"}
              disabled={!settings.overlayEnabled}
              onPlacement={(overlayPlacement) => onSettings({ ...settings, overlayPlacement })}
              onMonitor={(overlayMonitor) => onSettings({ ...settings, overlayMonitor })}
            />
          </section>
          <div className={`row-group ${settings.overlayEnabled ? "" : "is-disabled"}`}>
            <div className="range-head">
              <span className="row-text"><strong>Hide after pasting</strong><small>How long the pill stays once your text has landed.</small></span>
              <span className="value-chip tnum">{formatDuration(successMs)}</span>
            </div>
            <input
              className="range"
              type="range"
              aria-label="Hide after pasting"
              min="200"
              max="2500"
              step="50"
              value={successMs}
              disabled={!settings.overlayEnabled}
              onChange={(event) => onSettings({ ...settings, overlaySuccessDurationMs: Number(event.target.value) })}
              style={{ "--fill": `${((successMs - 200) / 2300) * 100}%` } as CSSProperties}
            />
            <div className="range-ends"><span>Sooner</span><span>Later</span></div>
          </div>
        </div>
      </main>
    );
  }

  if (sub === "shortcuts") {
    return (
      <main className="paper general-page is-sub" style={pig(color)} ref={rootRef}>
        <SubmenuHead parent="General" title="Shortcuts" lede="Global hotkeys work in every app, even while HushType is hidden in the tray." status={status} onBack={back} />
        <div className="sub-body rows">
          <div className="row">
            <span className="row-text"><strong>Cancel recording</strong><small>Throws the audio away at once. Nothing is sent to an API.</small></span>
            <div className="row-control"><ShortcutRecorder label="Cancel recording hotkey" value={settings.cancelShortcut} onChange={(cancelShortcut) => onSettings({ ...settings, cancelShortcut })} /></div>
          </div>
          <section className="row-group" aria-labelledby="mode-hotkeys-title">
            <span className="row-text block">
              <strong id="mode-hotkeys-title">Mode hotkeys</strong>
              <small>Each one starts and stops a dictation in its mode. Change them at the top of a mode's page.</small>
            </span>
            <ul className="hotkey-list">
              {settings.profiles.map((item, index) => (
                <li key={item.id} style={pig(pigmentFor(item, index).hex)}>
                  <span className="hotkey-swatch" aria-hidden="true" />
                  <span className="hotkey-name">{item.name || "Untitled mode"}</span>
                  <Keys shortcut={item.shortcut} empty="No hotkey yet" />
                </li>
              ))}
            </ul>
          </section>
        </div>
      </main>
    );
  }

  if (sub === "updates") {
    return (
      <main className="paper general-page is-sub" style={pig(color)} ref={rootRef}>
        <SubmenuHead parent="General" title="Updates" lede="New versions come from GitHub Releases. Nothing installs without you." status={status} onBack={back} />
        <div className="sub-body rows">
          <div className="row-group updates">
            <div className="updates-main">
              <span className="row-text">
                <strong>HushType <span className="version-tag tnum">v{currentVersion}</span></strong>
                <small className={`update-status ${statusTone}`} role="status">{statusText}</small>
              </span>
              <div className="updates-actions">
                {updateInfo?.updateAvailable && (
                  <>
                    <button type="button" className="btn primary" onClick={onInstallUpdate} disabled={busy}>
                      {updateStatus === "installing" ? <span className="spinner" /> : <Download size={13} />}
                      {updateStatus === "installing" ? "Working…" : updateInfo.assetName ? "Download and install" : "Open release page"}
                    </button>
                    <button type="button" className="btn" onClick={() => void openExternalUrl(updateInfo.releaseUrl)}>
                      <ExternalLink size={13} /> Release notes
                    </button>
                  </>
                )}
                <button type="button" className="btn" onClick={onCheckUpdates} disabled={busy}>
                  <RefreshCw size={13} className={updateStatus === "checking" ? "spinning" : ""} /> Check now
                </button>
              </div>
            </div>
            {updateInfo?.updateAvailable && updateInfo.releaseNotes.trim() && (
              <details className="update-notes" open>
                <summary><span>What's new in {updateInfo.latestVersion}</span><ChevronDown size={14} /></summary>
                <pre>{updateInfo.releaseNotes}</pre>
              </details>
            )}
          </div>
          <SwitchRow
            title="Check for updates at startup"
            description="Looks at GitHub Releases each time HushType opens."
            checked={settings.checkUpdatesOnStartup !== false}
            onChange={(checkUpdatesOnStartup) => onSettings({ ...settings, checkUpdatesOnStartup })}
          />
        </div>
      </main>
    );
  }

  return (
    <main className="paper general-page" style={pig(color)} ref={rootRef}>
      <header className="page-head">
        <div className="title-row">
          <h1>General</h1>
          {status}
        </div>
        <p className="page-lede">These settings apply to every mode.</p>
      </header>

      <div className="rows">
        <div className="row">
          <span className="row-text"><strong id="appearance-label">Appearance</strong><small>Dark keeps the pad easy on the eyes at night. Light is the pale steno pad.</small></span>
          <div className="theme-keys segmented-keys" role="radiogroup" aria-labelledby="appearance-label">
            {THEMES.map((item) => (
              <button
                type="button"
                role="radio"
                key={item.id}
                aria-checked={theme === item.id}
                className={theme === item.id ? "is-down" : ""}
                onClick={() => onSettings({ ...settings, theme: item.id })}
              >
                <span className={`theme-chip is-${item.id}`} aria-hidden="true"><i /><i /></span>
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="row-group">
          <SwitchRow
            title="Floating pop-up"
            description="A small pill over your other apps while you dictate. It wears the highlighter color of the mode you're using."
            checked={settings.overlayEnabled}
            onChange={(overlayEnabled) => onSettings({ ...settings, overlayEnabled })}
          />
          <div className={`gallery ${settings.overlayEnabled ? "" : "is-disabled"}`} aria-hidden="true">
            {GALLERY.map((item) => (
              <figure key={item.state}>
                <Capsule state={item.state} color={color} preview />
                <figcaption>{item.label}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      </div>

      <div className="drills is-general">
        <DrillRow id="popup" icon={Monitor} title="Pop-up position & display" summary={popupSummary} off={!settings.overlayEnabled} onOpen={() => open("popup")} />
        <DrillRow
          id="shortcuts"
          icon={Keyboard}
          title="Shortcuts"
          summary={<>Cancel <Keys shortcut={settings.cancelShortcut} empty="not set" /> · {hotkeyCount} of {settings.profiles.length} modes have a hotkey</>}
          onOpen={() => open("shortcuts")}
        />
        <DrillRow id="updates" icon={RefreshCw} title="Updates" summary={updateSummary} badge={updateBadge} onOpen={() => open("updates")} />
      </div>

      <p className="footnote"><Lock size={12} strokeWidth={2.2} /> API keys live in your system keychain, and history never leaves this device.</p>
    </main>
  );
}

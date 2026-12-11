import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { hideMainWindow } from "../lib/bridge";

const isTauri = () => "__TAURI_INTERNALS__" in window;

/**
 * Fused borderless top strip over the steno pad. Empty space drags the window;
 * the three native-sized controls live cleanly at the top-right corner, and
 * close hides HushType to the system tray.
 */
export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    let alive = true;
    const sync = () => {
      win
        .isMaximized()
        .then((next) => {
          if (alive) setMaximized(next);
        })
        .catch(() => undefined);
    };
    sync();
    window.addEventListener("resize", sync);
    return () => {
      alive = false;
      window.removeEventListener("resize", sync);
    };
  }, []);

  const minimize = () => {
    if (isTauri()) void getCurrentWindow().minimize().catch(() => undefined);
  };

  const toggleMaximize = () => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    void win
      .toggleMaximize()
      .then(() => win.isMaximized())
      .then((next) => setMaximized(next))
      .catch(() => undefined);
  };

  const closeToTray = () => {
    void hideMainWindow();
  };

  return (
    <div className="window-bar" data-tauri-drag-region>
      <div className="window-bar-drag" data-tauri-drag-region />
      <div className="window-controls">
        <button type="button" className="window-btn" onClick={minimize} title="Minimize" aria-label="Minimize">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
            <line x1="0.5" y1="5.5" x2="9.5" y2="5.5" />
          </svg>
        </button>
        <button
          type="button"
          className="window-btn"
          onClick={toggleMaximize}
          title={maximized ? "Restore" : "Maximize"}
          aria-label={maximized ? "Restore" : "Maximize"}
        >
          {maximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.15" aria-hidden="true">
              <rect x="0.8" y="2.6" width="6.6" height="6.6" />
              <path d="M2.6 2.6V0.8H9.2V7.4H7.4" />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.15" aria-hidden="true">
              <rect x="0.8" y="0.8" width="8.4" height="8.4" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="window-btn is-close"
          onClick={closeToTray}
          title="Hide to tray"
          aria-label="Hide to tray"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
            <line x1="1" y1="1" x2="9" y2="9" />
            <line x1="9" y1="1" x2="1" y2="9" />
          </svg>
        </button>
      </div>
    </div>
  );
}

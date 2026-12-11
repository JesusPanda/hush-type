import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRecorder } from "./hooks/useRecorder";
import {
  cancelPaste,
  checkForUpdates,
  emitOverlayLevels,
  installUpdate,
  liveAudio,
  liveCancel,
  liveFinish,
  liveStart,
  loadHistory,
  loadSettings,
  onCancelShortcut,
  onLiveTranscript,
  onOverlayCancel,
  onOverlayPosition,
  onShortcut,
  pasteText,
  saveFailedRecording,
  saveHistory,
  saveSettings,
  setOverlay,
  transcribe,
  type CredentialUpdate,
} from "./lib/bridge";
import {
  DEFAULT_SETTINGS,
  MODE_PIGMENTS,
  isGeminiLiveSpeech,
  normalizeSettings,
  unusedPigment,
  type AppSettings,
  type DictationProfile,
  type HistoryItem,
  type RecordingState,
  type UpdateInfo,
  type View,
} from "./types";
import { fileStamp, normalizeHistory, pigmentOf, type SaveState, type UpdateStatus } from "./ui/format";
import { Sidebar } from "./components/Sidebar";
import { WindowControls } from "./components/WindowControls";
import type { ErrorEntry } from "./components/DictateKey";
import { ModeView } from "./views/ModeView";
import { HistoryView } from "./views/HistoryView";
import { GeneralView } from "./views/GeneralView";

type Phase = "idle" | "starting" | "recording" | "finishing";

export default function App() {
  const [view, setView] = useState<View>("mode");
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [recordingProfileId, setRecordingProfileId] = useState(DEFAULT_SETTINGS.activeProfileId);
  const [state, setState] = useState<RecordingState>("idle");
  const [error, setError] = useState("");
  const [errorLog, setErrorLog] = useState<ErrorEntry[]>([]);
  const [logOpen, setLogOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState("");
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>("idle");
  const [updateMessage, setUpdateMessage] = useState("");
  const [updateDismissed, setUpdateDismissed] = useState(false);
  // The meter store is read only by leaf components (the dictate waveform and the silence
  // meter), never here, so talking does not re-render the settings tree.
  const { isRecording, meter, start: startRecorder, stop: stopRecorder, cancel: cancelRecorder } = useRecorder();
  const settingsRef = useRef(settings);
  const historyRef = useRef(history);
  const lastSaved = useRef("");
  const sessionRef = useRef(0);
  const startupCheckedRef = useRef(false);
  const updateInProgress = useRef(false);
  // Source of truth for the recording lifecycle. React state lags a render behind, so a
  // second hotkey press arriving mid-transition must be judged against this ref instead.
  const phaseRef = useRef<Phase>("idle");
  const recordingProfileRef = useRef(DEFAULT_SETTINGS.activeProfileId);
  // Gemini Transcribe Live: the open session, and a promise chain that keeps chunks in order.
  const liveSessionRef = useRef<number | null>(null);
  /** The live session whose transcript is being awaited; Cancel must still reach it. */
  const liveFinishingRef = useRef<number | null>(null);
  const liveChainRef = useRef<Promise<void>>(Promise.resolve());
  const livePreviewRef = useRef<number | null>(null);
  const paperShellRef = useRef<HTMLDivElement | null>(null);
  const [liveText, setLiveText] = useState("");

  useEffect(() => { settingsRef.current = settings; }, [settings]);
  // Dark is the default token set, so this only ever swaps in the pale pad when asked to.
  useEffect(() => {
    const theme = settings.theme === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("hushtype-theme", theme); } catch { /* storage may be unavailable */ }
  }, [settings.theme]);
  useEffect(() => {
    void Promise.all([loadSettings(), loadHistory()]).then(([savedSettings, savedHistory]) => {
      const browserSettings = JSON.parse(localStorage.getItem("hushtype-settings") ?? "null") as AppSettings | null;
      const next = normalizeSettings(savedSettings ?? (browserSettings?.profiles?.length ? browserSettings : null) ?? DEFAULT_SETTINGS);
      setSettings(next); settingsRef.current = next; lastSaved.current = JSON.stringify(next);
      setRecordingProfileId(next.activeProfileId); recordingProfileRef.current = next.activeProfileId;
      const items = savedHistory.map(normalizeHistory);
      setHistory(items); historyRef.current = items;
      setLoaded(true);
    });
  }, []);

  const handleCheckUpdates = useCallback(async (silent = false) => {
    if (updateInProgress.current) return;
    updateInProgress.current = true;
    setUpdateStatus("checking");
    setUpdateMessage("");
    try {
      const result = await checkForUpdates();
      if (result) {
        setUpdateInfo(result);
        if (result.updateAvailable && !silent) setUpdateDismissed(false);
      } else if (!silent) {
        setUpdateMessage("Update checks need the desktop app.");
      }
      setUpdateStatus("idle");
    } catch (cause) {
      setUpdateStatus(silent ? "idle" : "error");
      if (!silent) setUpdateMessage(cause instanceof Error ? cause.message : String(cause));
    } finally {
      updateInProgress.current = false;
    }
  }, []);

  const handleInstallUpdate = useCallback(async () => {
    if (!updateInfo?.updateAvailable || updateInProgress.current) return;
    updateInProgress.current = true;
    setUpdateStatus("installing");
    setUpdateMessage("");
    try {
      const message = await installUpdate(updateInfo);
      setUpdateStatus("installed");
      setUpdateMessage(message);
    } catch (cause) {
      setUpdateStatus("error");
      setUpdateMessage(cause instanceof Error ? cause.message : String(cause));
    } finally {
      updateInProgress.current = false;
    }
  }, [updateInfo]);

  useEffect(() => {
    if (!loaded || startupCheckedRef.current) return;
    startupCheckedRef.current = true;
    if (settingsRef.current.checkUpdatesOnStartup !== false) {
      void handleCheckUpdates(true);
    }
  }, [handleCheckUpdates, loaded]);

  useEffect(() => {
    if (!loaded) return;
    const serialized = JSON.stringify(settings);
    if (serialized === lastSaved.current) return;
    setSaveState("saving"); setSaveError("");
    const timer = window.setTimeout(() => {
      const candidate = settings;
      void saveSettings(candidate).then((result) => {
        const saved = normalizeSettings(result);
        lastSaved.current = JSON.stringify(saved);
        if (JSON.stringify(settingsRef.current) === serialized) setSettings(saved);
        setSaveState("saved");
      }).catch((cause) => { setSaveError(cause instanceof Error ? cause.message : String(cause)); setSaveState("error"); });
    }, 650);
    return () => window.clearTimeout(timer);
  }, [loaded, settings]);

  const saveKey = useCallback(async (credential: CredentialUpdate) => {
    setSaveState("saving"); setSaveError("");
    try {
      const candidate = settingsRef.current;
      const saved = normalizeSettings(await saveSettings(candidate, credential));
      lastSaved.current = JSON.stringify(saved); setSettings(saved); setSaveState("saved");
    } catch (cause) { setSaveError(cause instanceof Error ? cause.message : String(cause)); setSaveState("error"); throw cause; }
  }, []);

  const persistHistory = useCallback((items: HistoryItem[]) => { historyRef.current = items; setHistory(items); void saveHistory(items); }, []);
  const profile = settings.profiles.find((item) => item.id === recordingProfileId) ?? settings.profiles[0];
  const activeProfile = settings.profiles.find((item) => item.id === settings.activeProfileId) ?? settings.profiles[0];

  /** What the floating pop-up shows for a mode, including the mode's pigment. */
  const overlayFor = useCallback((current: DictationProfile, overlayState: RecordingState, visible = true) => ({
    visible,
    state: overlayState,
    profileName: current.name,
    cleanupEnabled: current.cleanupEnabled,
    color: pigmentOf(settingsRef.current.profiles, current.id)?.hex,
  }), []);

  const fail = useCallback((message: string, profileName: string, recordingPath?: string) => {
    setError(message); setState("error");
    setErrorLog((log) => [{ id: crypto.randomUUID(), at: Date.now(), message, profileName, recordingPath }, ...log].slice(0, 20));
  }, []);

  const finish = useCallback(async () => {
    if (phaseRef.current !== "recording") return;
    phaseRef.current = "finishing";
    setState("processing");
    const current = settingsRef.current.profiles.find((item) => item.id === recordingProfileRef.current) ?? settingsRef.current.profiles[0];
    const session = sessionRef.current;
    if (settingsRef.current.overlayEnabled) void setOverlay(overlayFor(current, "processing"));
    let failedAudio: { bytes: Uint8Array; mimeType: string } | undefined;
    const liveSession = liveSessionRef.current;
    liveSessionRef.current = null;
    liveFinishingRef.current = liveSession;
    try {
      const recording = await stopRecorder({ trimSilence: current.trimSilence, thresholdDb: current.silenceThresholdDb, forceWav: current.transcription.forceWav });
      // Stop immediately if canceled while decoding or trimming audio.
      if (session !== sessionRef.current) {
        if (liveSession !== null) { liveFinishingRef.current = null; void liveCancel(liveSession); }
        return;
      }
      if (recording.durationMs < 350 || recording.bytes.length < 100) {
        if (liveSession !== null) { liveFinishingRef.current = null; void liveCancel(liveSession); }
        throw new Error("That recording was too short. Try again.");
      }
      let result;
      try {
        if (liveSession !== null) {
          // Every chunk must reach the session before the turn ends.
          await liveChainRef.current;
          try {
            result = await liveFinish(liveSession, recording.bytes, recording.mimeType, current.id);
          } finally {
            if (liveFinishingRef.current === liveSession) liveFinishingRef.current = null;
          }
        } else {
          result = await transcribe(recording.bytes, recording.mimeType, current.id, current.cleanupEnabled);
        }
      } catch (cause) {
        // Only keep audio when the API request failed; successful recordings are never written to disk.
        failedAudio = { bytes: recording.bytes, mimeType: recording.mimeType };
        throw cause;
      }
      if (session !== sessionRef.current) return;
      livePreviewRef.current = null; setLiveText("");
      const item: HistoryItem = { id: crypto.randomUUID(), createdAt: Date.now(), profileId: current.id, profileName: current.name, usedCleanup: current.cleanupEnabled, rawText: result.rawText, finalText: result.finalText, durationMs: recording.durationMs };
      persistHistory([item, ...historyRef.current].slice(0, 250));
      if (current.pasteAfterDictation && !result.typed) await pasteText(result.finalText);
      if (session !== sessionRef.current) return;
      phaseRef.current = "idle";
      setState("success");
      if (settingsRef.current.overlayEnabled) void setOverlay(overlayFor(current, "success"));
      window.setTimeout(() => {
        // A newer dictation owns the pop-up now; don't hide it.
        if (session !== sessionRef.current || phaseRef.current !== "idle") return;
        setState("idle"); void setOverlay(overlayFor(current, "idle", false));
      }, settingsRef.current.overlaySuccessDurationMs ?? 650);
    } catch (cause) {
      if (session !== sessionRef.current) return;
      phaseRef.current = "idle";
      livePreviewRef.current = null; setLiveText("");
      let message = cause instanceof Error ? cause.message : String(cause);
      let recordingPath: string | undefined;
      if (failedAudio) {
        try { recordingPath = (await saveFailedRecording(failedAudio.bytes, failedAudio.mimeType, fileStamp(Date.now()))) ?? undefined; }
        catch (saveCause) { message += `\n\nThe recording could not be saved: ${saveCause instanceof Error ? saveCause.message : String(saveCause)}`; }
      }
      if (session !== sessionRef.current) return;
      fail(message, current.name, recordingPath);
      if (settingsRef.current.overlayEnabled) {
        void setOverlay(overlayFor(current, "error"));
        window.setTimeout(() => {
          if (session !== sessionRef.current || phaseRef.current !== "idle") return;
          void setOverlay(overlayFor(current, "idle", false));
        }, 2300);
      }
    }
  }, [fail, overlayFor, persistHistory, stopRecorder]);

  const start = useCallback(async (requestedProfileId?: string) => {
    if (phaseRef.current === "recording") { await finish(); return; }
    if (phaseRef.current !== "idle") return;
    phaseRef.current = "starting";
    const id = requestedProfileId ?? settingsRef.current.activeProfileId;
    const current = settingsRef.current.profiles.find((item) => item.id === id) ?? settingsRef.current.profiles[0];
    sessionRef.current += 1;
    const session = sessionRef.current;
    recordingProfileRef.current = id;
    setRecordingProfileId(id);
    setSettings((value) => ({ ...value, activeProfileId: id }));
    setError(""); setLogOpen(false); setLiveText("");
    try {
      let liveSession: number | null = null;
      if (isGeminiLiveSpeech(current.transcription, "transcription")) {
        // Open the socket first; audio captured while it connects is queued, not lost.
        const typeLive = current.pasteAfterDictation && current.typeWhileSpeaking !== false && !current.cleanupEnabled;
        liveSession = await liveStart(current.id, current.transcription, typeLive);
        liveSessionRef.current = liveSession;
        livePreviewRef.current = liveSession;
        liveChainRef.current = Promise.resolve();
      }
      const streamTo = liveSession;
      await startRecorder({
        ...(streamTo === null ? {} : {
          onPcm: (chunk: Uint8Array) => { liveChainRef.current = liveChainRef.current.then(() => liveAudio(streamTo, chunk).catch(() => undefined)); },
        }),
        // Seven mirrored levels at ~20 Hz, so the floating pill moves with your voice even
        // while this window is hidden in the tray.
        onOverlayLevels: (levels) => { if (settingsRef.current.overlayEnabled) void emitOverlayLevels(levels); },
      });
      // Cancelled while the microphone was still opening. cancel() left the phase at "starting",
      // so no newer take can have begun and these resources are still this attempt's to release.
      if (session !== sessionRef.current) { cancelRecorder(); if (streamTo !== null) void liveCancel(streamTo); phaseRef.current = "idle"; return; }
      phaseRef.current = "recording";
      setState("recording");
      if (settingsRef.current.overlayEnabled) void setOverlay(overlayFor(current, "recording"));
    } catch (cause) {
      if (liveSessionRef.current !== null) { void liveCancel(liveSessionRef.current); liveSessionRef.current = null; }
      phaseRef.current = "idle";
      if (session !== sessionRef.current) return;
      livePreviewRef.current = null;
      fail(cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "Microphone access was denied.", current.name);
    }
  }, [cancelRecorder, fail, finish, overlayFor, startRecorder]);

  const cancel = useCallback(() => {
    sessionRef.current += 1;
    // A startup still opening the microphone resets the phase itself once it notices it was
    // cancelled; until then a new take must not start and share the recorder with it.
    if (phaseRef.current !== "starting") phaseRef.current = "idle";
    if (liveSessionRef.current !== null) { void liveCancel(liveSessionRef.current); liveSessionRef.current = null; }
    // Cancelling while the transcript is pending must also stop the fallback upload.
    if (liveFinishingRef.current !== null) { void liveCancel(liveFinishingRef.current); liveFinishingRef.current = null; }
    void cancelPaste();
    livePreviewRef.current = null; setLiveText("");
    cancelRecorder(); setError(""); setState("idle");
    const current = settingsRef.current.profiles.find((item) => item.id === recordingProfileRef.current) ?? settingsRef.current.profiles[0];
    void setOverlay(overlayFor(current, "idle", false));
  }, [cancelRecorder, overlayFor]);

  // Subscribe once and always call the latest handlers. Re-subscribing on every render briefly
  // left two listeners alive, so one hotkey press could run finish() twice and flash a bogus
  // "No recording is active." error.
  const startRef = useRef(start);
  const cancelRef = useRef(cancel);
  startRef.current = start;
  cancelRef.current = cancel;
  useEffect(() => {
    let disposed = false;
    let stops: Array<() => void> = [];
    void Promise.all([
      onShortcut((profileId) => void startRef.current(profileId)),
      onCancelShortcut(() => cancelRef.current()),
      onOverlayCancel(() => cancelRef.current()),
      onOverlayPosition((pos) => {
        setSettings((prev) => {
          const next = { ...prev, overlayPosition: pos };
          // Mirror the backend-persisted drag coordinates without triggering a redundant autosave.
          if (JSON.stringify(prev) === lastSaved.current) {
            lastSaved.current = JSON.stringify(next);
          }
          return next;
        });
      }),
      onLiveTranscript((preview) => { if (preview.sessionId === livePreviewRef.current) setLiveText(preview.text); }),
    ]).then((listeners) => { if (disposed) listeners.forEach((stop) => stop()); else stops = listeners; });
    return () => { disposed = true; stops.forEach((stop) => stop()); };
  }, []);
  useEffect(() => {
    if (!settings.overlayEnabled) {
      void setOverlay({ visible: false, state: "idle", profileName: activeProfile.name, cleanupEnabled: activeProfile.cleanupEnabled });
    }
  }, [activeProfile.cleanupEnabled, activeProfile.name, settings.overlayEnabled]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => { if (event.key === "Escape") { setLogOpen(false); cancelRef.current(); } };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const selectMode = (id: string) => { setSettings({ ...settings, activeProfileId: id }); setView("mode"); };
  const addMode = () => {
    const base = activeProfile;
    const next: DictationProfile = { ...base, id: crypto.randomUUID(), name: "New mode", shortcut: "", color: unusedPigment(settings.profiles), transcription: structuredClone(base.transcription), cleanup: structuredClone(base.cleanup) };
    setSettings({ ...settings, profiles: [...settings.profiles, next], activeProfileId: next.id });
    setView("mode");
  };
  const deleteMode = (id: string) => {
    if (settings.profiles.length === 1 || !window.confirm("Delete this mode and unregister its hotkey?")) return;
    const profiles = settings.profiles.filter((item) => item.id !== id);
    setSettings({ ...settings, profiles, activeProfileId: settings.activeProfileId === id ? profiles[0].id : settings.activeProfileId });
  };
  const dismissError = () => { setLogOpen(false); if (state === "error") cancel(); };

  const deleteItem = (id: string) => persistHistory(history.filter((item) => item.id !== id));
  const copy = (text: string) => void navigator.clipboard.writeText(text);
  const content = useMemo(() => {
    if (view === "history") return <HistoryView history={history} profiles={settings.profiles} onCopy={copy} onDelete={deleteItem} onStart={() => void start()} />;
    if (view === "general") {
      return (
        <GeneralView
          settings={settings}
          saveState={saveState}
          saveError={saveError}
          onSettings={setSettings}
          updateInfo={updateInfo}
          updateStatus={updateStatus}
          updateMessage={updateMessage}
          onCheckUpdates={() => void handleCheckUpdates(false)}
          onInstallUpdate={() => void handleInstallUpdate()}
        />
      );
    }
    // Keyed by mode, so switching modes always lands on that mode's overview.
    return <ModeView key={settings.activeProfileId} settings={settings} saveState={saveState} saveError={saveError} onSettings={setSettings} onSaveKey={saveKey} onDelete={deleteMode} isRecording={isRecording} meter={meter} />;
  }, [handleCheckUpdates, handleInstallUpdate, history, isRecording, meter, saveError, saveKey, saveState, settings, start, updateInfo, updateMessage, updateStatus, view]);

  useEffect(() => {
    paperShellRef.current?.scrollTo({ top: 0, behavior: "auto" });
  }, [view, settings.activeProfileId]);

  const dictateProfile = state === "idle" ? activeProfile : profile;

  return (
    <div className="app-shell">
      <Sidebar
        view={view}
        settings={settings}
        historyCount={history.length}
        onView={setView}
        onSelectMode={selectMode}
        onAddMode={addMode}
        onDeleteMode={deleteMode}
        updateInfo={updateInfo}
        updateStatus={updateStatus}
        updateMessage={updateMessage}
        updateDismissed={updateDismissed}
        onInstallUpdate={() => void handleInstallUpdate()}
        onDismissUpdate={() => setUpdateDismissed(true)}
        dictate={{
          state,
          profile: dictateProfile,
          color: pigmentOf(settings.profiles, dictateProfile.id)?.hex ?? MODE_PIGMENTS[0].hex,
          meter,
          liveText,
          error,
          errorLog,
          logOpen: logOpen || state === "error",
          onToggle: () => void start(),
          onCancel: cancel,
          onOpenLog: () => setLogOpen(true),
          onDismissError: dismissError,
          onClearLog: () => { setErrorLog([]); dismissError(); },
        }}
      />
      <div className="paper-shell" ref={paperShellRef}>
        <WindowControls />
        {content}
      </div>
    </div>
  );
}

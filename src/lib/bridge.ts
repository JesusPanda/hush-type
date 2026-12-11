import { invoke } from "@tauri-apps/api/core";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AppSettings,
  HistoryItem,
  ModelOption,
  PipelineStage,
  ProviderSettings,
  ProviderTestResult,
  RecordingState,
  TranscriptionResult,
  UpdateInfo,
} from "../types";

const isTauri = () => "__TAURI_INTERNALS__" in window;

export async function loadSettings(): Promise<AppSettings | null> {
  if (!isTauri()) return null;
  return invoke<AppSettings>("load_settings");
}

export interface CredentialUpdate {
  profileId: string;
  stage: PipelineStage;
  apiKey: string;
}

export async function saveSettings(
  settings: AppSettings,
  credential?: CredentialUpdate,
): Promise<AppSettings> {
  if (!isTauri()) {
    localStorage.setItem("hushtype-settings", JSON.stringify(settings));
    return settings;
  }
  return invoke<AppSettings>("save_settings", {
    settings,
    profileId: credential?.profileId,
    stage: credential?.stage,
    apiKey: credential?.apiKey,
  });
}

export async function listModels(
  profileId: string,
  stage: PipelineStage,
  provider: ProviderSettings,
  apiKey?: string,
): Promise<ModelOption[]> {
  if (!isTauri()) return [];
  return invoke<ModelOption[]>("list_models", { profileId, stage, provider, apiKey });
}

/** Runs one stage with unsaved settings: transcription re-sends the last recording, cleanup sends sample text. */
export async function testProvider(
  profileId: string,
  stage: PipelineStage,
  provider: ProviderSettings,
  systemPrompt?: string,
): Promise<ProviderTestResult> {
  if (!isTauri()) throw new Error("Testing requests needs the desktop app.");
  return invoke<ProviderTestResult>("test_provider", { profileId, stage, provider, systemPrompt });
}

export async function transcribe(
  audio: Uint8Array,
  mimeType: string,
  profileId: string,
  cleanupEnabled: boolean,
): Promise<TranscriptionResult> {
  if (!isTauri()) {
    await new Promise((resolve) => setTimeout(resolve, 900));
    return {
      rawText: "This is a preview transcription recorded in browser mode.",
      finalText: cleanupEnabled
        ? "This is a processed preview transcription recorded in browser mode."
        : "This is a preview transcription recorded in browser mode.",
    };
  }
  return invoke<TranscriptionResult>("transcribe_audio", {
    audio: Array.from(audio),
    mimeType,
    profileId,
  });
}

/**
 * Opens a Gemini Transcribe Live session for a dictation that is starting. Pass the speech
 * settings on screen: they can be newer than the saved ones right after switching engines.
 */
/** Opens a live session. With `typeLive`, finished sentences are typed into the focused app as they arrive. */
export async function liveStart(profileId: string, provider: ProviderSettings, typeLive: boolean): Promise<number> {
  if (!isTauri()) throw new Error("Live transcription needs the desktop app.");
  return invoke<number>("live_start", { profileId, provider, typeLive });
}

/** Queues 16 kHz, 16-bit mono PCM for the session. */
export async function liveAudio(sessionId: number, chunk: Uint8Array): Promise<void> {
  if (!isTauri()) return;
  await invoke("live_audio", { sessionId, chunk: Array.from(chunk) });
}

/** Ends the turn, waits for the final transcript, and runs the second model. */
export async function liveFinish(sessionId: number, audio: Uint8Array, mimeType: string, profileId: string): Promise<TranscriptionResult> {
  return invoke<TranscriptionResult>("live_finish", { sessionId, audio: Array.from(audio), mimeType, profileId });
}

export async function liveCancel(sessionId: number): Promise<void> {
  if (!isTauri()) return;
  await invoke("live_cancel", { sessionId });
}

export interface LivePreview {
  sessionId: number;
  text: string;
}

/** The words Gemini Live has heard so far, as the user speaks. */
export async function onLiveTranscript(callback: (preview: LivePreview) => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => undefined;
  return listen<LivePreview>("live-transcript", (event) => callback(event.payload));
}

export async function pasteText(text: string): Promise<void> {
  if (!isTauri()) {
    await navigator.clipboard?.writeText(text);
    return;
  }
  await invoke("paste_text", { text });
}

export async function loadHistory(): Promise<HistoryItem[]> {
  if (!isTauri()) {
    return JSON.parse(localStorage.getItem("hushtype-history") ?? "[]") as HistoryItem[];
  }
  return invoke<HistoryItem[]>("load_history");
}

export async function saveHistory(items: HistoryItem[]): Promise<void> {
  if (!isTauri()) {
    localStorage.setItem("hushtype-history", JSON.stringify(items));
    return;
  }
  await invoke("save_history", { items });
}

/** Saves a recording whose transcription failed. Returns the file path, or null outside the desktop app. */
export async function saveFailedRecording(audio: Uint8Array, mimeType: string, fileStem: string): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string>("save_failed_recording", { audio: Array.from(audio), mimeType, fileStem });
}

/** Opens the failed-recordings folder, selecting `path` if given. */
export async function showFailedRecording(path?: string): Promise<void> {
  if (!isTauri()) return;
  await invoke("show_failed_recording", { path });
}

export async function onShortcut(callback: (profileId: string) => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => undefined;
  return listen<string>("dictation-shortcut", (event) => callback(event.payload));
}

export interface OverlayPayload {
  visible: boolean;
  state: RecordingState;
  profileName: string;
  cleanupEnabled: boolean;
  /** Pigment hex of the dictating mode. */
  color?: string;
}

export async function setOverlay(payload: OverlayPayload): Promise<void> {
  if (!isTauri()) return;
  await invoke("set_overlay", { payload });
}

export async function onCancelShortcut(callback: () => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => undefined;
  return listen("dictation-cancel", callback);
}

export async function onOverlayCancel(callback: () => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => undefined;
  return listen("overlay-cancel", callback);
}

export async function onOverlayState(callback: (payload: OverlayPayload) => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => undefined;
  return listen<OverlayPayload>("overlay-state", (event) => callback(event.payload));
}

export async function requestOverlayCancel(): Promise<void> {
  if (!isTauri()) return;
  await emit("overlay-cancel");
}

export async function startOverlayDrag(): Promise<void> {
  if (!isTauri()) return;
  await invoke("start_overlay_drag");
}

export async function checkForUpdates(): Promise<UpdateInfo | null> {
  if (!isTauri()) return null;
  return invoke<UpdateInfo>("check_for_updates");
}

export async function installUpdate(update: UpdateInfo): Promise<string> {
  if (!isTauri()) {
    window.open(update.releaseUrl, "_blank", "noopener,noreferrer");
    return "Opened release page.";
  }
  return invoke<string>("install_update", {
    expectedVersion: update.latestVersion,
  });
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauri()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke("open_external_url", { url });
}

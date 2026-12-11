import type { ReactNode } from "react";
import { AudioLines, Braces, Mic, MousePointer2, PenLine, RotateCcw, Trash2 } from "lucide-react";
import type { CredentialUpdate } from "../lib/bridge";
import type { RecorderMeterStore } from "../hooks/useRecorder";
import {
  DEFAULT_SYSTEM_PROMPT,
  MODE_PIGMENTS,
  isGeminiDedicatedTranscribe,
  isGeminiLiveSpeech,
  isNativeGeminiSpeech,
  pigmentFor,
  type AppSettings,
  type DictationProfile,
} from "../types";
import { jumpTo, pig, type SaveState } from "../ui/format";
import { SaveStatus, SelectField, ShortcutRecorder, SwitchRow } from "../components/kit";
import { ProviderEditor, providerLabel, providerShortLabel } from "../components/ProviderEditor";
import { DrillRow, SubmenuHead, useSubmenu, type DrillBadge } from "../components/Drill";
import { SensitivityControl } from "../components/SensitivityControl";

/** One step pinned to the margin rule. Its number sits on the rule itself. */
function Stage({ id, step, title, description, action, children, off }: {
  id: string;
  step: number;
  title: string;
  description: string;
  action?: ReactNode;
  children?: ReactNode;
  off?: boolean;
}) {
  return (
    <section className={`stage ${off ? "is-off" : ""}`} id={id} aria-labelledby={`${id}-title`}>
      <span className="stage-node" aria-hidden="true">{step}</span>
      <header className="stage-head">
        <div>
          <h2 id={`${id}-title`}>{title}</h2>
          <p>{description}</p>
        </div>
        {action}
      </header>
      {children && <div className="stage-body">{children}</div>}
    </section>
  );
}

const deliveryLabel = (profile: DictationProfile) =>
  !profile.pasteAfterDictation
    ? "History only"
    : isGeminiLiveSpeech(profile.transcription, "transcription") && profile.typeWhileSpeaking !== false && !profile.cleanupEnabled
      ? "Cursor, live"
      : "Cursor";

type ModeSub = "request" | "second" | "delivery";

/**
 * The route your voice takes, drawn as one strip: a sound wave runs into the first model,
 * and from there on the line is straight, because it carries text. Each stop opens its part.
 */
function Pipeline({ profile, onOpen }: { profile: DictationProfile; onOpen: (sub: ModeSub | null) => void }) {
  return (
    <nav className="pipeline" aria-label="How this mode works">
      <span className="pipe-end"><Mic size={14} strokeWidth={2} /><span>Microphone</span></span>
      <svg className="pipe-wave" viewBox="0 0 48 12" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 6 Q3 0 6 6 T12 6 T18 6 T24 6 T30 6 T36 6 T42 6 T48 6" />
      </svg>
      <button type="button" className="pipe-stage" onClick={() => onOpen(null)}>
        <small>Speech to text</small>
        <strong>{profile.transcription.model || "Choose a model"}</strong>
      </button>
      <i className={`pipe-line ${profile.cleanupEnabled ? "" : "is-bypass"}`} aria-hidden="true" />
      <button type="button" className={`pipe-stage ${profile.cleanupEnabled ? "" : "is-off"}`} onClick={() => onOpen("second")}>
        <small>Second model</small>
        <strong>{profile.cleanupEnabled ? profile.cleanup.model || "Choose a model" : "Skipped"}</strong>
      </button>
      <i className="pipe-line" aria-hidden="true" />
      <button type="button" className="pipe-end is-target" onClick={() => onOpen("delivery")}>
        <MousePointer2 size={13} strokeWidth={2} /><span>{deliveryLabel(profile)}</span>
      </button>
    </nav>
  );
}

const LANGUAGES: Array<[string, string]> = [
  ["auto", "Auto-detect"],
  ["en", "English"],
  ["it", "Italian"],
  ["es", "Spanish"],
  ["fr", "French"],
  ["de", "German"],
  ["pt", "Portuguese"],
  ["ja", "Japanese"],
  ["zh", "Chinese"],
];

const LANGUAGE_NAMES = new Map(LANGUAGES);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** "Gemini API · 2 extra params · WAV on": how Speech to text makes its call. */
const requestSummary = (profile: DictationProfile) => {
  const provider = profile.transcription;
  const parts: string[] = [];
  if (provider.format === "template") {
    const fields = provider.template.fields.filter((item) => item.key.trim()).length;
    parts.push(fields ? `Custom template · ${plural(fields, "param")}` : "Custom template");
  } else {
    parts.push(provider.provider === "gemini" ? "Gemini API" : "OpenAI-compatible");
    const extras = provider.extraParams.filter((item) => item.key.trim()).length;
    if (extras) parts.push(plural(extras, "extra param"));
  }
  if (provider.forceWav) parts.push("WAV on");
  return parts.join(" · ");
};

const requestBadge = (profile: DictationProfile): DrillBadge | null => {
  const endpoint = profile.transcription.format === "template" ? profile.transcription.template.url : profile.transcription.endpoint;
  if (!endpoint.trim()) return { text: "No endpoint", tone: "warn" };
  if (endpoint.includes("YOUR-RESOURCE")) return { text: "Endpoint needs a resource name", tone: "warn" };
  return null;
};

const typesLive = (profile: DictationProfile) =>
  isGeminiLiveSpeech(profile.transcription, "transcription") && profile.pasteAfterDictation && profile.typeWhileSpeaking !== false && !profile.cleanupEnabled;

/** "Auto-detect · Paste · -45 dB gate", or "Live typing · Auto-detect". */
const deliverySummary = (profile: DictationProfile) => {
  const language = LANGUAGE_NAMES.get(profile.language) ?? profile.language;
  if (typesLive(profile)) return `Live typing · ${language}`;
  return [
    language,
    profile.pasteAfterDictation ? "Paste" : "History only",
    profile.trimSilence ? `${profile.silenceThresholdDb} dB gate` : "No silence gate",
  ].join(" · ");
};

interface ModeViewProps {
  settings: AppSettings;
  saveState: SaveState;
  saveError: string;
  onSettings: (settings: AppSettings) => void;
  onSaveKey: (update: CredentialUpdate) => Promise<void>;
  onDelete: (id: string) => void;
  isRecording: boolean;
  meter: RecorderMeterStore;
}

export function ModeView({ settings, saveState, saveError, onSettings, onSaveKey, onDelete, isRecording, meter }: ModeViewProps) {
  const profile = settings.profiles.find((item) => item.id === settings.activeProfileId) ?? settings.profiles[0];
  const index = settings.profiles.indexOf(profile);
  const pigment = pigmentFor(profile, index);
  const updateProfile = (changes: Partial<DictationProfile>) =>
    onSettings({ ...settings, profiles: settings.profiles.map((item) => item.id === profile.id ? { ...item, ...changes } : item) });
  const geminiLive = isGeminiLiveSpeech(profile.transcription, "transcription");
  const { sub, open, back, rootRef } = useSubmenu<ModeSub>();
  const modeName = profile.name.trim() || "this mode";
  const status = <SaveStatus state={saveState} error={saveError} />;

  const secondSwitch = (
    <input
      type="checkbox"
      className="switch"
      aria-label="Run a second model"
      checked={profile.cleanupEnabled}
      onChange={(event) => updateProfile({ cleanupEnabled: event.target.checked })}
    />
  );

  if (sub === "request") {
    return (
      <main className="paper mode-page is-sub" style={pig(pigment.hex)} ref={rootRef}>
        <SubmenuHead
          parent={modeName}
          step={1}
          title="Request & testing"
          lede={`How Speech to text calls ${providerLabel(profile.transcription.provider)}: the request format, endpoints and extra fields. Send a test to check it works.`}
          status={status}
          onBack={back}
        />
        <div className="sub-body">
          <ProviderEditor section="request" profile={profile} stage="transcription" onChange={(transcription) => updateProfile({ transcription })} onSaveKey={onSaveKey} />
        </div>
      </main>
    );
  }

  if (sub === "second") {
    return (
      <main className="paper mode-page is-sub" style={pig(pigment.hex)} ref={rootRef}>
        <SubmenuHead
          parent={modeName}
          step={2}
          title="Second model"
          lede="Polishes, translates, formats or rewrites the transcript before it reaches the cursor."
          status={status}
          onBack={back}
        />
        <div className="sub-body">
          <div className="rows">
            <SwitchRow
              title="Run a second model"
              description={profile.cleanupEnabled ? "Every dictation in this mode goes through it." : "Off. The transcript goes straight to the cursor."}
              checked={profile.cleanupEnabled}
              onChange={(cleanupEnabled) => updateProfile({ cleanupEnabled })}
            />
          </div>
          {profile.cleanupEnabled
            ? (
              <div className="sub-section">
                <ProviderEditor profile={profile} stage="cleanup" onChange={(cleanup) => updateProfile({ cleanup })} onSaveKey={onSaveKey} />
                <label className="field-block">
                  <span>System instruction <small>Sent with every dictation in this mode.</small></span>
                  <textarea className="ruled" rows={8} value={profile.systemPrompt} onChange={(event) => updateProfile({ systemPrompt: event.target.value })} placeholder="Translate the transcript into concise, natural Italian. Return only the translation." />
                </label>
                <div className="prompt-meta">
                  <span className="tnum">{profile.systemPrompt.length.toLocaleString()} characters</span>
                  <button type="button" className="text-btn" onClick={() => updateProfile({ systemPrompt: DEFAULT_SYSTEM_PROMPT })}><RotateCcw size={12} /> Reset to default</button>
                </div>
              </div>
            )
            : <p className="sub-empty">Turn it on to strip filler words, translate, or reshape what you said with your own instruction.</p>}
        </div>
      </main>
    );
  }

  if (sub === "delivery") {
    return (
      <main className="paper mode-page is-sub" style={pig(pigment.hex)} ref={rootRef}>
        <SubmenuHead
          parent={modeName}
          step={3}
          title="Delivery & audio"
          lede="Where the words go, and how silence is handled."
          status={status}
          onBack={back}
        />
        <div className="sub-body">
          <div className="rows">
            <label className="row">
              <span className="row-text"><strong>Language</strong><small>Leave on auto-detect unless you only speak one language.</small></span>
              <SelectField compact value={profile.language} onChange={(language) => updateProfile({ language })} ariaLabel="Language">
                {LANGUAGES.map(([id, name]) => <option value={id} key={id}>{name}</option>)}
              </SelectField>
            </label>
            <SwitchRow
              title="Paste automatically"
              description="Puts the finished text at the cursor in the app you're using."
              checked={profile.pasteAfterDictation}
              onChange={(pasteAfterDictation) => updateProfile({ pasteAfterDictation })}
            />
            {geminiLive && profile.pasteAfterDictation && (
              <SwitchRow
                title="Type while speaking"
                description={profile.cleanupEnabled
                  ? "Off while a second model is on: its rewrite is pasted when you finish."
                  : "Each sentence is typed at the cursor as soon as you pause. Keep the target app focused until you finish."}
                disabled={profile.cleanupEnabled}
                checked={profile.typeWhileSpeaking !== false && !profile.cleanupEnabled}
                onChange={(typeWhileSpeaking) => updateProfile({ typeWhileSpeaking })}
              />
            )}
            <SensitivityControl
              enabled={profile.trimSilence}
              thresholdDb={profile.silenceThresholdDb}
              isRecording={isRecording}
              meter={meter}
              onEnabled={(trimSilence) => updateProfile({ trimSilence })}
              onThreshold={(silenceThresholdDb) => updateProfile({ silenceThresholdDb })}
            />
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="paper mode-page" style={pig(pigment.hex)} ref={rootRef}>
      <header className="page-head">
        <div className="title-row">
          {/* The highlight grows with the name: a hidden twin sizes the grid cell. */}
          <label className="mode-title" data-value={profile.name || "Name this mode"}>
            <input value={profile.name} onChange={(event) => updateProfile({ name: event.target.value })} placeholder="Name this mode" aria-label="Mode name" size={1} />
          </label>
          {status}
          {settings.profiles.length > 1 && (
            <button type="button" className="icon-btn danger" onClick={() => onDelete(profile.id)} title="Delete mode" aria-label="Delete mode"><Trash2 size={15} /></button>
          )}
        </div>
        <div className="mode-meta">
          <div className="meta-field">
            <span className="field-label">Hotkey</span>
            <ShortcutRecorder value={profile.shortcut} onChange={(shortcut) => updateProfile({ shortcut })} />
          </div>
          <div className="meta-field">
            <span className="field-label" id="pigment-label">Highlighter</span>
            <div className="pigments" role="radiogroup" aria-labelledby="pigment-label">
              {MODE_PIGMENTS.map((item) => (
                <button
                  type="button"
                  role="radio"
                  key={item.id}
                  aria-checked={item.id === pigment.id}
                  aria-label={item.name}
                  title={item.name}
                  style={pig(item.hex)}
                  onClick={() => updateProfile({ color: item.id })}
                />
              ))}
            </div>
          </div>
        </div>
        <Pipeline profile={profile} onOpen={(next) => (next ? open(next) : jumpTo("stage-speech"))} />
      </header>

      <div className="margin-ruled">
        <Stage id="stage-speech" step={1} title="Speech to text" description="Turns the recording into words.">
          <ProviderEditor section="basics" profile={profile} stage="transcription" onChange={(transcription) => updateProfile({ transcription })} onSaveKey={onSaveKey} />
          {isGeminiDedicatedTranscribe(profile.transcription, "transcription")
            ? (
              <label className="field-block">
                <span>Custom vocabulary <small>Names and terms to spell exactly, separated by commas or new lines. Sent as custom_vocabulary: up to 1,000 terms, best under 100.</small></span>
                <textarea className="ruled" rows={3} value={profile.transcriptionPrompt} onChange={(event) => updateProfile({ transcriptionPrompt: event.target.value })} placeholder="T3 Code, subagents, Claude Code, Tauri" />
              </label>
            )
            : isNativeGeminiSpeech(profile.transcription, "transcription")
              ? (
                <label className="field-block">
                  <span>Speech prompt and vocabulary <small>Optional names, jargon or style hints added to Gemini's transcription instruction.</small></span>
                  <textarea className="ruled" rows={3} value={profile.transcriptionPrompt} onChange={(event) => updateProfile({ transcriptionPrompt: event.target.value })} placeholder="T3 Code, subagents, Claude Code, Tauri" />
                </label>
              )
              : (
                <label className="field-block">
                  <span>Speech prompt <small>Optional vocabulary or style hint. Sent as the prompt field, or as {"{{prompt}}"} in custom requests.</small></span>
                  <textarea className="ruled" rows={3} value={profile.transcriptionPrompt} onChange={(event) => updateProfile({ transcriptionPrompt: event.target.value })} placeholder="HushType, Kubernetes, Tauri. Spell product names exactly like this." />
                </label>
              )}
          <div className="drills is-inset">
            <DrillRow
              id="request"
              icon={Braces}
              title="Request & testing"
              summary={requestSummary(profile)}
              badge={requestBadge(profile)}
              onOpen={() => open("request")}
            />
          </div>
        </Stage>

        <div className="drills is-stages">
          <DrillRow
            id="second"
            node={2}
            icon={PenLine}
            title="Second model"
            summary={profile.cleanupEnabled
              ? `${providerShortLabel(profile.cleanup.provider)} · ${profile.cleanup.model || "choose a model"}`
              : "Off. The transcript goes straight to the cursor."}
            badge={profile.cleanupEnabled && !profile.cleanup.apiKeySet ? { text: "Needs an API key", tone: "warn" } : null}
            control={secondSwitch}
            off={!profile.cleanupEnabled}
            onOpen={() => open("second")}
          />
          <DrillRow
            id="delivery"
            node={3}
            icon={AudioLines}
            title="Delivery & audio"
            summary={deliverySummary(profile)}
            onOpen={() => open("delivery")}
          />
        </div>
      </div>
    </main>
  );
}

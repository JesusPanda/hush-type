import { useCallback, useEffect, useRef, useState } from "react";
import { Check, RefreshCw } from "lucide-react";
import { listModels, type CredentialUpdate } from "../lib/bridge";
import {
  GEMINI_INTERACTIONS_ENDPOINT,
  GEMINI_LIVE_ENDPOINT,
  GEMINI_TRANSCRIBE_LIVE_MODEL,
  GEMINI_TRANSCRIBE_MODEL,
  TEMPLATE_PRESETS,
  applyTemplatePreset,
  isGeminiLiveModel,
  isGeminiThinkingStage,
  isNativeGeminiSpeech,
  providerDefaults,
  suggestedModelsFor,
  type DictationProfile,
  type ModelOption,
  type PipelineStage,
  type ProviderId,
  type ProviderSettings,
  type RequestFormat,
  type ThinkingLevel,
  type TranscribeMode,
} from "../types";
import { errorText } from "../ui/format";
import { Segmented, SelectField } from "./kit";
import { ExtraParamsEditor, TemplateEditor, TestPanel } from "./RequestEditor";

export const providerLabel = (provider: ProviderId) => ({
  groq: "Groq",
  cerebras: "Cerebras",
  gemini: "Google Gemini",
  openai: "OpenAI",
  "azure-speech": "Microsoft Azure Speech (MAI-Transcribe)",
  "azure-openai": "Azure OpenAI",
  deepgram: "Deepgram",
  anthropic: "Anthropic Claude",
  custom: "Custom API",
})[provider];

/**
 * Which part of the editor to draw. "basics" is what you set first (provider, model, key and
 * the Gemini pickers); "request" is how the call is made (format, endpoints, extra fields,
 * template) plus the test bench; "all" is both, in that order.
 */
export type ProviderEditorSection = "all" | "basics" | "request";

/** A short name for a summary line: "Google Gemini", but "Azure Speech" instead of the full product name. */
export const providerShortLabel = (provider: ProviderId) =>
  provider === "azure-speech" ? "Azure Speech" : provider === "custom" ? "Custom API" : providerLabel(provider);

interface ProviderEditorProps {
  profile: DictationProfile;
  stage: PipelineStage;
  onChange: (provider: ProviderSettings) => void;
  onSaveKey: (update: CredentialUpdate) => Promise<void>;
  section?: ProviderEditorSection;
}

export function ProviderEditor({ profile, stage, onChange, onSaveKey, section = "all" }: ProviderEditorProps) {
  const showBasics = section !== "request";
  const showRequest = section !== "basics";
  const provider = stage === "transcription" ? profile.transcription : profile.cleanup;
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<ModelOption[]>([]);
  const [modelsState, setModelsState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [modelsError, setModelsError] = useState("");
  const saveTimer = useRef<number | null>(null);
  const providerRef = useRef(provider);
  providerRef.current = provider;

  const refreshModels = useCallback(async (key?: string) => {
    setModelsState("loading"); setModelsError("");
    try { const found = await listModels(profile.id, stage, providerRef.current, key); setModels(found); setModelsState("ready"); }
    catch (cause) { setModelsError(errorText(cause)); setModelsState("error"); }
  }, [profile.id, stage]);

  const commitKey = useCallback((value: string) => {
    const key = value.trim();
    if (key.length < 4) return;
    const replacesExistingKey = providerRef.current.apiKeySet;
    setApiKey("");
    void onSaveKey({ profileId: profile.id, stage, apiKey: key }).then(() => {
      if (replacesExistingKey && providerRef.current.modelsEndpoint) void refreshModels(key);
    });
  }, [onSaveKey, profile.id, refreshModels, stage]);

  useEffect(() => {
    setModels([]); setModelsState("idle"); setModelsError(""); setApiKey("");
    // The request section never shows the model list, so it doesn't fetch one.
    if (showBasics && provider.apiKeySet && provider.modelsEndpoint) void refreshModels();
  }, [profile.id, provider.provider, provider.modelsEndpoint, provider.apiKeySet, refreshModels, showBasics]);

  useEffect(() => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    if (apiKey.trim().length < 4) return;
    saveTimer.current = window.setTimeout(() => commitKey(apiKey), 850);
    return () => { if (saveTimer.current) window.clearTimeout(saveTimer.current); };
  }, [apiKey, commitKey]);

  const changeProvider = (providerId: ProviderId) => {
    const defaults = providerDefaults(providerId, stage);
    if (defaults) onChange(defaults);
  };
  const changeFormat = (format: RequestFormat) => {
    if (format === provider.format) return;
    const template = provider.template;
    const isBlank = !template.headers.length && !template.fields.length && !template.body.trim();
    const generic = TEMPLATE_PRESETS[stage].find((preset) => preset.id === (stage === "transcription" ? "openai-multipart" : "openai-chat"));
    if (format === "template" && isBlank && generic) onChange(applyTemplatePreset(provider, generic));
    else onChange({ ...provider, format });
  };
  const options: ProviderId[] = stage === "transcription"
    ? ["groq", "gemini", "openai", "azure-speech", "azure-openai", "deepgram", "custom"]
    : ["cerebras", "gemini", "groq", "openai", "anthropic", "azure-openai", "custom"];
  const suggested = suggestedModelsFor(provider.provider, stage);
  const discovered = models.filter((model) => !suggested.some((item) => item.id === model.id));
  const listId = `models-${profile.id}-${stage}`;
  const geminiSpeech = stage === "transcription" && provider.provider === "gemini";

  const requestFormat = (
    <Segmented<RequestFormat>
      label="Request format"
      value={provider.format}
      onChange={changeFormat}
      options={[
        { id: "openai", label: geminiSpeech ? "Gemini API" : "OpenAI-compatible" },
        { id: "template", label: "Custom request" },
      ]}
    />
  );

  return (
    <div className="provider-editor">
      {showBasics && (
        <div className="form-grid">
          <label>
            <span>Provider</span>
            <SelectField value={provider.provider} onChange={(value) => changeProvider(value as ProviderId)}>
              {options.map((id) => <option value={id} key={id}>{providerLabel(id)}</option>)}
            </SelectField>
          </label>
          <label>
            <span>Model {modelsState === "ready" && <small className="ok"><Check size={11} strokeWidth={2.8} /> {models.length} available</small>}</span>
            <div className="model-combobox">
              <input
                list={listId}
                value={provider.model}
                onChange={(event) => onChange({ ...provider, model: event.target.value })}
                placeholder={modelsState === "loading" ? "Loading models…" : "Pick or type a model ID"}
              />
              <datalist id={listId}>
                {[...suggested, ...discovered].map((model) => <option value={model.id} key={model.id}>{model.name}</option>)}
              </datalist>
              <button
                type="button"
                className="icon-btn"
                onClick={() => void refreshModels(apiKey || undefined)}
                disabled={modelsState === "loading" || !provider.modelsEndpoint}
                title={provider.modelsEndpoint ? "Refresh available models" : "This provider has no models endpoint"}
                aria-label="Refresh available models"
              >
                <RefreshCw size={14} className={modelsState === "loading" ? "spinning" : ""} />
              </button>
            </div>
          </label>
          <label className={`span-two ${!provider.apiKeySet ? "needs-attention" : ""}`}>
            <span>
              API key{" "}
              {provider.apiKeySet
                ? <small className="ok"><Check size={11} strokeWidth={2.8} /> Saved in your system keychain. Type a new one to replace it.</small>
                : <small className="warn">Needed before this mode can run</small>}
            </span>
            <input
              type="password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              onBlur={() => commitKey(apiKey)}
              placeholder={provider.apiKeySet ? "••••••••••••••••" : `Paste your ${providerLabel(provider.provider)} key`}
              autoComplete="off"
            />
          </label>
          {section === "all" && requestFormat}
          {section === "all" && <EndpointFields provider={provider} onChange={onChange} />}
          {isNativeGeminiSpeech(provider, stage) && <GeminiEnginePicker provider={provider} onChange={onChange} />}
          {isNativeGeminiSpeech(provider, stage) && <GeminiModePicker value={provider.transcribeMode} onChange={(transcribeMode) => onChange({ ...provider, transcribeMode })} />}
          {isGeminiThinkingStage(provider) && <GeminiThinkingPicker model={provider.model} stage={stage} value={provider.thinkingLevel} onChange={(thinkingLevel) => onChange({ ...provider, thinkingLevel })} />}
          {section === "all" && stage === "transcription" && <WavSwitch provider={provider} onChange={onChange} />}
        </div>
      )}
      {showBasics && modelsState === "error" && <div className="models-message error">{modelsError}</div>}
      {section === "request" && (
        <div className="form-grid">
          {requestFormat}
          <EndpointFields provider={provider} onChange={onChange} />
          {stage === "transcription" && <WavSwitch provider={provider} onChange={onChange} />}
        </div>
      )}
      {showRequest && (provider.format === "template"
        ? <TemplateEditor provider={provider} stage={stage} onChange={onChange} onDetectedKey={setApiKey} />
        : <ExtraParamsEditor provider={provider} stage={stage} onChange={onChange} />)}
      {showRequest && <TestPanel profileId={profile.id} stage={stage} provider={provider} systemPrompt={profile.systemPrompt} />}
    </div>
  );
}

/** The API and models endpoints. */
function EndpointFields({ provider, onChange }: { provider: ProviderSettings; onChange: (provider: ProviderSettings) => void }) {
  return (
    <>
      <label className="span-two">
        <span>API endpoint {provider.endpoint.includes("YOUR-RESOURCE") && <small className="warn">Replace YOUR-RESOURCE with your resource name</small>}</span>
        <input className="code" spellCheck={false} value={provider.endpoint} onChange={(event) => onChange({ ...provider, endpoint: event.target.value })} />
      </label>
      <label className="span-two">
        <span>Models endpoint <small>Optional. Used to list the models you can pick.</small></span>
        <input className="code" spellCheck={false} value={provider.modelsEndpoint} onChange={(event) => onChange({ ...provider, modelsEndpoint: event.target.value })} />
      </label>
    </>
  );
}

/** Speech to text only: upload WAV even when the recorder produced WebM. */
function WavSwitch({ provider, onChange }: { provider: ProviderSettings; onChange: (provider: ProviderSettings) => void }) {
  return (
    <label className="span-two row switch-row inset">
      <span className="row-text">
        <strong>Always send WAV audio</strong>
        <small>For APIs that reject WebM (Microsoft MAI accepts WAV, MP3 and FLAC). Silence trimming already sends WAV.</small>
      </span>
      <input type="checkbox" className="switch" checked={provider.forceWav} onChange={(event) => onChange({ ...provider, forceWav: event.target.checked })} />
    </label>
  );
}

const GEMINI_MODES: Array<{ id: TranscribeMode; label: string; description: string }> = [
  {
    id: "smart",
    label: "Smart",
    description: "Removes fillers and false starts, keeps only your final self-correction, formats lists, numbers, dates and money, and applies spoken edits such as “delete the last sentence” or “make that a bulleted list”.",
  },
  {
    id: "verbatim",
    label: "Direct",
    description: "Verbatim: an exact word-for-word transcript. Keeps every “um”, repetition and false start, and treats spoken edits as words.",
  },
];

type GeminiEngine = "live" | "upload" | "general";

const GEMINI_ENGINES: Array<{ id: GeminiEngine; label: string; description: string }> = [
  {
    id: "live",
    label: "Transcribe Live 1",
    description: "Streams your voice while you talk and types each sentence at the cursor as soon as you pause; the rest lands about 0.4 s after you finish. No daily request cap; about $0.0064 per minute on the paid tier. Silence trimming and WAV conversion are skipped because audio streams as it is captured.",
  },
  {
    id: "upload",
    label: "Transcribe 1",
    description: "Uploads the clip when you finish dictating. Most accurate (2.2% WER), about $0.0032 per minute. Free tier: 300 requests a day.",
  },
  {
    id: "general",
    label: "General Gemini model",
    description: "A general multimodal model such as Gemini 4 Hydrogen, prompted to transcribe. Thinking tokens are billed, and it can answer instead of transcribe, so prefer a Transcribe model for plain dictation.",
  },
];

const geminiEngineOf = (model: string): GeminiEngine =>
  isGeminiLiveModel(model) ? "live" : model.trim().toLowerCase().includes("transcribe") ? "upload" : "general";

/** Switches between streaming, upload, and general-model Gemini speech to text. */
function GeminiEnginePicker({ provider, onChange }: { provider: ProviderSettings; onChange: (provider: ProviderSettings) => void }) {
  const engine = geminiEngineOf(provider.model);
  const active = GEMINI_ENGINES.find((item) => item.id === engine) ?? GEMINI_ENGINES[0];
  const choose = (next: GeminiEngine) => {
    if (next === engine) return;
    if (next === "live") onChange({ ...provider, model: GEMINI_TRANSCRIBE_LIVE_MODEL, endpoint: GEMINI_LIVE_ENDPOINT });
    else if (next === "upload") onChange({ ...provider, model: GEMINI_TRANSCRIBE_MODEL, endpoint: GEMINI_INTERACTIONS_ENDPOINT });
    else onChange({ ...provider, model: "gemini-4-hydrogen", endpoint: GEMINI_INTERACTIONS_ENDPOINT });
  };
  return <Segmented<GeminiEngine> label="Engine" value={engine} options={GEMINI_ENGINES} onChange={choose} hint={active.description} />;
}

/** Gemini Transcribe's two modes. */
function GeminiModePicker({ value, onChange }: { value: TranscribeMode; onChange: (mode: TranscribeMode) => void }) {
  const active = GEMINI_MODES.find((mode) => mode.id === value) ?? GEMINI_MODES[0];
  return <Segmented<TranscribeMode> label="Transcription mode" value={value} options={GEMINI_MODES} onChange={onChange} hint={active.description} />;
}

const GEMINI_THINKING_LEVELS: Array<{ id: ThinkingLevel; label: string; description: string }> = [
  { id: "minimal", label: "Minimal", description: "Fastest, near-off reasoning. Supported on Gemini 3 Flash and Flash-Lite models." },
  { id: "low", label: "Low", description: "Fast responses with light reasoning. Recommended for dictation and cleanup." },
  { id: "medium", label: "Medium", description: "Balanced speed and reasoning depth." },
  { id: "high", label: "High", description: "Deeper reasoning; slower to the first word." },
  { id: "xhigh", label: "Extra high", description: "Maximum reasoning depth; slowest. Supported on Gemini 4 Hydrogen and Neon." },
  { id: "default", label: "Auto", description: "Uses the model's own default thinking level without sending an override." },
];

const thinkingLevelWarning = (model: string, level: ThinkingLevel, stage: PipelineStage): string | null => {
  const id = model.trim().toLowerCase();
  if (!id) return null;
  if (level === "minimal" && stage === "transcription") {
    if (id.startsWith("gemini-4") || id.startsWith("gemini-3.8") || id.startsWith("gemini-3.7") || id.includes("-pro")) {
      return "This model doesn't support Minimal on the Interactions API. Use Low instead.";
    }
  }
  if (level === "xhigh" && id.startsWith("gemini-") && !id.includes("hydrogen") && !id.includes("neon")) {
    return "Only Gemini 4 Hydrogen and Neon models support Extra high.";
  }
  return null;
};

/** Thinking level for Gemini models (Interactions API and OpenAI-compatible chat). */
function GeminiThinkingPicker({ model, stage, value, onChange }: {
  model: string;
  stage: PipelineStage;
  value: ThinkingLevel;
  onChange: (level: ThinkingLevel) => void;
}) {
  const active = GEMINI_THINKING_LEVELS.find((level) => level.id === value) ?? GEMINI_THINKING_LEVELS[1];
  const warning = thinkingLevelWarning(model, value, stage);
  return (
    <Segmented<ThinkingLevel>
      label="Thinking level"
      value={value}
      options={GEMINI_THINKING_LEVELS}
      onChange={onChange}
      hint={warning ?? active.description}
      warn={!!warning}
    />
  );
}

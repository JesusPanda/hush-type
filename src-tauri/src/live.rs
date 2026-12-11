//! Gemini Transcribe Live: streams 16 kHz PCM over the Live API WebSocket while the user speaks.
//!
//! A session is opened when recording starts. Audio chunks are queued on a channel. While the
//! WebSocket is still connecting they wait in the queue, so the first words are never clipped.
//! Turn boundaries are manual: starting a dictation sends `activityStart` and finishing it sends
//! `activityEnd`. That matches hotkey dictation and is what Smart mode recommends.

use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::{
    sync::{mpsc, oneshot},
    time::{sleep_until, timeout, Instant},
};
use tokio_tungstenite::tungstenite::Message;

pub const DEFAULT_LIVE_ENDPOINT: &str = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
pub const PCM_MIME_TYPE: &str = "audio/pcm;rate=16000";
pub const PCM_SAMPLE_RATE: u32 = 16_000;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const SETUP_TIMEOUT: Duration = Duration::from_secs(15);
/// The longest wait for the final transcript after the hotkey is released.
const FINAL_TIMEOUT: Duration = Duration::from_secs(12);
/// After the turn ends, a final transcript followed by this much silence from the server means done.
const QUIET_AFTER_FINAL: Duration = Duration::from_millis(600);
/// After the turn ends, any other message (or none) followed by this much silence means done when text exists.
const QUIET_AFTER_OTHER: Duration = Duration::from_millis(1_500);
/// Server messages kept for the test panel's raw response view.
const LOG_LIMIT: usize = 40;

#[derive(Debug, Clone)]
pub struct LiveConfig {
    pub endpoint: String,
    pub api_key: String,
    pub model: String,
    /// `true` for Smart (cleanup, formatting, voice editing), `false` for Verbatim.
    pub smart: bool,
    pub language_codes: Vec<String>,
    pub vocabulary: Vec<String>,
    /// `(path, value)` pairs merged into the setup message, e.g. `setup.inputAudioTranscription.sourceText`.
    pub extra: Vec<(String, Value)>,
}

pub enum Command {
    Audio(Vec<u8>),
    Finish,
    Cancel,
}

#[derive(Debug, Clone)]
pub struct LiveOutcome {
    pub text: String,
    /// Recent server messages, newest last.
    pub log: Vec<String>,
}

/// Cancels a session immediately, ahead of any audio still queued, at any stage.
#[derive(Default)]
pub struct CancelFlag {
    flag: std::sync::atomic::AtomicBool,
    notify: tokio::sync::Notify,
}

impl CancelFlag {
    pub fn cancel(&self) {
        self.flag.store(true, std::sync::atomic::Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.flag.load(std::sync::atomic::Ordering::SeqCst)
    }

    async fn cancelled(&self) {
        loop {
            let notified = self.notify.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }
}

pub struct LiveHandle {
    pub id: u64,
    pub profile_id: String,
    tx: mpsc::UnboundedSender<Command>,
    cancel: std::sync::Arc<CancelFlag>,
    result: Option<oneshot::Receiver<Result<LiveOutcome, String>>>,
}

impl LiveHandle {
    pub fn send_audio(&self, chunk: Vec<u8>) {
        if !self.cancel.is_cancelled() {
            let _ = self.tx.send(Command::Audio(chunk));
        }
    }

    pub fn cancel(&self) {
        self.cancel.cancel();
        let _ = self.tx.send(Command::Cancel);
    }

    /// A handle that can still cancel the session after `finish` has taken ownership of it.
    pub fn cancel_flag(&self) -> std::sync::Arc<CancelFlag> {
        self.cancel.clone()
    }

    /// Ends the turn and waits for the final transcript.
    pub async fn finish(mut self) -> Result<LiveOutcome, String> {
        let _ = self.tx.send(Command::Finish);
        let result = self
            .result
            .take()
            .ok_or_else(|| "This live session was already finished.".to_string())?;
        match timeout(FINAL_TIMEOUT + Duration::from_secs(20), result).await {
            Ok(Ok(outcome)) => outcome,
            Ok(Err(_)) => Err("The live session ended unexpectedly.".into()),
            Err(_) => Err("Gemini Live did not return a transcript in time.".into()),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LivePreview {
    session_id: u64,
    text: String,
}

/// Opens a session in the background and returns at once. Audio sent before the socket is
/// ready is queued, not dropped.
pub fn spawn(
    id: u64,
    profile_id: String,
    config: LiveConfig,
    app: Option<AppHandle>,
) -> LiveHandle {
    let (tx, rx) = mpsc::unbounded_channel();
    let (result_tx, result_rx) = oneshot::channel();
    let cancel = std::sync::Arc::new(CancelFlag::default());
    let task_cancel = cancel.clone();
    tauri::async_runtime::spawn(async move {
        let key = config.api_key.clone();
        let outcome = run(id, config, rx, app, task_cancel)
            .await
            .map_err(|error| sanitize(&error, &key));
        let _ = result_tx.send(outcome);
    });
    LiveHandle {
        id,
        profile_id,
        tx,
        cancel,
        result: Some(result_rx),
    }
}

/// Streams a complete recording through a live session, for tests and re-sends.
pub async fn transcribe_pcm(config: LiveConfig, pcm: &[u8]) -> Result<LiveOutcome, String> {
    let (tx, rx) = mpsc::unbounded_channel();
    // 100 ms of 16-bit mono audio at 16 kHz.
    for chunk in pcm.chunks(3_200) {
        let _ = tx.send(Command::Audio(chunk.to_vec()));
    }
    let _ = tx.send(Command::Finish);
    let key = config.api_key.clone();
    let cancel = std::sync::Arc::new(CancelFlag::default());
    match timeout(FINAL_TIMEOUT + Duration::from_secs(20), run(0, config, rx, None, cancel)).await {
        Ok(outcome) => outcome.map_err(|error| sanitize(&error, &key)),
        Err(_) => Err("Gemini Live did not return a transcript in time.".into()),
    }
}

pub fn setup_message(config: &LiveConfig) -> Value {
    let model = config.model.trim();
    let model = if model.starts_with("models/") {
        model.to_string()
    } else {
        format!("models/{model}")
    };
    let mut transcription = json!({
        "languageCodes": config.language_codes,
        "mode": if config.smart { "SMART" } else { "VERBATIM" },
    });
    if !config.vocabulary.is_empty() {
        transcription["customVocabulary"] = json!(config.vocabulary);
    }
    let mut message = json!({
        "setup": {
            "model": model,
            "generationConfig": { "responseModalities": ["TEXT"] },
            "inputAudioTranscription": transcription,
            "realtimeInputConfig": { "automaticActivityDetection": { "disabled": true } },
        }
    });
    for (path, value) in &config.extra {
        crate::set_json_path(&mut message, path, value.clone());
    }
    message
}

fn socket_url(config: &LiveConfig) -> String {
    let endpoint = config.endpoint.trim();
    let base = if endpoint.starts_with("wss://") || endpoint.starts_with("ws://") {
        endpoint
    } else {
        DEFAULT_LIVE_ENDPOINT
    };
    let separator = if base.contains('?') { '&' } else { '?' };
    format!("{base}{separator}key={}", config.api_key.trim())
}

fn sanitize(message: &str, key: &str) -> String {
    let key = key.trim();
    if key.len() < 4 {
        message.to_string()
    } else {
        message.replace(key, "•••")
    }
}

/// Accumulates transcript segments. Verbatim finals are appended; Smart finals are the whole
/// session text so far and replace what came before.
#[derive(Default)]
struct Transcript {
    smart: bool,
    committed: String,
    interim: String,
}

impl Transcript {
    fn push_final(&mut self, text: &str) {
        self.interim.clear();
        if self.smart {
            self.committed = text.trim().to_string();
        } else {
            let text = text.trim();
            if text.is_empty() {
                return;
            }
            if !self.committed.is_empty() && !self.committed.ends_with(char::is_whitespace) {
                self.committed.push(' ');
            }
            self.committed.push_str(text);
        }
    }

    fn preview(&self) -> String {
        match (self.committed.is_empty(), self.interim.trim().is_empty()) {
            (_, true) => self.committed.clone(),
            (true, false) => self.interim.trim().to_string(),
            (false, false) => format!("{} {}", self.committed, self.interim.trim()),
        }
    }

    fn text(&self) -> String {
        self.committed.trim().to_string()
    }
}

enum Event {
    SetupComplete,
    Interim(String),
    Final(String),
    TurnComplete,
    Other,
}

fn parse_server_message(raw: &str) -> Result<Vec<Event>, String> {
    let value: Value = serde_json::from_str(raw)
        .map_err(|error| format!("Gemini Live sent unreadable data: {error}"))?;
    if let Some(error) = value.get("error") {
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| error.to_string());
        return Err(format!("Gemini Live error: {message}"));
    }
    let mut events = Vec::new();
    if value.get("setupComplete").is_some() {
        events.push(Event::SetupComplete);
    }
    if let Some(content) = value.get("serverContent") {
        let text_of = |key: &str| {
            content
                .get(key)
                .and_then(|item| item.get("text"))
                .and_then(Value::as_str)
                .map(str::to_string)
        };
        if let Some(text) = text_of("interimInputTranscription") {
            events.push(Event::Interim(text));
        }
        if let Some(text) = text_of("inputTranscription") {
            events.push(Event::Final(text));
        }
        if content.get("turnComplete").and_then(Value::as_bool) == Some(true) {
            events.push(Event::TurnComplete);
        }
    }
    if events.is_empty() {
        events.push(Event::Other);
    }
    Ok(events)
}

fn close_reason(frame: Option<&tokio_tungstenite::tungstenite::protocol::CloseFrame>) -> String {
    match frame {
        Some(frame) if !frame.reason.trim().is_empty() => {
            format!("{} ({})", frame.reason.trim(), u16::from(frame.code))
        }
        Some(frame) => format!("code {}", u16::from(frame.code)),
        None => "no reason given".into(),
    }
}

fn remember(log: &mut Vec<String>, raw: &str) {
    if log.len() >= LOG_LIMIT {
        log.remove(0);
    }
    log.push(raw.chars().take(600).collect());
}

async fn run(
    id: u64,
    config: LiveConfig,
    mut rx: mpsc::UnboundedReceiver<Command>,
    app: Option<AppHandle>,
    cancel: std::sync::Arc<CancelFlag>,
) -> Result<LiveOutcome, String> {
    const CANCELLED: &str = "Cancelled.";
    let connect = timeout(CONNECT_TIMEOUT, tokio_tungstenite::connect_async(socket_url(&config)));
    let (socket, _) = tokio::select! {
        biased;
        _ = cancel.cancelled() => return Err(CANCELLED.into()),
        connected = connect => connected
            .map_err(|_| "Timed out connecting to Gemini Live.".to_string())?
            .map_err(|error| format!("Could not connect to Gemini Live: {error}"))?,
    };
    let (mut sink, mut stream) = socket.split();
    let send = |value: Value| Message::Text(value.to_string().into());

    sink.send(send(setup_message(&config)))
        .await
        .map_err(|error| format!("Could not start the Gemini Live session: {error}"))?;

    let mut log = Vec::new();
    // Wait for the handshake. Audio keeps queueing on the channel meanwhile.
    let setup_deadline = Instant::now() + SETUP_TIMEOUT;
    loop {
        let message = tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                let _ = timeout(Duration::from_millis(300), sink.send(Message::Close(None))).await;
                return Err(CANCELLED.into());
            }
            message = stream.next() => message,
            _ = sleep_until(setup_deadline) => return Err("Gemini Live did not acknowledge the session setup.".into()),
        };
        match message {
            Some(Ok(Message::Text(text))) => {
                remember(&mut log, text.as_str());
                if parse_server_message(text.as_str())?
                    .iter()
                    .any(|event| matches!(event, Event::SetupComplete))
                {
                    break;
                }
            }
            Some(Ok(Message::Binary(bytes))) => {
                let text = String::from_utf8_lossy(&bytes).to_string();
                remember(&mut log, &text);
                if parse_server_message(&text)?
                    .iter()
                    .any(|event| matches!(event, Event::SetupComplete))
                {
                    break;
                }
            }
            Some(Ok(Message::Close(frame))) => {
                return Err(format!(
                    "Gemini Live refused the session: {}",
                    close_reason(frame.as_ref())
                ))
            }
            Some(Ok(_)) => {}
            Some(Err(error)) => return Err(format!("Gemini Live connection failed: {error}")),
            None => return Err("Gemini Live closed the connection during setup.".into()),
        }
    }

    sink.send(send(json!({ "realtimeInput": { "activityStart": {} } })))
        .await
        .map_err(|error| format!("Gemini Live connection failed: {error}"))?;

    let engine = base64::engine::general_purpose::STANDARD;
    let mut transcript = Transcript {
        smart: config.smart,
        ..Transcript::default()
    };
    let mut finishing = false;
    let mut hard_deadline = Instant::now() + Duration::from_secs(24 * 60 * 60);
    let mut quiet_deadline: Option<Instant> = None;
    let mut last_preview = String::new();

    let outcome = loop {
        let quiet = quiet_deadline.unwrap_or(hard_deadline);
        tokio::select! {
            // Cancellation wins over queued audio, so nothing more is sent once the user cancels.
            biased;
            _ = cancel.cancelled() => break Err(CANCELLED.into()),
            command = rx.recv(), if !finishing => match command {
                Some(Command::Audio(chunk)) => {
                    if chunk.is_empty() { continue; }
                    let message = json!({ "realtimeInput": { "audio": { "data": engine.encode(&chunk), "mimeType": PCM_MIME_TYPE } } });
                    if let Err(error) = sink.send(send(message)).await {
                        break Err(format!("Gemini Live connection failed while streaming: {error}"));
                    }
                }
                Some(Command::Finish) => {
                    if let Err(error) = sink.send(send(json!({ "realtimeInput": { "activityEnd": {} } }))).await {
                        break Err(format!("Gemini Live connection failed: {error}"));
                    }
                    finishing = true;
                    hard_deadline = Instant::now() + FINAL_TIMEOUT;
                    quiet_deadline = Some(Instant::now() + QUIET_AFTER_OTHER);
                }
                Some(Command::Cancel) | None => break Err(CANCELLED.into()),
            },
            message = stream.next() => {
                let raw = match message {
                    Some(Ok(Message::Text(text))) => text.to_string(),
                    Some(Ok(Message::Binary(bytes))) => String::from_utf8_lossy(&bytes).to_string(),
                    Some(Ok(Message::Ping(data))) => { let _ = sink.send(Message::Pong(data)).await; continue; }
                    Some(Ok(Message::Close(frame))) => {
                        if finishing && !transcript.text().is_empty() { break Ok(()); }
                        break Err(format!("Gemini Live closed the connection: {}", close_reason(frame.as_ref())));
                    }
                    Some(Ok(_)) => continue,
                    Some(Err(error)) => {
                        if finishing && !transcript.text().is_empty() { break Ok(()); }
                        break Err(format!("Gemini Live connection failed: {error}"));
                    }
                    None => {
                        if finishing && !transcript.text().is_empty() { break Ok(()); }
                        break Err("Gemini Live closed the connection before the transcript arrived.".into());
                    }
                };
                remember(&mut log, &raw);
                let events = match parse_server_message(&raw) {
                    Ok(events) => events,
                    Err(error) => break Err(error),
                };
                let mut done = false;
                for event in events {
                    match event {
                        Event::Interim(text) => {
                            transcript.interim = text;
                            if finishing { quiet_deadline = Some(Instant::now() + QUIET_AFTER_OTHER); }
                        }
                        Event::Final(text) => {
                            transcript.push_final(&text);
                            if finishing { quiet_deadline = Some(Instant::now() + QUIET_AFTER_FINAL); }
                        }
                        Event::TurnComplete if finishing => done = true,
                        _ => {
                            if finishing { quiet_deadline = Some(Instant::now() + QUIET_AFTER_OTHER); }
                        }
                    }
                }
                if let Some(app) = &app {
                    let preview = transcript.preview();
                    if preview != last_preview {
                        last_preview = preview.clone();
                        let _ = app.emit("live-transcript", LivePreview { session_id: id, text: preview });
                    }
                }
                if done { break Ok(()); }
            },
            _ = sleep_until(quiet), if finishing && quiet_deadline.is_some() => {
                if !transcript.text().is_empty() { break Ok(()); }
                // Nothing yet: keep waiting until the hard deadline.
                quiet_deadline = None;
            },
            _ = sleep_until(hard_deadline), if finishing => {
                if !transcript.text().is_empty() { break Ok(()); }
                break Err("Gemini Live returned no transcript. Was anything said?".into());
            },
        }
    };

    let _ = timeout(Duration::from_millis(300), sink.send(Message::Close(None))).await;
    outcome?;
    let text = transcript.text();
    if text.is_empty() {
        return Err("Gemini Live returned an empty transcript.".into());
    }
    Ok(LiveOutcome { text, log })
}

/// Returns the PCM samples of a 16 kHz, mono, 16-bit WAV file, or `None` for anything else.
pub fn wav_pcm16_mono_16k(bytes: &[u8]) -> Option<&[u8]> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let mut offset = 12;
    let mut format_ok = false;
    while offset + 8 <= bytes.len() {
        let id = &bytes[offset..offset + 4];
        let size = u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into().ok()?) as usize;
        let body_start = offset + 8;
        let body_end = body_start.checked_add(size)?.min(bytes.len());
        let body = &bytes[body_start..body_end];
        if id == b"fmt " && body.len() >= 16 {
            let format = u16::from_le_bytes([body[0], body[1]]);
            let channels = u16::from_le_bytes([body[2], body[3]]);
            let rate = u32::from_le_bytes([body[4], body[5], body[6], body[7]]);
            let bits = u16::from_le_bytes([body[14], body[15]]);
            format_ok = format == 1 && channels == 1 && rate == PCM_SAMPLE_RATE && bits == 16;
        } else if id == b"data" {
            return format_ok.then_some(body);
        }
        offset = body_start + size + (size & 1);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(smart: bool) -> LiveConfig {
        LiveConfig {
            endpoint: "https://generativelanguage.googleapis.com/v1beta/interactions".into(),
            api_key: "secret-key".into(),
            model: "gemini-transcribe-live-1".into(),
            smart,
            language_codes: vec!["en-US".into()],
            vocabulary: vec!["HushType".into()],
            extra: vec![(
                "setup.inputAudioTranscription.sourceText".into(),
                json!("Earlier text"),
            )],
        }
    }

    #[test]
    fn setup_message_uses_manual_turns_mode_and_vocabulary() {
        let message = setup_message(&config(true));
        let setup = &message["setup"];
        assert_eq!(setup["model"], "models/gemini-transcribe-live-1");
        assert_eq!(setup["generationConfig"]["responseModalities"], json!(["TEXT"]));
        assert_eq!(setup["inputAudioTranscription"]["mode"], "SMART");
        assert_eq!(setup["inputAudioTranscription"]["languageCodes"], json!(["en-US"]));
        assert_eq!(setup["inputAudioTranscription"]["customVocabulary"], json!(["HushType"]));
        assert_eq!(setup["inputAudioTranscription"]["sourceText"], "Earlier text");
        assert_eq!(
            setup["realtimeInputConfig"]["automaticActivityDetection"]["disabled"],
            true
        );
        let verbatim = setup_message(&LiveConfig { vocabulary: vec![], ..config(false) });
        assert_eq!(verbatim["setup"]["inputAudioTranscription"]["mode"], "VERBATIM");
        assert!(verbatim["setup"]["inputAudioTranscription"].get("customVocabulary").is_none());
    }

    #[test]
    fn socket_url_falls_back_to_the_live_endpoint() {
        assert_eq!(
            socket_url(&config(true)),
            format!("{DEFAULT_LIVE_ENDPOINT}?key=secret-key")
        );
        let custom = LiveConfig { endpoint: "wss://example.test/ws?alt=1".into(), ..config(true) };
        assert_eq!(socket_url(&custom), "wss://example.test/ws?alt=1&key=secret-key");
        assert_eq!(sanitize("bad key secret-key", "secret-key"), "bad key •••");
    }

    #[test]
    fn transcript_appends_verbatim_and_replaces_smart() {
        let mut verbatim = Transcript { smart: false, ..Transcript::default() };
        verbatim.push_final("Hello there.");
        verbatim.interim = "how are".into();
        assert_eq!(verbatim.preview(), "Hello there. how are");
        verbatim.push_final("How are you?");
        assert_eq!(verbatim.text(), "Hello there. How are you?");

        let mut smart = Transcript { smart: true, ..Transcript::default() };
        smart.push_final("Hello there.");
        smart.push_final("Hello there. How are you?");
        assert_eq!(smart.text(), "Hello there. How are you?");
    }

    #[test]
    fn server_messages_map_to_events() {
        let events = parse_server_message(
            r#"{"serverContent":{"interimInputTranscription":{"text":"hel"},"inputTranscription":{"text":"Hello."},"turnComplete":true}}"#,
        )
        .unwrap();
        assert!(matches!(events[0], Event::Interim(ref text) if text == "hel"));
        assert!(matches!(events[1], Event::Final(ref text) if text == "Hello."));
        assert!(matches!(events[2], Event::TurnComplete));
        assert!(matches!(parse_server_message(r#"{"setupComplete":{}}"#).unwrap()[0], Event::SetupComplete));
        assert!(parse_server_message(r#"{"error":{"message":"API key not valid"}}"#).is_err());
    }

    #[test]
    fn reads_pcm_from_16k_mono_wav_only() {
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&40u32.to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&16_000u32.to_le_bytes());
        wav.extend_from_slice(&32_000u32.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&4u32.to_le_bytes());
        wav.extend_from_slice(&[1, 0, 2, 0]);
        assert_eq!(wav_pcm16_mono_16k(&wav), Some(&[1u8, 0, 2, 0][..]));
        wav[24..28].copy_from_slice(&44_100u32.to_le_bytes());
        assert_eq!(wav_pcm16_mono_16k(&wav), None);
        assert_eq!(wav_pcm16_mono_16k(b"not audio"), None);
    }
}

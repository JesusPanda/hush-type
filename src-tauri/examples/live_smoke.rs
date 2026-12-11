//! Streams a 16 kHz mono WAV through Gemini Transcribe Live at real-time speed, then prints the
//! transcript, how long the final text took after the turn ended, and the server timeline.
//!
//! GEMINI_API_KEY=… cargo run --example live_smoke -- path/to/16k-mono.wav [smart|verbatim] [manual|auto] [model]

use hush_type_lib::live::{run_session, wav_pcm16_mono_16k, Command, LiveConfig};
use std::time::{Duration, Instant};

fn tail(text: &str, max: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    chars[chars.len().saturating_sub(max)..].iter().collect()
}

fn main() {
    let key = std::env::var("GEMINI_API_KEY").expect("set GEMINI_API_KEY");
    let mut args = std::env::args().skip(1);
    let path = args.next().expect("pass a 16 kHz mono WAV path");
    let smart = args.next().as_deref() != Some("verbatim");
    let auto_activity = args.next().as_deref() == Some("auto");
    let model = args.next().unwrap_or_else(|| "gemini-transcribe-live-1".into());
    let wav = std::fs::read(&path).expect("read the WAV file");
    let pcm = wav_pcm16_mono_16k(&wav).expect("the WAV must be 16 kHz, mono, 16-bit").to_vec();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    let config = LiveConfig {
        endpoint: String::new(),
        api_key: key,
        model,
        smart,
        language_codes: Vec::new(),
        vocabulary: vec!["HushType".into()],
        extra: Vec::new(),
        auto_activity,
    };
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let started = Instant::now();
    let finished_at = std::sync::Arc::new(std::sync::Mutex::new(None::<Instant>));
    let finished = finished_at.clone();
    // Feed 100 ms chunks every 100 ms, like a microphone.
    runtime.spawn(async move {
        for chunk in pcm.chunks(3_200) {
            let _ = tx.send(Command::Audio(chunk.to_vec()));
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        *finished.lock().unwrap() = Some(Instant::now());
        let _ = tx.send(Command::Finish);
    });
    let outcome = runtime.block_on(run_session(config, rx));
    let done = Instant::now();
    let after_finish = finished_at.lock().unwrap().map(|at| done - at);
    println!(
        "mode={} turns={} total={:?} after_finish={:?}",
        if smart { "SMART" } else { "VERBATIM" },
        if auto_activity { "auto" } else { "manual" },
        done - started,
        after_finish
    );
    match outcome {
        Ok(outcome) => {
            println!("TEXT: {}", outcome.text);
            let mut last_interim = String::new();
            for line in outcome.log {
                let (time, raw) = line.split_once(' ').unwrap_or(("", &line));
                let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) else {
                    println!("  {time:>8} {raw}");
                    continue;
                };
                let content = &value["serverContent"];
                if let Some(text) = content["interimInputTranscription"]["text"].as_str() {
                    // Only print interim updates that changed, to keep the timeline short.
                    if text != last_interim {
                        println!("  {time:>8} interim: …{}", tail(text, 70));
                        last_interim = text.to_string();
                    }
                }
                if let Some(text) = content["inputTranscription"]["text"].as_str() {
                    println!("  {time:>8} FINAL:   {}", tail(text, 90));
                }
                if content["turnComplete"].as_bool() == Some(true) {
                    println!("  {time:>8} turnComplete");
                }
                if value.get("serverContent").is_none() {
                    println!("  {time:>8} other: {}", tail(&value.to_string(), 80));
                }
            }
        }
        Err(error) => {
            println!("FAILED: {error}");
            std::process::exit(1);
        }
    }
}

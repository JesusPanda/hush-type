//! Streams a 16 kHz mono WAV through Gemini Transcribe Live in Smart and Verbatim modes.
//!
//! GEMINI_API_KEY=… cargo run --example live_smoke -- path/to/16k-mono.wav [model]

use hush_type_lib::live::{transcribe_pcm, wav_pcm16_mono_16k, LiveConfig};
use std::time::Instant;

fn main() {
    let key = std::env::var("GEMINI_API_KEY").expect("set GEMINI_API_KEY");
    let mut args = std::env::args().skip(1);
    let path = args.next().expect("pass a 16 kHz mono WAV path");
    let model = args.next().unwrap_or_else(|| "gemini-transcribe-live-1".into());
    let wav = std::fs::read(&path).expect("read the WAV file");
    let pcm = wav_pcm16_mono_16k(&wav).expect("the WAV must be 16 kHz, mono, 16-bit");
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    let mut failed = false;
    for smart in [true, false] {
        let config = LiveConfig {
            endpoint: String::new(),
            api_key: key.clone(),
            model: model.clone(),
            smart,
            language_codes: Vec::new(),
            vocabulary: vec!["HushType".into()],
            extra: Vec::new(),
        };
        let label = if smart { "SMART" } else { "VERBATIM" };
        let started = Instant::now();
        match runtime.block_on(transcribe_pcm(config, pcm)) {
            Ok(outcome) => println!("{label} ({:?}): {}", started.elapsed(), outcome.text),
            Err(error) => {
                failed = true;
                println!("{label} FAILED ({:?}): {error}", started.elapsed());
            }
        }
    }
    if failed {
        std::process::exit(1);
    }
}

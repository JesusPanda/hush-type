//! Types a growing transcript into whichever app has focus, while the user is still speaking.
//!
//! The typer remembers what it has typed. Each update is a new full text: it backspaces over the
//! part that changed and types the rest, so Smart mode can rewrite earlier words (punctuation,
//! "scratch that") without leaving stale text behind. Edits run in order on one thread.

use enigo::{Direction, Enigo, Key, Keyboard, Settings};
use std::{
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

enum Message {
    Set(String),
    Flush(mpsc::Sender<Result<(), String>>),
}

pub struct LiveTyper {
    tx: mpsc::Sender<Message>,
}

impl LiveTyper {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel();
        thread::Builder::new()
            .name("hushtype-live-typer".into())
            .spawn(move || run(rx))
            .expect("could not start the typing thread");
        Self { tx }
    }

    /// Makes the typed text match `text` when the thread gets to it.
    pub fn set(&self, text: &str) {
        let _ = self.tx.send(Message::Set(text.to_string()));
    }

    /// Makes the typed text match `text` and waits until it does.
    pub fn finish(&self, text: &str) -> Result<(), String> {
        let (reply_tx, reply_rx) = mpsc::channel();
        self.set(text);
        self.tx
            .send(Message::Flush(reply_tx))
            .map_err(|_| "The typing thread stopped.".to_string())?;
        reply_rx
            .recv_timeout(Duration::from_secs(15))
            .map_err(|_| "Typing the transcript took too long.".to_string())?
    }
}

fn run(rx: mpsc::Receiver<Message>) {
    let mut typed = String::new();
    let mut enigo: Option<Enigo> = None;
    let mut error: Option<String> = None;
    while let Ok(message) = rx.recv() {
        match message {
            Message::Set(mut target) => {
                // Only the newest text matters when several updates are waiting.
                let mut flush = None;
                while let Ok(next) = rx.try_recv() {
                    match next {
                        Message::Set(text) => target = text,
                        Message::Flush(reply) => {
                            flush = Some(reply);
                            break;
                        }
                    }
                }
                if error.is_none() {
                    if let Err(cause) = apply(&mut enigo, &mut typed, &target) {
                        error = Some(cause);
                    }
                }
                if let Some(reply) = flush {
                    let _ = reply.send(error.clone().map_or(Ok(()), Err));
                }
            }
            Message::Flush(reply) => {
                let _ = reply.send(error.clone().map_or(Ok(()), Err));
            }
        }
    }
}

/// What to erase and what to type to turn `typed` into `target`.
fn edit(typed: &str, target: &str) -> (usize, String) {
    let shared = typed
        .chars()
        .zip(target.chars())
        .take_while(|(a, b)| a == b)
        .count();
    let erase = typed.chars().count() - shared;
    (erase, target.chars().skip(shared).collect())
}

fn apply(enigo: &mut Option<Enigo>, typed: &mut String, target: &str) -> Result<(), String> {
    let (erase, insert) = edit(typed, target);
    if erase == 0 && insert.is_empty() {
        return Ok(());
    }
    // Keys typed while the hotkey's modifiers are still held become shortcuts instead of text.
    wait_for_modifiers_released(Duration::from_millis(1_500));
    if enigo.is_none() {
        *enigo = Some(
            Enigo::new(&Settings::default())
                .map_err(|error| format!("Could not control the keyboard: {error}"))?,
        );
    }
    let keyboard = enigo.as_mut().expect("created above");
    for _ in 0..erase {
        keyboard
            .key(Key::Backspace, Direction::Click)
            .map_err(|error| format!("Could not type the transcript: {error}"))?;
    }
    if !insert.is_empty() {
        keyboard
            .text(&insert)
            .map_err(|error| format!("Could not type the transcript: {error}"))?;
    }
    *typed = target.to_string();
    Ok(())
}

fn wait_for_modifiers_released(limit: Duration) {
    let deadline = Instant::now() + limit;
    while modifiers_held() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(15));
    }
}

#[cfg(target_os = "windows")]
fn modifiers_held() -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn GetAsyncKeyState(key: i32) -> i16;
    }
    // Shift, Control, Alt, left and right Windows keys.
    [0x10, 0x11, 0x12, 0x5B, 0x5C]
        .iter()
        .any(|&key| unsafe { GetAsyncKeyState(key) } < 0)
}

#[cfg(target_os = "macos")]
fn modifiers_held() -> bool {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceFlagsState(state: i32) -> u64;
    }
    // Shift, Control, Option, Command in the combined session state.
    const MASK: u64 = 0x0002_0000 | 0x0004_0000 | 0x0008_0000 | 0x0010_0000;
    unsafe { CGEventSourceFlagsState(0) & MASK != 0 }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn modifiers_held() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::edit;

    #[test]
    fn edits_only_the_changed_tail() {
        assert_eq!(edit("", "Hello there."), (0, "Hello there.".into()));
        assert_eq!(edit("Hello there.", "Hello there. How are"), (0, " How are".into()));
        assert_eq!(edit("Meet me at 4", "Meet me at 4:00."), (0, ":00.".into()));
        assert_eq!(edit("Meet me at five.", "Meet me at 4:00."), (5, "4:00.".into()));
        assert_eq!(edit("Café ☕ ok", "Café ☕ okay"), (0, "ay".into()));
        assert_eq!(edit("same", "same"), (0, String::new()));
    }
}

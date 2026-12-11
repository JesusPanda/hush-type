//! Types a growing transcript into whichever external text input has focus, while the user speaks.
//!
//! The typer remembers what it has typed. Each update is a new full text: it backspaces over the
//! part that changed and types the rest, so live interim words and Smart rewrites (punctuation,
//! "scratch that") stay in sync. Before typing into a window, it verifies that an external
//! writable text control (editor, input, contenteditable, terminal) is actually focused — never
//! typing stray keys into HushType itself, the desktop, or read-only UI.

use enigo::{Direction, Enigo, Key, Keyboard, Settings};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    thread,
    time::{Duration, Instant},
};

enum Message {
    Set(String),
    Flush(mpsc::Sender<Result<bool, String>>),
}

pub struct LiveTyper {
    tx: mpsc::Sender<Message>,
    engaged: Arc<AtomicBool>,
}

impl LiveTyper {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel();
        let engaged = Arc::new(AtomicBool::new(false));
        let engaged_worker = Arc::clone(&engaged);
        thread::Builder::new()
            .name("hushtype-live-typer".into())
            .spawn(move || run(rx, engaged_worker))
            .expect("could not start the typing thread");
        Self { tx, engaged }
    }

    /// True once live typing has locked onto an external text cursor and started writing there.
    pub fn is_engaged(&self) -> bool {
        self.engaged.load(Ordering::Relaxed)
    }

    /// Makes the typed text match `text` when the thread gets to it.
    pub fn set(&self, text: &str) {
        let _ = self.tx.send(Message::Set(text.to_string()));
    }

    /// Reconciles the final transcript if live typing engaged a cursor, returning `Ok(true)` if
    /// the final text is already in the focused external app or `Ok(false)` if no writable cursor
    /// was present (so the caller should fall back to normal clipboard/history handling).
    pub fn finish(&self, text: &str) -> Result<bool, String> {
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

fn run(rx: mpsc::Receiver<Message>, engaged: Arc<AtomicBool>) {
    let mut typed = String::new();
    let mut enigo: Option<Enigo> = None;
    let mut error: Option<String> = None;
    let mut target_hwnd: Option<isize> = None;
    let detector = FocusDetector::new();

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
                if error.is_none() && !target.is_empty() {
                    let can_write = match target_hwnd {
                        Some(hwnd) => foreground_hwnd() == Some(hwnd),
                        None => match detector.writable_external_hwnd() {
                            Some(hwnd) => {
                                target_hwnd = Some(hwnd);
                                engaged.store(true, Ordering::Relaxed);
                                true
                            }
                            None => false,
                        },
                    };
                    if can_write {
                        if let Err(cause) = apply(&mut enigo, &mut typed, &target) {
                            error = Some(cause);
                        }
                    }
                }
                if let Some(reply) = flush {
                    let result = match &error {
                        Some(cause) => Err(cause.clone()),
                        None => Ok(target_hwnd.is_some() && !typed.is_empty()),
                    };
                    let _ = reply.send(result);
                }
            }
            Message::Flush(reply) => {
                let result = match &error {
                    Some(cause) => Err(cause.clone()),
                    None => Ok(target_hwnd.is_some() && !typed.is_empty()),
                };
                let _ = reply.send(result);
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
    if !wait_for_modifiers_released(Duration::from_millis(1_500)) {
        return Ok(());
    }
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

pub(crate) fn wait_for_modifiers_released(limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    while modifiers_held() {
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(15));
    }
    true
}

/// True when an external (non-HushType, non-desktop/taskbar) window currently has focus.
#[cfg(target_os = "windows")]
pub(crate) fn is_external_paste_target() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return false;
    }
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
    }
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    let class = window_class_name(hwnd);
    !is_desktop_or_shell_class(&class)
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn is_external_paste_target() -> bool {
    true
}

#[cfg(target_os = "windows")]
fn foreground_hwnd() -> Option<isize> {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    let hwnd = unsafe { GetForegroundWindow() };
    (!hwnd.0.is_null()).then_some(hwnd.0 as isize)
}

#[cfg(not(target_os = "windows"))]
fn foreground_hwnd() -> Option<isize> {
    Some(1)
}

#[cfg(target_os = "windows")]
fn window_class_name(hwnd: windows::Win32::Foundation::HWND) -> String {
    use windows::Win32::UI::WindowsAndMessaging::GetClassNameW;
    let mut buf = [0u16; 128];
    let len = unsafe { GetClassNameW(hwnd, &mut buf) };
    if len <= 0 {
        String::new()
    } else {
        String::from_utf16_lossy(&buf[..len as usize])
    }
}

#[cfg(target_os = "windows")]
fn is_desktop_or_shell_class(class: &str) -> bool {
    matches!(
        class,
        "Progman"
            | "WorkerW"
            | "Shell_TrayWnd"
            | "Shell_SecondaryTrayWnd"
            | "Shell_InputSwitchTopLevelWindow"
    )
}

#[cfg(target_os = "windows")]
fn is_terminal_class(class: &str) -> bool {
    matches!(
        class,
        "CASCADIA_HOSTING_WINDOW_CLASS"
            | "ConsoleWindowClass"
            | "mintty"
            | "org.wezfurlong.wezterm"
            | "Alacritty"
            | "Ghostty"
    )
}

#[cfg(target_os = "windows")]
struct FocusDetector {
    uia: Option<windows::Win32::UI::Accessibility::IUIAutomation>,
    com_initialized: bool,
}

#[cfg(target_os = "windows")]
impl FocusDetector {
    fn new() -> Self {
        use windows::Win32::{
            System::Com::{
                CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
            },
            UI::Accessibility::CUIAutomation,
        };
        let com_hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        let com_initialized = com_hr.is_ok();
        let uia = unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok() };
        Self {
            uia,
            com_initialized,
        }
    }

    /// Returns the foreground HWND if it belongs to an external app with an active writable text
    /// cursor (native Edit, Chromium/Electron input/contenteditable/Monaco/ProseMirror, or terminal).
    fn writable_external_hwnd(&self) -> Option<isize> {
        use windows::Win32::UI::{
            Accessibility::{
                IUIAutomationValuePattern, UIA_ComboBoxControlTypeId, UIA_DocumentControlTypeId,
                UIA_EditControlTypeId, UIA_TextEditPatternId, UIA_ValuePatternId,
            },
            WindowsAndMessaging::{
                GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId, GUITHREADINFO,
            },
        };

        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.0.is_null() {
            return None;
        }
        let mut pid = 0u32;
        let thread_id = unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        if pid == 0 || pid == std::process::id() {
            return None;
        }

        let class = window_class_name(hwnd);
        if is_desktop_or_shell_class(&class) {
            return None;
        }
        if is_terminal_class(&class) {
            return Some(hwnd.0 as isize);
        }

        // Fast path: native Win32 caret (Notepad, WordPad, Explorer address bar, classic controls).
        if thread_id != 0 {
            let mut info = GUITHREADINFO {
                cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                ..Default::default()
            };
            if unsafe { GetGUIThreadInfo(thread_id, &mut info) }.is_ok()
                && !info.hwndCaret.0.is_null()
            {
                return Some(hwnd.0 as isize);
            }
        }

        // UI Automation inspects Chromium/Electron/WebView2/modern XAML focused controls.
        let uia = self.uia.as_ref()?;
        let element = unsafe { uia.GetFocusedElement() }.ok()?;

        // Check TextEditPattern (Chromium/Electron contenteditable, Monaco, CodeMirror, Lexical, etc.).
        if unsafe { element.GetCurrentPattern(UIA_TextEditPatternId) }.is_ok() {
            return Some(hwnd.0 as isize);
        }

        // Check writable ValuePattern (HTML <input>, <textarea>, XAML TextBox, ComboBox).
        let value_read_only = unsafe {
            element
                .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .ok()
                .and_then(|pat| pat.CurrentIsReadOnly().ok())
                .map(|b| b.as_bool())
        };
        if value_read_only == Some(false) {
            return Some(hwnd.0 as isize);
        }

        let control_type = unsafe { element.CurrentControlType() }.ok()?;
        if control_type == UIA_EditControlTypeId || control_type == UIA_ComboBoxControlTypeId {
            return (value_read_only != Some(true)).then_some(hwnd.0 as isize);
        }
        if control_type == UIA_DocumentControlTypeId {
            // Some rich web editors (ProseMirror, Slack, Notion, T3 Code) expose a Document control
            // with aria-role="textbox" or editable focus without advertising ValuePattern.
            if let Ok(role) = unsafe { element.CurrentAriaRole() } {
                let role_lower = role.to_string().to_ascii_lowercase();
                if matches!(role_lower.as_str(), "textbox" | "searchbox" | "combobox") {
                    return Some(hwnd.0 as isize);
                }
            }
        }

        None
    }
}

#[cfg(target_os = "windows")]
impl Drop for FocusDetector {
    fn drop(&mut self) {
        self.uia = None;
        if self.com_initialized {
            unsafe {
                windows::Win32::System::Com::CoUninitialize();
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
struct FocusDetector;

#[cfg(not(target_os = "windows"))]
impl FocusDetector {
    fn new() -> Self {
        Self
    }

    fn writable_external_hwnd(&self) -> Option<isize> {
        Some(1)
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

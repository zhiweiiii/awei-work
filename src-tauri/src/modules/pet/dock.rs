use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{Emitter, Manager};

use super::{arrange_panel, layout, on_window_thread, PetWindowState, LABEL, LAYOUT_EVENT};

const EVENT: &str = "awei-work:pet-docked";

/// Whether the app owns the foreground with its main window on screen. A
/// dialog or the settings window counts; the floating pet does not. None while
/// Windows is still switching between windows.
fn app_foreground(pet: &tauri::WebviewWindow) -> Option<bool> {
    let main = pet.app_handle().get_webview_window("main")?;
    if !main.is_visible().unwrap_or(false) || main.is_minimized().unwrap_or(true) {
        return Some(false);
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GetWindowThreadProcessId,
        };
        let foreground = unsafe { GetForegroundWindow() };
        if foreground.is_null() {
            return None;
        }
        let mut process = 0;
        unsafe { GetWindowThreadProcessId(foreground, &mut process) };
        let own = pet.hwnd().ok()?.0;
        Some(process == std::process::id() && !std::ptr::eq(foreground, own))
    }
    #[cfg(not(windows))]
    main.is_focused().ok()
}

/// Matches the docked flag to the foreground without touching the window.
pub(super) fn evaluate(pet: &tauri::WebviewWindow) -> bool {
    let state = pet.state::<PetWindowState>();
    let current = state.docked.load(Ordering::Acquire);
    let next = app_foreground(pet).unwrap_or(current);
    state.docked.store(next, Ordering::Release);
    next
}

pub(super) fn announce(pet: &tauri::WebviewWindow, docked: bool) -> Result<(), String> {
    pet.app_handle()
        .emit(EVENT, docked)
        .map_err(|error| error.to_string())
}

pub fn refresh(app: &tauri::AppHandle) {
    if app.get_webview_window(LABEL).is_none() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // The foreground window settles just after the focus event.
        tokio::time::sleep(Duration::from_millis(60)).await;
        let state = app.state::<PetWindowState>();
        let _guard = state.lifecycle.lock().await;
        if state.stopping.load(Ordering::Acquire) {
            return;
        }
        let Some(window) = app.get_webview_window(LABEL) else {
            return;
        };
        let result = on_window_thread(window, |window| {
            if !window.is_visible().map_err(|error| error.to_string())? {
                return Ok(());
            }
            let state = window.state::<PetWindowState>();
            let previous = state.docked.load(Ordering::Acquire);
            let docked = evaluate(window);
            if docked == previous {
                return Ok(());
            }
            let mode = state
                .layout
                .lock()
                .map_err(|_| "pet layout unavailable")?
                .as_ref()
                .map_or(layout::Mode::Compact, |layout| layout.mode);
            let layout = arrange_panel(window, mode)?;
            window
                .emit(LAYOUT_EVENT, &layout)
                .map_err(|error| error.to_string())?;
            announce(window, docked)
        })
        .await;
        if let Err(error) = result {
            log::warn!("pet dock refresh failed: {error}");
        }
    });
}

#[tauri::command]
pub fn pet_docked(app: tauri::AppHandle) -> bool {
    super::pet_window_open(app.clone())
        && app.state::<PetWindowState>().docked.load(Ordering::Acquire)
}

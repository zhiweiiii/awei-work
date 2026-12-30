use std::sync::atomic::Ordering;
use tauri::{Emitter, Manager};

use super::{
    arrange_panel, layout, on_window_thread, position::Anchor, PetWindowState, LABEL, LAYOUT_EVENT,
};

/// Moves the window with the pointer until the button is released. The native
/// title-bar drag starts late enough to miss a quick release and then keeps
/// following the pointer. `x` and `y` are the grabbed point inside the window.
#[tauri::command]
pub async fn pet_drag(app: tauri::AppHandle, x: f64, y: f64) -> Result<(), String> {
    let state = app.state::<PetWindowState>();
    // Held throughout, so notices and focus changes cannot move the pet meanwhile.
    let _guard = state.lifecycle.lock().await;
    let window = app.get_webview_window(LABEL).ok_or("宠物窗口不可用")?;
    let moved = follow(&window, (x, y)).await;
    on_window_thread(window, |window| {
        let state = window.state::<PetWindowState>();
        let mode = state
            .layout
            .lock()
            .map_err(|_| "pet layout unavailable")?
            .as_ref()
            .map_or(layout::Mode::Compact, |layout| layout.mode);
        *state.home.lock().map_err(|_| "pet position unavailable")? = None;
        let layout = arrange_panel(window, mode)?;
        let position = window.outer_position().map_err(|e| e.to_string())?;
        let scale = window.scale_factor().map_err(|e| e.to_string())?;
        *state.home.lock().map_err(|_| "pet position unavailable")? =
            Some(Anchor::from_origin((position.x, position.y), scale));
        window
            .emit(LAYOUT_EVENT, &layout)
            .map_err(|e| e.to_string())
    })
    .await?;
    moved
}

#[cfg(windows)]
async fn follow(window: &tauri::WebviewWindow, grab: (f64, f64)) -> Result<(), String> {
    use super::bounds;
    use windows_sys::Win32::Foundation::{HWND, POINT};
    use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetCursorPos, GetSystemMetrics, SM_SWAPBUTTON,
    };

    let app = window.app_handle().clone();
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<PetWindowState>();
        let hwnd = hwnd as HWND;
        let button = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } == 0 {
            VK_LBUTTON
        } else {
            VK_RBUTTON
        };
        while unsafe { GetAsyncKeyState(i32::from(button)) } < 0
            && !state.stopping.load(Ordering::Acquire)
        {
            let mut cursor = POINT::default();
            let dpi = unsafe { GetDpiForWindow(hwnd) };
            if dpi == 0 || unsafe { GetCursorPos(&mut cursor) } == 0 {
                break;
            }
            let scale = f64::from(dpi) / 96.0;
            bounds::apply(
                hwnd,
                (
                    cursor.x - (grab.0 * scale).round() as i32,
                    cursor.y - (grab.1 * scale).round() as i32,
                ),
                (
                    (layout::CANVAS_WIDTH * scale).round() as u32,
                    (layout::CANVAS_HEIGHT * scale).round() as u32,
                ),
            )?;
            std::thread::sleep(std::time::Duration::from_millis(8));
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(not(windows))]
async fn follow(window: &tauri::WebviewWindow, _grab: (f64, f64)) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

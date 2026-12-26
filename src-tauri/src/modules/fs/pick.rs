use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::{
    FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName, FOS_FORCEFILESYSTEM,
    FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
};

/// Shows the system folder picker. `None` means the user cancelled.
#[tauri::command]
pub async fn fs_pick_folder(
    window: tauri::WebviewWindow,
    start: Option<String>,
) -> Result<Option<String>, String> {
    let owner = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let (tx, rx) = tokio::sync::oneshot::channel();
    // The dialog needs its own STA thread; pooled threads may already be MTA.
    std::thread::spawn(move || {
        let _ = tx.send(pick(owner, start).map_err(|e| e.message()));
    });
    rx.await
        .map_err(|_| "folder picker stopped unexpectedly".to_string())?
}

fn pick(owner: isize, start: Option<String>) -> windows::core::Result<Option<String>> {
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
    let picked = show(owner, start);
    unsafe { CoUninitialize() };
    picked
}

fn show(owner: isize, start: Option<String>) -> windows::core::Result<Option<String>> {
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        dialog.SetOptions(dialog.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)?;
        dialog.SetTitle(w!("选择文件夹"))?;
        if let Some(start) = start {
            let wide: Vec<u16> = start.replace('/', "\\").encode_utf16().chain([0]).collect();
            if let Ok(item) =
                SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(wide.as_ptr()), None)
            {
                dialog.SetFolder(&item)?;
            }
        }
        if let Err(error) = dialog.Show(Some(HWND(owner as *mut _))) {
            return if error.code() == ERROR_CANCELLED.to_hresult() {
                Ok(None)
            } else {
                Err(error)
            };
        }
        let name = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let path = name.to_string();
        CoTaskMemFree(Some(name.0 as *const _));
        Ok(Some(super::to_canon(std::path::PathBuf::from(path?))))
    }
}

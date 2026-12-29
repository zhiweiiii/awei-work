//! One-click update from the project's GitHub releases. The page picks the
//! release; the download address is built here so it cannot point elsewhere.
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use winreg::{enums::HKEY_CURRENT_USER, RegKey};

const DOWNLOADS: &str = "https://github.com/zhiweiiii/awei-work/releases/download";
const MAX_INSTALLER_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Clone, Serialize)]
pub struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

fn installer_name(version: &str) -> Result<String, String> {
    let parts: Vec<_> = version.split('.').collect();
    if parts.len() != 3
        || parts
            .iter()
            .any(|part| part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err("版本号无效".into());
    }
    Ok(format!("awei-work_{version}_x64-setup.exe"))
}

fn main_only(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只能在主窗口更新".into());
    }
    Ok(())
}

fn directory() -> PathBuf {
    std::env::temp_dir().join("awei-work-update")
}

/// reqwest only reads proxy environment variables in this build, while the
/// release check goes through WebView2 and follows the Windows setting.
fn system_proxy() -> Option<reqwest::Proxy> {
    let settings = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
        .ok()?;
    if settings.get_value::<u32, _>("ProxyEnable").ok()? == 0 {
        return None;
    }
    let server: String = settings.get_value("ProxyServer").ok()?;
    let address = if server.contains('=') {
        server
            .split(';')
            .find_map(|entry| entry.trim().strip_prefix("https="))?
            .to_string()
    } else {
        server
    };
    let address = if address.contains("://") {
        address
    } else {
        format!("http://{address}")
    };
    reqwest::Proxy::all(address).ok()
}

#[tauri::command]
pub async fn update_download(
    window: tauri::WebviewWindow,
    version: String,
    on_progress: tauri::ipc::Channel<Progress>,
) -> Result<(), String> {
    main_only(&window)?;
    download(&version, |progress| {
        let _ = on_progress.send(progress);
    })
    .await
}

async fn download(version: &str, mut on_progress: impl FnMut(Progress)) -> Result<(), String> {
    let name = installer_name(version)?;
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60));
    if let Some(proxy) = system_proxy() {
        builder = builder.proxy(proxy);
    }
    let failed = |error: reqwest::Error| format!("下载更新失败：{error}");
    let mut response = builder
        .build()
        .map_err(failed)?
        .get(format!("{DOWNLOADS}/v{version}/{name}"))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(failed)?;

    let directory = directory();
    let _ = tokio::fs::remove_dir_all(&directory).await;
    let write_failed = |error: std::io::Error| format!("保存更新失败：{error}");
    tokio::fs::create_dir_all(&directory)
        .await
        .map_err(write_failed)?;
    let mut file = tokio::fs::File::create(directory.join(name))
        .await
        .map_err(write_failed)?;
    let total = response.content_length();
    let mut downloaded = 0;
    while let Some(chunk) = response.chunk().await.map_err(failed)? {
        downloaded += chunk.len() as u64;
        if downloaded > MAX_INSTALLER_BYTES {
            return Err("更新文件过大，已停止下载".into());
        }
        file.write_all(&chunk).await.map_err(write_failed)?;
        on_progress(Progress { downloaded, total });
    }
    file.flush().await.map_err(write_failed)
}

/// Checks the file against the digest GitHub published, then hands over to the
/// installer, which replaces the program and starts it again.
#[tauri::command]
pub async fn update_install(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    version: String,
    sha256: String,
) -> Result<(), String> {
    main_only(&window)?;
    let directory = directory();
    let path = directory.join(installer_name(&version)?);
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|error| format!("读取更新文件失败：{error}"))?;
    if !format!("{:x}", Sha256::digest(&bytes)).eq_ignore_ascii_case(&sha256) {
        return Err("更新文件校验不通过，没有安装，请重试".into());
    }
    std::process::Command::new(&path)
        .args(["/P", "/R", "/UPDATE"])
        .current_dir(&directory)
        .spawn()
        .map_err(|error| format!("启动安装程序失败：{error}"))?;
    app.exit(0);
    Ok(())
}

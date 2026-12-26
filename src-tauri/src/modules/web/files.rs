//! Browsing this computer's files from the phone and downloading them.
//!
//! A signed-in phone already drives a shell here, so any local path is
//! allowed. What is refused is what a link on another site could abuse with
//! the phone's cookie: cross-site requests, and network paths, which would make
//! Windows sign in to whatever host they name.

use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

const MAX_ENTRIES: usize = 2000;
const MAX_DOWNLOADS: usize = 6;
/// A paused download stops reading. Past this the connection is dropped and
/// the browser resumes with a range request.
const STALL_TIMEOUT: Duration = Duration::from_secs(60);

static DOWNLOADS: AtomicUsize = AtomicUsize::new(0);

struct Refusal(&'static str, &'static str);

pub fn header<'a>(head: &'a str, name: &str) -> Option<&'a str> {
    head.lines().skip(1).find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim().eq_ignore_ascii_case(name).then(|| value.trim())
    })
}

pub fn is_cross_site(head: &str) -> bool {
    header(head, "sec-fetch-site").is_some_and(|site| site == "cross-site")
}

fn query_path(target: &str) -> Option<String> {
    let query = target.split_once('?')?.1;
    let raw = query
        .split('&')
        .find_map(|pair| pair.strip_prefix("path="))?;
    let mut bytes = Vec::with_capacity(raw.len());
    let mut rest = raw.bytes();
    while let Some(byte) = rest.next() {
        if byte != b'%' {
            bytes.push(byte);
            continue;
        }
        let hex = [rest.next()?, rest.next()?];
        bytes.push(u8::from_str_radix(std::str::from_utf8(&hex).ok()?, 16).ok()?);
    }
    String::from_utf8(bytes).ok()
}

fn local_path(raw: &str) -> Result<PathBuf, Refusal> {
    let network = raw.replace('/', "\\").starts_with("\\\\");
    let path = Path::new(raw);
    if raw.contains('\0') || (cfg!(windows) && network) || !path.is_absolute() {
        return Err(Refusal("400 Bad Request", "只能访问这台电脑上的本地文件"));
    }
    std::path::absolute(path).map_err(|_| Refusal("400 Bad Request", "路径无效"))
}

fn refuse(error: &std::io::Error) -> Refusal {
    match error.kind() {
        std::io::ErrorKind::NotFound => Refusal("404 Not Found", "文件或目录不存在"),
        std::io::ErrorKind::PermissionDenied => Refusal("403 Forbidden", "没有权限访问"),
        _ => Refusal("500 Internal Server Error", "读取失败，文件可能正在被占用"),
    }
}

fn millis(time: std::io::Result<SystemTime>) -> u64 {
    time.ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |age| age.as_millis() as u64)
}

pub fn list(stream: &mut TcpStream, target: &str) {
    let result = match query_path(target) {
        Some(raw) if raw.is_empty() && cfg!(windows) => Ok(drives()),
        Some(raw) => local_path(&raw).and_then(|path| list_dir(&path)),
        None => Err(Refusal("400 Bad Request", "路径无效")),
    };
    match result {
        Ok(body) => super::write_json_response(stream, "200 OK", &body),
        Err(Refusal(status, message)) => {
            super::write_json_response(stream, status, &json!({ "error": message }));
        }
    }
}

fn drives() -> Value {
    let entries: Vec<Value> = ('C'..='Z')
        .map(|letter| format!("{letter}:\\"))
        .filter(|root| Path::new(root).exists())
        .map(|root| json!({ "name": root, "path": root, "dir": true, "size": 0, "modified": 0 }))
        .collect();
    json!({ "path": "", "parent": null, "entries": entries, "truncated": false })
}

fn list_dir(path: &Path) -> Result<Value, Refusal> {
    let mut entries: Vec<(bool, String, Value)> = Vec::new();
    let mut truncated = false;
    for entry in fs::read_dir(path)
        .map_err(|error| refuse(&error))?
        .flatten()
    {
        if entries.len() == MAX_ENTRIES {
            truncated = true;
            break;
        }
        let full = entry.path();
        let link = entry.file_type().is_ok_and(|kind| kind.is_symlink());
        let Ok(meta) = (if link {
            fs::metadata(&full)
        } else {
            entry.metadata()
        }) else {
            continue;
        };
        let (Some(name), Some(full)) =
            (entry.file_name().to_str().map(String::from), full.to_str())
        else {
            continue;
        };
        let body = json!({
            "name": name,
            "path": full,
            "dir": meta.is_dir(),
            "size": meta.len(),
            "modified": millis(meta.modified()),
        });
        entries.push((!meta.is_dir(), name.to_lowercase(), body));
    }
    entries
        .sort_by(|a, b| (a.0, a.1.starts_with('.'), &a.1).cmp(&(b.0, b.1.starts_with('.'), &b.1)));
    let parent = match path.parent() {
        Some(parent) => parent.to_str().map(String::from),
        None => cfg!(windows).then(String::new),
    };
    Ok(json!({
        "path": path.to_string_lossy(),
        "parent": parent,
        "entries": entries.into_iter().map(|(_, _, body)| body).collect::<Vec<_>>(),
        "truncated": truncated,
    }))
}

pub fn download(stream: &mut TcpStream, target: &str, head: &str, head_only: bool) {
    struct Slot;
    impl Drop for Slot {
        fn drop(&mut self) {
            DOWNLOADS.fetch_sub(1, Ordering::AcqRel);
        }
    }
    let busy = DOWNLOADS.fetch_add(1, Ordering::AcqRel) >= MAX_DOWNLOADS;
    let _slot = Slot;
    if busy {
        super::write_response(
            stream,
            "503 Service Unavailable",
            "Retry-After: 5\r\n",
            "同时下载的文件过多",
        );
        return;
    }
    let opened = query_path(target)
        .ok_or(Refusal("400 Bad Request", "路径无效"))
        .and_then(|raw| local_path(&raw))
        .and_then(|path| open(&path));
    let (mut file, name, size, modified) = match opened {
        Ok(found) => found,
        Err(Refusal(status, message)) => {
            super::write_response(stream, status, "", message);
            return;
        }
    };
    let tag = format!("\"{size:x}-{modified:x}\"");
    // A file that changed since must be sent whole, not spliced onto the old
    // half.
    let range = header(head, "range")
        .filter(|_| header(head, "if-range").is_none_or(|known| known == tag))
        .and_then(|value| parse_range(value, size));
    let (status, start, length) = match range {
        Some(Ok((start, end))) => ("206 Partial Content", start, end - start + 1),
        Some(Err(())) => {
            super::write_response(
                stream,
                "416 Range Not Satisfiable",
                &format!("Content-Range: bytes */{size}\r\n"),
                "",
            );
            return;
        }
        None => ("200 OK", 0, size),
    };
    if start > 0 && file.seek(SeekFrom::Start(start)).is_err() {
        super::write_response(stream, "500 Internal Server Error", "", "读取失败");
        return;
    }
    let content_range = if status.starts_with("206") {
        format!(
            "Content-Range: bytes {start}-{}/{size}\r\n",
            start + length - 1
        )
    } else {
        String::new()
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/octet-stream\r\n\
         X-Content-Type-Options: nosniff\r\nCache-Control: private, no-cache\r\n\
         Content-Disposition: attachment; filename*=UTF-8''{}\r\n\
         Accept-Ranges: bytes\r\nETag: {tag}\r\n{content_range}\
         Content-Length: {length}\r\nConnection: close\r\n\r\n",
        encode(&name)
    );
    stream.set_write_timeout(Some(STALL_TIMEOUT)).ok();
    if stream.write_all(response.as_bytes()).is_err() || head_only {
        return;
    }
    let mut left = length;
    let mut chunk = vec![0u8; 128 * 1024];
    while left > 0 && !super::SHUTDOWN.load(Ordering::Acquire) {
        let want = chunk.len().min(usize::try_from(left).unwrap_or(usize::MAX));
        // A short read means the file shrank: the length no longer adds up,
        // and closing early is how the browser learns that.
        let Ok(read @ 1..) = file.read(&mut chunk[..want]) else {
            return;
        };
        if stream.write_all(&chunk[..read]).is_err() {
            return;
        }
        left -= read as u64;
    }
    let _ = stream.flush();
}

fn open(path: &Path) -> Result<(File, String, u64, u64), Refusal> {
    let file = File::open(path).map_err(|error| {
        if path.is_dir() {
            Refusal("400 Bad Request", "不能下载整个目录")
        } else {
            refuse(&error)
        }
    })?;
    let meta = file.metadata().map_err(|error| refuse(&error))?;
    if !meta.is_file() {
        return Err(Refusal("400 Bad Request", "不能下载整个目录"));
    }
    let name = path
        .file_name()
        .map_or_else(|| "download".into(), |name| name.to_string_lossy().into());
    Ok((file, name, meta.len(), millis(meta.modified())))
}

/// One `bytes=` range as inclusive offsets. `None` for anything else, which is
/// answered with the whole file; `Err` when it lies outside the file.
fn parse_range(value: &str, size: u64) -> Option<Result<(u64, u64), ()>> {
    let (from, to) = value.strip_prefix("bytes=")?.split_once('-')?;
    if to.contains(',') {
        return None;
    }
    let last = size.checked_sub(1);
    if from.is_empty() {
        let tail: u64 = to.parse().ok()?;
        return Some(match last {
            Some(last) if tail > 0 => Ok((size.saturating_sub(tail), last)),
            _ => Err(()),
        });
    }
    let start: u64 = from.parse().ok()?;
    let end: Option<u64> = if to.is_empty() {
        None
    } else {
        Some(to.parse().ok()?)
    };
    if end.is_some_and(|end| end < start) {
        return None;
    }
    Some(match last {
        Some(last) if start <= last => Ok((start, end.map_or(last, |end| end.min(last)))),
        _ => Err(()),
    })
}

fn encode(name: &str) -> String {
    use std::fmt::Write;
    let mut out = String::new();
    for byte in name.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            out.push(byte as char);
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

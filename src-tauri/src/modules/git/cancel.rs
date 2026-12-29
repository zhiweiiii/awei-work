use std::ffi::OsString;
use std::sync::{Arc, Mutex, MutexGuard};

use shared_child::SharedChild;

struct Running {
    cwd: String,
    command: String,
    child: Arc<SharedChild>,
}

static RUNNING: Mutex<Vec<Running>> = Mutex::new(Vec::new());

fn running() -> MutexGuard<'static, Vec<Running>> {
    RUNNING.lock().unwrap_or_else(|e| e.into_inner())
}

pub(super) struct Tracked(Arc<SharedChild>);
impl Drop for Tracked {
    fn drop(&mut self) {
        running().retain(|entry| !Arc::ptr_eq(&entry.child, &self.0));
    }
}

/// Only commands that are safe to kill at any point are tracked. Stash, merge
/// and rebase steps would leave the working tree half changed.
pub(super) fn track(
    cwd: Option<&str>,
    args: &[OsString],
    child: &Arc<SharedChild>,
) -> Option<Tracked> {
    let command = args.first()?.to_str()?;
    if !matches!(command, "commit" | "fetch" | "push") {
        return None;
    }
    running().push(Running {
        cwd: cwd?.to_string(),
        command: command.to_string(),
        child: child.clone(),
    });
    Some(Tracked(child.clone()))
}

pub(super) fn cancel(cwd: &str, command: &str) {
    for entry in running().iter() {
        if entry.cwd == cwd && entry.command == command {
            let _ = entry.child.kill();
        }
    }
}

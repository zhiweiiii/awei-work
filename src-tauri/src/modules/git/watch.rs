use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use notify::event::ModifyKind;
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter, Manager};

use crate::modules::git::utils::authorized_repo_root;
use crate::modules::workspace::{WorkspaceEnv, WorkspaceRegistry};

const DEBOUNCE: Duration = Duration::from_millis(120);
const MAX_WINDOW: Duration = Duration::from_millis(500);
const MAX_ROOTS: usize = 64;
const MAX_QUEUED_EVENTS: usize = 4096;
const GIT_STATE_FILES: &[&str] = &[
    "HEAD",
    "index",
    "packed-refs",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "config",
];

#[derive(Default)]
pub struct GitWatchState {
    inner: Mutex<Option<WatchInner>>,
}

struct WatchInner {
    watcher: RecommendedWatcher,
    repos: HashMap<String, WatchedRepo>,
}

#[derive(Clone)]
struct WatchedRepo {
    root: PathBuf,
    // A linked worktree or submodule keeps HEAD and index outside the tree.
    git_dir: Option<PathBuf>,
}

fn external_git_dir(root: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(root.join(".git")).ok()?;
    let target = text.lines().next()?.strip_prefix("gitdir:")?.trim();
    std::fs::canonicalize(root.join(target)).ok()
}

fn is_git_state(relative: &Path) -> bool {
    let text = relative.to_string_lossy().replace('\\', "/");
    !text.ends_with(".lock")
        && (GIT_STATE_FILES.contains(&text.as_str()) || text.starts_with("refs/"))
}

fn ignore_rules(root: &Path) -> Gitignore {
    let mut builder = GitignoreBuilder::new(root);
    let _ = builder.add_line(None, "node_modules/");
    builder.add(root.join(".gitignore"));
    builder.add(root.join(".git/info/exclude"));
    builder.build().unwrap_or_else(|_| Gitignore::empty())
}

/// Compiled rules per repository root. Compiling reads and parses several files,
/// and a build in the tree produces batch after batch.
type Rules = HashMap<PathBuf, (IgnoreStamp, Gitignore)>;
type IgnoreStamp = [Option<SystemTime>; 2];

fn ignore_stamp(root: &Path) -> IgnoreStamp {
    [".gitignore", ".git/info/exclude"]
        .map(|name| std::fs::metadata(root.join(name)).ok()?.modified().ok())
}

fn changed_repos(
    paths: &Paths,
    repos: &HashMap<String, WatchedRepo>,
    rules: &mut Rules,
) -> Vec<String> {
    rules.retain(|root, (stamp, _)| {
        repos.values().any(|repo| &repo.root == root) && *stamp == ignore_stamp(root)
    });
    let mut changed: HashSet<&str> = HashSet::new();
    for (path, content_only) in paths {
        // Windows also touches the parent directory's own entry, sometimes
        // seconds later. The file inside reports itself, so the directory is
        // only noise.
        let directory_touch = || *content_only && path.is_dir();
        if let Some((name, _)) = repos.iter().find(|(_, repo)| {
            repo.git_dir
                .as_ref()
                .and_then(|dir| path.strip_prefix(dir).ok())
                .is_some_and(is_git_state)
        }) {
            if !directory_touch() {
                changed.insert(name);
            }
            continue;
        }
        let Some((name, repo, relative)) = repos
            .iter()
            .filter_map(|(name, repo)| Some((name, repo, path.strip_prefix(&repo.root).ok()?)))
            .min_by_key(|(_, _, relative)| relative.components().count())
        else {
            continue;
        };
        if changed.contains(name.as_str()) || relative.as_os_str().is_empty() {
            continue;
        }
        if let Ok(state) = relative.strip_prefix(".git") {
            if is_git_state(state) && !directory_touch() {
                changed.insert(name);
            }
            continue;
        }
        if relative.components().any(|part| part.as_os_str() == ".git") {
            continue;
        }
        let (_, rules) = rules
            .entry(repo.root.clone())
            .or_insert_with(|| (ignore_stamp(&repo.root), ignore_rules(&repo.root)));
        let ignored = |is_dir| {
            rules
                .matched_path_or_any_parents(relative, is_dir)
                .is_ignore()
        };
        // Build output is settled by the rules alone; only what is left costs a
        // trip to the disk.
        if ignored(false) {
            continue;
        }
        if directory_touch() || (path.is_dir() && ignored(true)) {
            continue;
        }
        changed.insert(name);
    }
    changed.into_iter().map(str::to_string).collect()
}

/// Changed paths, and whether every event for one only reported new content.
type Paths = HashMap<PathBuf, bool>;

fn drain_loop(rx: mpsc::Receiver<notify::Result<Event>>, app: AppHandle) {
    let mut rules = Rules::new();
    while let Ok(first) = rx.recv() {
        let mut paths = Paths::new();
        let mut rescan = collect(&mut paths, first);
        let deadline = Instant::now() + MAX_WINDOW;
        while Instant::now() < deadline {
            match rx.recv_timeout(DEBOUNCE) {
                Ok(event) => rescan |= collect(&mut paths, event),
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
        if paths.is_empty() && !rescan {
            continue;
        }
        let repos = match app.state::<GitWatchState>().inner.lock() {
            Ok(guard) => guard
                .as_ref()
                .map(|inner| inner.repos.clone())
                .unwrap_or_default(),
            Err(_) => continue,
        };
        let changed = if rescan {
            repos.into_keys().collect()
        } else {
            changed_repos(&paths, &repos, &mut rules)
        };
        if !changed.is_empty() {
            let _ = app.emit("git:changed", changed);
        }
    }
}

fn collect(paths: &mut Paths, event: notify::Result<Event>) -> bool {
    let Ok(event) = event else { return true };
    if matches!(event.kind, EventKind::Access(_)) {
        return false;
    }
    let rescan = event.need_rescan();
    let content_only = matches!(event.kind, EventKind::Modify(ModifyKind::Any));
    for path in event.paths {
        *paths.entry(path).or_insert(true) &= content_only;
    }
    rescan
}

fn start(app: &AppHandle) -> Result<WatchInner, String> {
    let (tx, rx) = mpsc::sync_channel(MAX_QUEUED_EVENTS);
    let watcher = RecommendedWatcher::new(
        move |event| {
            let _ = tx.try_send(event);
        },
        Config::default(),
    )
    .map_err(|e| e.to_string())?;
    let app = app.clone();
    std::thread::Builder::new()
        .name("terax-git-watch".into())
        .spawn(move || drain_loop(rx, app))
        .map_err(|e| e.to_string())?;
    Ok(WatchInner {
        watcher,
        repos: HashMap::new(),
    })
}

/// Replaces the set of repositories whose changes are reported as `git:changed`.
#[tauri::command]
pub async fn git_watch(repo_roots: Vec<String>, app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let registry = app.state::<WorkspaceRegistry>();
        let wanted: HashMap<String, PathBuf> = repo_roots
            .into_iter()
            .take(MAX_ROOTS)
            .filter_map(|root| {
                let resolved = authorized_repo_root(&registry, &root, &WorkspaceEnv::Local).ok()?;
                Some((root, resolved.local_path))
            })
            .collect();
        let state = app.state::<GitWatchState>();
        let mut guard = state.inner.lock().map_err(|_| "git watch unavailable")?;
        if guard.is_none() {
            if wanted.is_empty() {
                return Ok(());
            }
            *guard = Some(start(&app)?);
        }
        let inner = guard.as_mut().ok_or("git watch unavailable")?;
        let stale: Vec<String> = inner
            .repos
            .keys()
            .filter(|root| !wanted.contains_key(*root))
            .cloned()
            .collect();
        for root in stale {
            if let Some(repo) = inner.repos.remove(&root) {
                let _ = inner.watcher.unwatch(&repo.root);
                if let Some(dir) = repo.git_dir {
                    let _ = inner.watcher.unwatch(&dir);
                }
            }
        }
        for (name, root) in wanted {
            if inner.repos.contains_key(&name) {
                continue;
            }
            if let Err(e) = inner.watcher.watch(&root, RecursiveMode::Recursive) {
                log::debug!("git watch {} failed: {e}", root.display());
                continue;
            }
            let git_dir = external_git_dir(&root).filter(|dir| {
                inner
                    .watcher
                    .watch(dir, RecursiveMode::NonRecursive)
                    .is_ok()
            });
            inner.repos.insert(name, WatchedRepo { root, git_dir });
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

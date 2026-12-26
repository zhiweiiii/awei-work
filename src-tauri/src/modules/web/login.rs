//! Password attempts: counting, lockout, and a log line for each.

use std::collections::VecDeque;
use std::net::{IpAddr, TcpStream};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use super::auth;

const MAX_FAILURES: u32 = 5;
const LOCKOUT: Duration = Duration::from_secs(20 * 60);
const RECENT: Duration = Duration::from_secs(24 * 60 * 60);

struct Guard {
    failures: u32,
    locked_until: Option<Instant>,
    /// Attempts turned away during the current lockout.
    rejected: u64,
}

/// Held while a password is verified, so parallel requests cannot slip more
/// guesses in than the counter allows.
static GUARD: Mutex<Guard> = Mutex::new(Guard {
    failures: 0,
    locked_until: None,
    rejected: 0,
});

/// Separate from `GUARD`: the desktop polls this and must not wait for a hash.
static HISTORY: Mutex<History> = Mutex::new(History {
    failed: VecDeque::new(),
    locked_until: None,
});

struct History {
    failed: VecDeque<Instant>,
    locked_until: Option<Instant>,
}

pub enum Outcome {
    Accepted(String),
    Wrong { left: u32 },
    Locked(Duration),
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn attempt(password: &str, client: &str) -> Outcome {
    let mut guard = lock(&GUARD);
    let now = Instant::now();
    if let Some(until) = guard.locked_until {
        if until > now {
            guard.rejected += 1;
            return Outcome::Locked(until - now);
        }
        log::warn!(
            "web login: lockout ended, {} attempts were turned away",
            guard.rejected
        );
        clear(&mut guard);
    }
    if let Some(token) = auth::verify(password) {
        log::info!("web login: accepted from {client}");
        clear(&mut guard);
        return Outcome::Accepted(token);
    }
    guard.failures += 1;
    lock(&HISTORY).failed.push_back(now);
    log::warn!(
        "web login: wrong password from {client} ({}/{MAX_FAILURES})",
        guard.failures
    );
    if guard.failures < MAX_FAILURES {
        return Outcome::Wrong {
            left: MAX_FAILURES - guard.failures,
        };
    }
    guard.locked_until = Some(now + LOCKOUT);
    lock(&HISTORY).locked_until = guard.locked_until;
    log::warn!("web login: locked for {} minutes", LOCKOUT.as_secs() / 60);
    Outcome::Locked(LOCKOUT)
}

fn clear(guard: &mut Guard) {
    guard.failures = 0;
    guard.locked_until = None;
    guard.rejected = 0;
    lock(&HISTORY).locked_until = None;
}

/// A new password set at the desktop is proof enough to end a lockout.
pub fn unlock() {
    clear(&mut lock(&GUARD));
}

/// Wrong passwords in the last 24 hours, and whether login is locked now.
pub fn recent() -> (usize, bool) {
    let mut history = lock(&HISTORY);
    let now = Instant::now();
    while history
        .failed
        .front()
        .is_some_and(|at| now.duration_since(*at) > RECENT)
    {
        history.failed.pop_front();
    }
    let locked = history.locked_until.is_some_and(|until| until > now);
    (history.failed.len(), locked)
}

/// Who is asking, for the log only. Behind a tunnel the peer is this machine,
/// and the address the proxy reports is the only one there is. It can be
/// forged, so nothing is decided on it.
pub fn client(stream: &TcpStream, head: &str) -> String {
    let Ok(peer) = stream.peer_addr() else {
        return "unknown".into();
    };
    if !peer.ip().is_loopback() {
        return peer.ip().to_string();
    }
    let header = |name: &str| {
        head.lines().find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.trim()
                .eq_ignore_ascii_case(name)
                .then(|| value.rsplit(',').next().unwrap_or(value).trim())
                .and_then(|value| value.parse::<IpAddr>().ok())
        })
    };
    match header("x-real-ip").or_else(|| header("x-forwarded-for")) {
        Some(ip) => format!("{ip} (forwarded)"),
        None => format!("{} (local or tunnel)", peer.ip()),
    }
}

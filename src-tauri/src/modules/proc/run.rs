use std::fmt::Display;
use std::io::{Error, Read, Result, Write};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use shared_child::SharedChild;

use super::job::ProcessJob;

pub enum RunError {
    Spawn(Error),
    Io(Error),
}

impl Display for RunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RunError::Spawn(e) | RunError::Io(e) => e.fmt(f),
        }
    }
}

pub struct RunOutput {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
    /// None when the command timed out or was killed.
    pub exit_code: Option<i32>,
    pub timed_out: bool,
}

/// Runs a command to completion. Each stream keeps at most `limit` bytes, and
/// the whole process tree is killed once the command exits or times out.
pub fn run(
    cmd: &mut Command,
    stdin: Option<&[u8]>,
    timeout: Duration,
    limit: usize,
) -> std::result::Result<RunOutput, RunError> {
    run_with_child(cmd, stdin, timeout, limit, |_| ())
}

/// Like `run`, handing the child to `watch` and keeping what it returns until
/// the command ends. Killing the child from another thread ends the whole tree.
pub fn run_with_child<G>(
    cmd: &mut Command,
    stdin: Option<&[u8]>,
    timeout: Duration,
    limit: usize,
    watch: impl FnOnce(&Arc<SharedChild>) -> G,
) -> std::result::Result<RunOutput, RunError> {
    super::hide_console(cmd);
    cmd.stdin(if stdin.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    let child = Arc::new(SharedChild::spawn(cmd).map_err(RunError::Spawn)?);
    let reap = || {
        let _ = child.kill();
        let _ = child.wait();
    };
    let job = ProcessJob::create_for(child.id()).map_err(|e| {
        reap();
        RunError::Io(e)
    })?;
    let _watch = watch(&child);

    let input = stdin.zip(child.take_stdin()).map(|(bytes, mut pipe)| {
        let bytes = bytes.to_vec();
        thread::spawn(move || pipe.write_all(&bytes))
    });
    let stdout = child.take_stdout();
    let stderr = child.take_stderr();
    let stdout = thread::spawn(move || stdout.map(|pipe| drain(pipe, limit)));
    let stderr = thread::spawn(move || stderr.map(|pipe| drain(pipe, limit)));

    let waited = child.wait_timeout(timeout);
    drop(job);
    let status = match waited {
        Ok(Some(status)) => Some(status),
        Ok(None) => {
            reap();
            None
        }
        Err(e) => {
            reap();
            return Err(RunError::Io(e));
        }
    };
    if let Some(input) = input {
        let written: Result<()> = input
            .join()
            .unwrap_or_else(|_| Err(Error::other("process input worker failed")));
        if status.is_some_and(|status| status.success()) {
            written.map_err(RunError::Io)?;
        }
    }
    let (stdout, stdout_truncated) = stdout.join().ok().flatten().unwrap_or_default();
    let (stderr, stderr_truncated) = stderr.join().ok().flatten().unwrap_or_default();
    Ok(RunOutput {
        stdout,
        stderr,
        stdout_truncated,
        stderr_truncated,
        exit_code: status.and_then(|status| status.code()),
        timed_out: status.is_none(),
    })
}

/// Reads to the end so the writer never blocks, keeping the first `limit` bytes.
pub fn drain(mut reader: impl Read, limit: usize) -> (Vec<u8>, bool) {
    let mut out = Vec::new();
    let mut buf = [0u8; 16 * 1024];
    let mut truncated = false;
    while let Ok(n) = reader.read(&mut buf) {
        if n == 0 {
            break;
        }
        let take = n.min(limit - out.len());
        out.extend_from_slice(&buf[..take]);
        truncated |= take < n;
    }
    (out, truncated)
}

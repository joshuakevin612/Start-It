//! Real pseudo-terminals owned by the backend, so sessions outlive any UI view.
//! Phase 2 Bays are sessions with an agent owner.
use crate::{Error, Result};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

const SCROLLBACK: usize = 256 * 1024;
/// ConPTY holds a program back until something answers its cursor position query.
const CURSOR_QUERY: &[u8] = b"\x1b[6n";

pub type Sink = Box<dyn Fn(&[u8]) + Send>;
pub type OnExit = Box<dyn FnOnce(&str, u32) + Send>;

#[derive(Debug, Clone, Serialize)]
pub struct SessionInfo {
    pub id: String,
    pub title: String,
    pub cwd: String,
    pub owner: String,
    pub exit_code: Option<u32>,
}

#[derive(Default)]
struct Output {
    buffer: VecDeque<u8>,
    sink: Option<Sink>,
    last: Option<Instant>,
}

struct Session {
    info: SessionInfo,
    output: Arc<Mutex<Output>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    master: Option<Box<dyn MasterPty + Send>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    #[cfg(windows)]
    job: Option<win32job::Job>,
}

type Sessions = Arc<Mutex<HashMap<String, Session>>>;

#[derive(Default, Clone)]
pub struct PtyManager {
    sessions: Sessions,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn err(e: impl std::fmt::Display) -> Error {
    Error::Terminal(e.to_string())
}

pub fn default_shell() -> String {
    if cfg!(windows) {
        let has_pwsh = std::env::var_os("PATH")
            .is_some_and(|p| std::env::split_paths(&p).any(|d| d.join("pwsh.exe").is_file()));
        if has_pwsh {
            "pwsh.exe".into()
        } else {
            "powershell.exe".into()
        }
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into())
    }
}

/// How to run one command line in the user's shell, so `.cmd` and `.ps1` shims work.
pub fn shell_command(line: &str) -> (String, Vec<String>) {
    let flags: &[&str] = if cfg!(windows) { &["-NoLogo", "-ExecutionPolicy", "Bypass", "-Command"] } else { &["-c"] };
    let mut args: Vec<String> = flags.iter().map(|f| f.to_string()).collect();
    args.push(line.to_string());
    (default_shell(), args)
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.max(2), rows: rows.max(1), pixel_width: 0, pixel_height: 0 }
}

impl PtyManager {
    #[allow(clippy::too_many_arguments)]
    pub fn spawn(
        &self,
        program: &str,
        args: &[String],
        cwd: &Path,
        owner: &str,
        env: &[(&str, String)],
        dims: (u16, u16),
        on_exit: OnExit,
    ) -> Result<SessionInfo> {
        let pair = native_pty_system().openpty(size(dims.0, dims.1)).map_err(err)?;
        let mut cmd = CommandBuilder::new(program);
        cmd.args(args);
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");
        for (key, value) in env {
            cmd.env(key, value);
        }
        let mut child = pair.slave.spawn_command(cmd).map_err(err)?;
        drop(pair.slave);

        #[cfg(windows)]
        let job = {
            // Killing the job takes the whole process tree, not just the shell.
            let mut limits = win32job::ExtendedLimitInfo::new();
            limits.limit_kill_on_job_close();
            match (win32job::Job::create_with_limit_info(&limits), child.as_raw_handle()) {
                (Ok(job), Some(handle)) => job.assign_process(handle as isize).ok().map(|_| job),
                _ => None,
            }
        };

        let mut reader = pair.master.try_clone_reader().map_err(err)?;
        let writer = pair.master.take_writer().map_err(err)?;
        let info = SessionInfo {
            id: uuid::Uuid::now_v7().to_string(),
            title: Path::new(program)
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| program.to_string()),
            cwd: cwd.to_string_lossy().into_owned(),
            owner: owner.to_string(),
            exit_code: None,
        };
        let output = Arc::new(Mutex::new(Output::default()));
        let writer = Arc::new(Mutex::new(writer));
        let answer = writer.clone();
        lock(&self.sessions).insert(
            info.id.clone(),
            Session {
                info: info.clone(),
                output: output.clone(),
                writer: writer.clone(),
                master: Some(pair.master),
                killer: child.clone_killer(),
                #[cfg(windows)]
                job,
            },
        );

        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let mut out = lock(&output);
                let mut chunk = buf[..n].to_vec();
                // With no view attached (a scheduled Bay), answer here, and keep the query
                // out of the scrollback so a later view does not answer it twice.
                if out.sink.is_none() {
                    if let Some(at) = chunk.windows(CURSOR_QUERY.len()).position(|w| w == CURSOR_QUERY) {
                        chunk.drain(at..at + CURSOR_QUERY.len());
                        // On its own thread: a long write in progress holds the writer, and
                        // it can only finish while this thread keeps draining output.
                        let answer = answer.clone();
                        std::thread::spawn(move || {
                            let mut writer = lock(&answer);
                            let _ = writer.write_all(b"\x1b[1;1R").and_then(|()| writer.flush());
                        });
                    }
                }
                out.buffer.extend(&chunk);
                let excess = out.buffer.len().saturating_sub(SCROLLBACK);
                out.buffer.drain(..excess);
                out.last = Some(Instant::now());
                if let Some(sink) = &out.sink {
                    sink(&chunk);
                }
            }
        });

        let sessions = self.sessions.clone();
        let id = info.id.clone();
        std::thread::spawn(move || {
            let code = child.wait().map(|s| s.exit_code()).unwrap_or(1);
            let master = lock(&sessions).get_mut(&id).and_then(|s| {
                s.info.exit_code = Some(code);
                s.master.take()
            });
            drop(master); // closing the console ends the reader thread; done outside the lock
            on_exit(&id, code);
        });
        Ok(info)
    }

    /// The recent output of a running session and how long it has been quiet.
    pub fn activity(&self, id: &str) -> Option<(String, Duration)> {
        let output = self
            .with(id, |s| match s.info.exit_code {
                None => Ok(s.output.clone()),
                Some(_) => Err(Error::Terminal("exited".into())),
            })
            .ok()?;
        let out = lock(&output);
        let skip = out.buffer.len().saturating_sub(16 * 1024);
        let tail: Vec<u8> = out.buffer.iter().skip(skip).copied().collect();
        Some((String::from_utf8_lossy(&tail).into_owned(), out.last.map_or(Duration::ZERO, |t| t.elapsed())))
    }

    /// Replay scrollback into `sink`, then stream live output to it.
    pub fn attach(&self, id: &str, sink: Sink) -> Result<()> {
        let output = self.with(id, |s| Ok(s.output.clone()))?;
        let mut out = lock(&output);
        let (a, b) = out.buffer.as_slices();
        let replay = [a, b].concat();
        if !replay.is_empty() {
            sink(&replay);
        }
        out.sink = Some(sink);
        Ok(())
    }

    pub fn write(&self, id: &str, data: &[u8]) -> Result<()> {
        let writer = self.with(id, |s| Ok(s.writer.clone()))?;
        let mut writer = lock(&writer);
        writer.write_all(data)?;
        writer.flush()?;
        Ok(())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<()> {
        self.with(id, |s| match &s.master {
            Some(m) => m.resize(size(cols, rows)).map_err(err),
            None => Ok(()),
        })
    }

    /// Kill the session's process tree and forget it.
    pub fn close(&self, id: &str) -> Result<()> {
        let session = lock(&self.sessions).remove(id);
        if let Some(mut s) = session {
            if s.info.exit_code.is_none() {
                let _ = s.killer.kill();
            }
            #[cfg(windows)]
            drop(s.job.take());
        }
        Ok(())
    }

    pub fn close_all(&self) -> usize {
        let ids: Vec<String> = lock(&self.sessions).keys().cloned().collect();
        for id in &ids {
            let _ = self.close(id);
        }
        ids.len()
    }

    pub fn list(&self) -> Vec<SessionInfo> {
        let mut all: Vec<_> = lock(&self.sessions).values().map(|s| s.info.clone()).collect();
        all.sort_by(|a, b| a.id.cmp(&b.id));
        all
    }

    fn with<T>(&self, id: &str, f: impl FnOnce(&Session) -> Result<T>) -> Result<T> {
        let sessions = lock(&self.sessions);
        let s = sessions
            .get(id)
            .ok_or_else(|| Error::Terminal("no such terminal".into()))?;
        f(s)
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    #[test]
    fn runs_a_real_command_and_replays_output() {
        let pty = PtyManager::default();
        let (exit_tx, exit_rx) = mpsc::channel();
        let args = ["/c".to_string(), "echo startit-pty-ok".to_string()];
        let on_exit: OnExit = Box::new(move |_, code| {
            let _ = exit_tx.send(code);
        });
        let info = pty
            .spawn("cmd.exe", &args, &std::env::temp_dir(), "user", &[], (80, 24), on_exit)
            .unwrap();
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        pty.attach(&info.id, Box::new(move |b| { let _ = tx.send(b.to_vec()); })).unwrap();
        // ConPTY waits for the terminal to answer its cursor query, as xterm.js does.
        pty.write(&info.id, b"\x1b[1;1R").unwrap();
        let mut seen = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(20);
        while Instant::now() < deadline && !String::from_utf8_lossy(&seen).contains("startit-pty-ok") {
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(200)) {
                seen.extend(chunk);
            }
        }
        assert!(String::from_utf8_lossy(&seen).contains("startit-pty-ok"));
        assert_eq!(exit_rx.recv_timeout(Duration::from_secs(20)).unwrap(), 0);
        assert_eq!(pty.list()[0].exit_code, Some(0));
        assert_eq!(pty.close_all(), 1);
        assert!(pty.list().is_empty());
    }

    #[test]
    fn runs_unwatched_with_its_environment() {
        let pty = PtyManager::default();
        let (exit_tx, exit_rx) = mpsc::channel();
        let (shell, args) = shell_command("echo got-$env:STARTIT_PROMPT; startit-probe");
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("startit-probe.cmd"), "@echo probe-on-path
").unwrap();
        let mut path = vec![dir.path().to_path_buf()];
        path.extend(std::env::split_paths(&std::env::var_os("PATH").unwrap()));
        let env = [
            ("PATH", std::env::join_paths(path).unwrap().to_string_lossy().into_owned()),
            ("STARTIT_PROMPT", "two words".to_string()),
        ];
        let on_exit: OnExit = Box::new(move |_, code| {
            let _ = exit_tx.send(code);
        });
        let info = pty.spawn(&shell, &args, &std::env::temp_dir(), "agent:t", &env, (200, 24), on_exit).unwrap();
        exit_rx.recv_timeout(Duration::from_secs(60)).expect("no view answered, yet it must not hang");
        std::thread::sleep(Duration::from_millis(500));
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        pty.attach(&info.id, Box::new(move |b| { let _ = tx.send(b.to_vec()); })).unwrap();
        let text = String::from_utf8_lossy(&rx.recv_timeout(Duration::from_secs(5)).unwrap()).into_owned();
        assert!(text.contains("got-two words"), "{text}");
        assert!(text.contains("probe-on-path"), "{text}");
        pty.close_all();
    }
}

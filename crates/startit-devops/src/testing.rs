//! Test runs of the workspace verify command, recorded in `test_runs`, and the
//! "run on every new commit" setting. The same command Squad uses to verify tasks.
use serde::Serialize;
use startit_core::db::{now_ms, Db};
use startit_core::{gatekeeper, git, squad, Error, Result};
use rusqlite::params;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

const OUTPUT_TAIL: usize = 8_000;
const TIMEOUT: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, Clone, Serialize)]
pub struct TestRun {
    pub id: i64,
    pub at: i64,
    /// "manual" or "commit".
    pub trigger: String,
    pub command: String,
    pub head: String,
    pub exit_code: Option<i32>,
    pub passed: bool,
    pub duration_ms: i64,
    pub output: String,
}

fn auto_key(workspace_id: &str) -> String {
    format!("tests.auto:{workspace_id}")
}

fn head_key(workspace_id: &str) -> String {
    format!("tests.head:{workspace_id}")
}

/// The last `OUTPUT_TAIL` characters, redacted.
fn tail(output: &str) -> String {
    let chars: Vec<char> = output.chars().collect();
    let start = chars.len().saturating_sub(OUTPUT_TAIL);
    gatekeeper::redact(&chars[start..].iter().collect::<String>())
}

/// Run the verify command now and record the result. The caller makes sure only one run
/// per workspace is active, and sets `stop` to end it.
pub fn run(db: &Db, workspace_id: &str, root: &Path, trigger: &str, stop: &AtomicBool) -> Result<TestRun> {
    let command = squad::verify_command(db, workspace_id)?
        .ok_or_else(|| Error::Invalid("set a test command first".into()))?;
    let head = git::head(root).ok().flatten().unwrap_or_default();
    let started = Instant::now();
    let outcome = squad::run_command(root, &command, TIMEOUT, stop)?;
    let run = TestRun {
        id: 0,
        at: now_ms(),
        trigger: trigger.to_string(),
        command,
        head,
        exit_code: outcome.exit_code,
        passed: outcome.passed,
        duration_ms: started.elapsed().as_millis() as i64,
        output: tail(&outcome.output),
    };
    let conn = db.conn();
    conn.execute(
        "INSERT INTO test_runs(workspace_id,at,trigger,command,head,exit_code,passed,duration_ms,output)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![workspace_id, run.at, run.trigger, run.command, run.head, run.exit_code, run.passed, run.duration_ms, run.output],
    )?;
    Ok(TestRun { id: conn.last_insert_rowid(), ..run })
}

pub fn history(db: &Db, workspace_id: &str, limit: u32) -> Result<Vec<TestRun>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT id,at,trigger,command,head,exit_code,passed,duration_ms,output FROM test_runs
         WHERE workspace_id=?1 ORDER BY id DESC LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![workspace_id, limit], |r| {
        Ok(TestRun {
            id: r.get(0)?,
            at: r.get(1)?,
            trigger: r.get(2)?,
            command: r.get(3)?,
            head: r.get(4)?,
            exit_code: r.get(5)?,
            passed: r.get(6)?,
            duration_ms: r.get(7)?,
            output: r.get(8)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn auto_enabled(db: &Db, workspace_id: &str) -> Result<bool> {
    Ok(db.setting(&auto_key(workspace_id))?.as_deref() == Some("1"))
}

/// Turning it on takes the current HEAD as the baseline: only later commits trigger a run.
pub fn set_auto(db: &Db, workspace_id: &str, root: &Path, on: bool) -> Result<()> {
    if on {
        let head = git::head(root)?.unwrap_or_default();
        db.set_setting(&head_key(workspace_id), &head)?;
    }
    db.set_setting(&auto_key(workspace_id), if on { "1" } else { "0" })
}

pub fn auto_workspaces(db: &Db) -> Result<Vec<String>> {
    let conn = db.conn();
    let mut stmt = conn.prepare("SELECT key FROM settings WHERE key LIKE 'tests.auto:%' AND value='1'")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    Ok(rows
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .filter_map(|k| k.strip_prefix("tests.auto:").map(str::to_string))
        .collect())
}

/// A commit that has not been tested yet, if auto-run is on. Marks it seen first, so a
/// failing or missing test command does not make the same commit run again every poll.
pub fn new_head(db: &Db, workspace_id: &str, root: &Path) -> Result<Option<String>> {
    if !auto_enabled(db, workspace_id)? {
        return Ok(None);
    }
    let Some(head) = git::head(root)? else { return Ok(None) };
    if db.setting(&head_key(workspace_id))?.as_deref() == Some(head.as_str()) {
        return Ok(None);
    }
    db.set_setting(&head_key(workspace_id), &head)?;
    Ok(Some(head))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        git::init(dir.path()).unwrap();
        dir
    }

    fn commit(root: &Path, name: &str) {
        std::fs::write(root.join(name), name).unwrap();
        for args in [&["add", "-A"][..], &["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", "commit", "-m", name]] {
            assert!(Command::new("git").current_dir(root).args(args).output().unwrap().status.success());
        }
    }

    #[test]
    fn records_pass_and_fail_with_redacted_output() {
        let db = Db::open_in_memory().unwrap();
        let dir = repo();
        let root = dir.path();
        let stop = AtomicBool::new(false);
        assert!(run(&db, "w", root, "manual", &stop).is_err(), "no command yet");
        commit(root, "a");
        squad::set_verify_command(&db, "w", "echo ghp_abcdefghijklmnopqrstuvwxyz0123456789 && exit 3").unwrap();
        let failed = run(&db, "w", root, "manual", &stop).unwrap();
        assert!(!failed.passed);
        assert_eq!(failed.exit_code, Some(3));
        assert!(!failed.output.contains("ghp_abcdefghijklmnop"), "{}", failed.output);
        assert_eq!(failed.head, git::head(root).unwrap().unwrap());
        squad::set_verify_command(&db, "w", "echo fine").unwrap();
        let ok = run(&db, "w", root, "commit", &stop).unwrap();
        assert!(ok.passed && ok.output.contains("fine"));
        let list = history(&db, "w", 10).unwrap();
        assert_eq!((list.len(), list[0].id, list[0].trigger.as_str()), (2, ok.id, "commit"));
        assert!(history(&db, "other", 10).unwrap().is_empty());
    }

    #[test]
    fn output_is_cut_to_the_tail() {
        let long = format!("{}END", "x".repeat(20_000));
        let t = tail(&long);
        assert_eq!(t.chars().count(), OUTPUT_TAIL);
        assert!(t.ends_with("END"));
    }

    #[test]
    fn a_stop_ends_a_running_test() {
        let db = Db::open_in_memory().unwrap();
        let dir = repo();
        squad::set_verify_command(&db, "w", if cfg!(windows) { "ping -n 30 127.0.0.1 >nul" } else { "sleep 30" }).unwrap();
        let stop = std::sync::Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let t = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(500));
            flag.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        let started = Instant::now();
        let r = run(&db, "w", dir.path(), "manual", &stop).unwrap();
        t.join().unwrap();
        assert!(!r.passed && r.output.contains("stopped by the user"));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn auto_run_fires_once_per_new_commit() {
        let db = Db::open_in_memory().unwrap();
        let dir = repo();
        let root = dir.path();
        assert_eq!(new_head(&db, "w", root).unwrap(), None, "off by default");
        commit(root, "a");
        set_auto(&db, "w", root, true).unwrap();
        assert!(auto_enabled(&db, "w").unwrap());
        assert_eq!(auto_workspaces(&db).unwrap(), ["w"]);
        assert_eq!(new_head(&db, "w", root).unwrap(), None, "the commit at enable time is the baseline");
        commit(root, "b");
        let head = git::head(root).unwrap().unwrap();
        assert_eq!(new_head(&db, "w", root).unwrap(), Some(head));
        assert_eq!(new_head(&db, "w", root).unwrap(), None, "only once");
        set_auto(&db, "w", root, false).unwrap();
        assert!(auto_workspaces(&db).unwrap().is_empty());
        commit(root, "c");
        assert_eq!(new_head(&db, "w", root).unwrap(), None);
    }
}

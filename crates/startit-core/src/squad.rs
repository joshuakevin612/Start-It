//! Squad tasks. A task is "done" only after the user's test command passed when the
//! app itself ran it, and after the Critic approved it when the Squad has one.
use crate::db::{now_ms, Db};
use crate::{claims, Error, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub const VERIFY_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const OUTPUT_TAIL: usize = 4_000;

#[derive(Debug, Clone, Serialize)]
pub struct Task {
    pub id: i64,
    pub title: String,
    pub detail: String,
    pub assignee: String,
    /// "todo", "doing", "verifying", "review" or "done".
    pub status: String,
    pub depends_on: Vec<i64>,
    pub paths: Vec<String>,
    pub summary: String,
    /// Test output after a failed verification, or the Critic's notes.
    pub note: String,
}

#[derive(Debug, Default)]
pub struct NewTask {
    pub title: String,
    pub detail: String,
    pub assignee: String,
    pub depends_on: Vec<i64>,
    pub paths: Vec<String>,
}

const COLUMNS: &str = "id,title,detail,assignee,status,depends_on,paths,summary,note";

fn row(r: &rusqlite::Row) -> rusqlite::Result<Task> {
    let json = |i: usize| -> rusqlite::Result<String> { r.get(i) };
    Ok(Task {
        id: r.get(0)?,
        title: r.get(1)?,
        detail: r.get(2)?,
        assignee: r.get(3)?,
        status: r.get(4)?,
        depends_on: serde_json::from_str(&json(5)?).unwrap_or_default(),
        paths: serde_json::from_str(&json(6)?).unwrap_or_default(),
        summary: r.get(7)?,
        note: r.get(8)?,
    })
}

fn all(conn: &Connection, workspace_id: &str) -> Result<Vec<Task>> {
    let mut stmt = conn.prepare(&format!("SELECT {COLUMNS} FROM tasks WHERE workspace_id=?1 ORDER BY id"))?;
    let rows = stmt.query_map([workspace_id], row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn list(db: &Db, workspace_id: &str) -> Result<Vec<Task>> {
    all(&db.conn(), workspace_id)
}

pub fn get(db: &Db, workspace_id: &str, id: i64) -> Result<Task> {
    db.conn()
        .query_row(
            &format!("SELECT {COLUMNS} FROM tasks WHERE workspace_id=?1 AND id=?2"),
            params![workspace_id, id],
            row,
        )
        .optional()?
        .ok_or_else(|| Error::Invalid(format!("there is no task #{id}")))
}

pub fn add(db: &Db, workspace_id: &str, root: &Path, task: NewTask) -> Result<i64> {
    if task.title.trim().is_empty() {
        return Err(Error::Invalid("a task needs a title".into()));
    }
    let paths = task
        .paths
        .iter()
        .map(|p| claims::normalize(root, p))
        .collect::<Result<Vec<_>>>()?;
    for dep in &task.depends_on {
        get(db, workspace_id, *dep)?;
    }
    let conn = db.conn();
    conn.execute(
        "INSERT INTO tasks(workspace_id,title,detail,assignee,status,depends_on,paths,summary,note,updated_at,created_at)
         VALUES(?1,?2,?3,?4,'todo',?5,?6,'','',?7,?7)",
        params![
            workspace_id,
            crate::gatekeeper::redact(task.title.trim()),
            crate::gatekeeper::redact(&task.detail),
            task.assignee.trim(),
            serde_json::to_string(&task.depends_on).unwrap_or_default(),
            serde_json::to_string(&paths).unwrap_or_default(),
            now_ms()
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

/// Move a task from one status to another, failing if someone else moved it first.
fn advance(db: &Db, id: i64, from: &str, to: &str, summary: Option<&str>, note: &str) -> Result<()> {
    let changed = db.conn().execute(
        "UPDATE tasks SET status=?3, summary=COALESCE(?4,summary), note=?5, updated_at=?6
         WHERE id=?1 AND status=?2",
        params![id, from, to, summary, note, now_ms()],
    )?;
    if changed == 0 {
        return Err(Error::Invalid(format!("task #{id} is not in the \"{from}\" state")));
    }
    Ok(())
}

fn blocked_by(tasks: &[Task], task: &Task) -> Vec<i64> {
    task.depends_on
        .iter()
        .copied()
        .filter(|d| tasks.iter().any(|t| t.id == *d && t.status != "done"))
        .collect()
}

/// What `agent` should work on now. A Critic reviews; everyone else implements.
pub fn next_for(db: &Db, workspace_id: &str, agent: &str, is_critic: bool) -> Result<Option<Task>> {
    let tasks = list(db, workspace_id)?;
    if is_critic {
        return Ok(tasks.into_iter().find(|t| t.status == "review" && t.assignee != agent));
    }
    let mine = |t: &&Task| t.assignee == agent;
    let ready = |t: &&Task| t.status == "todo" && blocked_by(&tasks, t).is_empty();
    Ok(tasks
        .iter()
        .filter(mine)
        .find(|t| t.status == "doing")
        .or_else(|| tasks.iter().filter(mine).find(ready))
        .or_else(|| tasks.iter().filter(|t| t.assignee.is_empty()).find(ready))
        .cloned())
}

/// Take a task and claim its files, so no other agent can start overlapping work.
pub fn start(db: &Db, workspace_id: &str, id: i64, agent: &str) -> Result<Task> {
    let task = get(db, workspace_id, id)?;
    if !task.assignee.is_empty() && task.assignee != agent {
        return Err(Error::Denied(format!("task #{id} is assigned to {}", task.assignee)));
    }
    let waiting = blocked_by(&list(db, workspace_id)?, &task);
    if !waiting.is_empty() {
        return Err(Error::Invalid(format!("task #{id} waits for {waiting:?}")));
    }
    if !task.paths.is_empty() {
        claims::acquire(db, workspace_id, agent, &task.paths, claims::DEFAULT_TTL_MINUTES)?;
    }
    {
        let mut conn = db.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE tasks SET status='doing', assignee=?2, updated_at=?3
             WHERE id=?1 AND status IN ('todo','doing') AND assignee IN ('',?2)",
            params![id, agent, now_ms()],
        )?;
        if changed == 0 {
            return Err(Error::Invalid(format!("task #{id} cannot be started now")));
        }
        tx.commit()?;
    }
    get(db, workspace_id, id)
}

fn verify_key(workspace_id: &str) -> String {
    format!("verify.{workspace_id}")
}

/// Only the app calls this: agents must not choose what counts as a passing test.
pub fn set_verify_command(db: &Db, workspace_id: &str, command: &str) -> Result<()> {
    db.set_setting(&verify_key(workspace_id), command.trim())
}

pub fn verify_command(db: &Db, workspace_id: &str) -> Result<Option<String>> {
    Ok(db.setting(&verify_key(workspace_id))?.filter(|c| !c.is_empty()))
}

/// The Maker says the work is ready. The app now has to verify it.
pub fn submit(db: &Db, workspace_id: &str, id: i64, agent: &str, summary: &str) -> Result<()> {
    let task = get(db, workspace_id, id)?;
    if task.assignee != agent {
        return Err(Error::Denied(format!("task #{id} is not assigned to {agent}")));
    }
    if verify_command(db, workspace_id)?.is_none() {
        return Err(Error::Invalid(
            "no test command is set, so this cannot be verified. Ask the user to set one in the Squad panel".into(),
        ));
    }
    advance(db, id, "doing", "verifying", Some(&crate::gatekeeper::redact(summary)), "")
}

fn finish(db: &Db, workspace_id: &str, task: &Task, from: &str, note: &str) -> Result<()> {
    advance(db, task.id, from, "done", None, note)?;
    if !task.paths.is_empty() {
        claims::release(db, workspace_id, &task.assignee, &task.paths)?;
    }
    Ok(())
}

pub fn review(db: &Db, workspace_id: &str, id: i64, reviewer: &str, approve: bool, notes: &str) -> Result<()> {
    let task = get(db, workspace_id, id)?;
    if task.assignee == reviewer {
        return Err(Error::Denied("the author cannot review their own task".into()));
    }
    let notes = crate::gatekeeper::redact(notes);
    if approve {
        finish(db, workspace_id, &task, "review", &notes)
    } else if notes.trim().is_empty() {
        Err(Error::Invalid("say what needs to change".into()))
    } else {
        advance(db, id, "review", "doing", None, &notes)
    }
}

pub fn delete(db: &Db, workspace_id: &str, id: i64) -> Result<()> {
    let task = get(db, workspace_id, id)?;
    db.conn().execute("DELETE FROM tasks WHERE id=?1", [id])?;
    if !task.paths.is_empty() && !task.assignee.is_empty() {
        claims::release(db, workspace_id, &task.assignee, &task.paths)?;
    }
    Ok(())
}

pub struct Outcome {
    pub passed: bool,
    pub exit_code: Option<i32>,
    pub output: String,
}

/// Run the test command in the workspace, killing its whole process tree on timeout or stop.
pub fn run_command(root: &Path, command: &str, timeout: Duration, stop: &AtomicBool) -> Result<Outcome> {
    let log = std::env::temp_dir().join(format!("startit-verify-{}.log", uuid::Uuid::now_v7()));
    let file = std::fs::File::create(&log)?;
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("cmd.exe");
        // Passed through untouched, so quotes and `&&` mean what they do in a terminal.
        cmd.raw_arg(format!("/d /s /c \"{command}\""));
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        cmd
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut cmd = std::process::Command::new("sh");
        cmd.args(["-c", command]);
        cmd
    };
    cmd.current_dir(root)
        .stdin(std::process::Stdio::null())
        .stdout(file.try_clone()?)
        .stderr(file);
    let mut child = cmd.spawn()?;
    #[cfg(windows)]
    let _job = {
        use std::os::windows::io::AsRawHandle;
        let mut limits = win32job::ExtendedLimitInfo::new();
        limits.limit_kill_on_job_close();
        win32job::Job::create_with_limit_info(&limits)
            .ok()
            .filter(|job| job.assign_process(child.as_raw_handle() as isize).is_ok())
    };
    let started = Instant::now();
    let (status, why) = loop {
        if let Some(status) = child.try_wait()? {
            break (Some(status), "");
        }
        let why = if stop.load(Ordering::SeqCst) {
            "stopped by the user"
        } else if started.elapsed() > timeout {
            "timed out"
        } else {
            std::thread::sleep(Duration::from_millis(100));
            continue;
        };
        let _ = child.kill();
        let _ = child.wait();
        break (None, why);
    };
    let bytes = std::fs::read(&log).unwrap_or_default();
    let _ = std::fs::remove_file(&log);
    let text = String::from_utf8_lossy(&bytes[bytes.len().saturating_sub(OUTPUT_TAIL)..]).into_owned();
    let exit_code = status.and_then(|s| s.code());
    Ok(Outcome {
        passed: status.is_some_and(|s| s.success()),
        exit_code,
        output: crate::gatekeeper::redact(&format!("{text}{why}")),
    })
}

/// Workspaces with work waiting for the test command.
pub fn verifying_workspaces(db: &Db) -> Result<Vec<String>> {
    let conn = db.conn();
    let mut stmt = conn.prepare("SELECT DISTINCT workspace_id FROM tasks WHERE status='verifying'")?;
    let rows = stmt.query_map([], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Emergency stop: nothing is left waiting to run.
pub fn cancel_verifying(db: &Db) -> Result<()> {
    db.conn().execute(
        "UPDATE tasks SET status='doing', note='Verification was stopped by the user.' WHERE status='verifying'",
        [],
    )?;
    Ok(())
}

/// Verify one submitted task, if there is one. Returns its id and whether it passed.
pub fn verify_next(
    db: &Db,
    workspace_id: &str,
    root: &Path,
    has_critic: bool,
    stop: &AtomicBool,
) -> Result<Option<(i64, bool)>> {
    let Some(task) = list(db, workspace_id)?.into_iter().find(|t| t.status == "verifying") else {
        return Ok(None);
    };
    let Some(command) = verify_command(db, workspace_id)? else {
        advance(db, task.id, "verifying", "doing", None, "The test command was removed.")?;
        return Ok(Some((task.id, false)));
    };
    let outcome = run_command(root, &command, VERIFY_TIMEOUT, stop)?;
    db.conn().execute(
        "INSERT INTO verifications(task_id,at,command,exit_code,passed,output) VALUES(?1,?2,?3,?4,?5,?6)",
        params![task.id, now_ms(), command, outcome.exit_code, outcome.passed, outcome.output],
    )?;
    if !outcome.passed {
        let note = format!("`{command}` failed:\n{}", outcome.output);
        advance(db, task.id, "verifying", "doing", None, &note)?;
    } else if has_critic {
        advance(db, task.id, "verifying", "review", None, &format!("`{command}` passed."))?;
    } else {
        finish(db, workspace_id, &task, "verifying", &format!("`{command}` passed."))?;
    }
    Ok(Some((task.id, outcome.passed)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(title: &str, assignee: &str, paths: &[&str]) -> NewTask {
        NewTask {
            title: title.into(),
            assignee: assignee.into(),
            paths: paths.iter().map(|p| p.to_string()).collect(),
            ..Default::default()
        }
    }

    #[test]
    fn done_only_after_tests_pass_and_critic_approves() {
        let db = Db::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let a = add(&db, "w", root, task("a", "maker-1", &["src"])).unwrap();
        let b = add(&db, "w", root, NewTask { depends_on: vec![a], ..task("b", "maker-2", &["src/x.rs"]) }).unwrap();

        assert!(next_for(&db, "w", "maker-2", false).unwrap().is_none(), "b waits for a");
        assert!(start(&db, "w", a, "maker-2").is_err());
        start(&db, "w", a, "maker-1").unwrap();
        assert!(submit(&db, "w", a, "maker-1", "did it").is_err(), "no test command");

        set_verify_command(&db, "w", "exit 3").unwrap();
        submit(&db, "w", a, "maker-1", "did it").unwrap();
        let stop = AtomicBool::new(false);
        assert_eq!(verify_next(&db, "w", root, true, &stop).unwrap(), Some((a, false)));
        assert_eq!(get(&db, "w", a).unwrap().status, "doing");

        set_verify_command(&db, "w", "echo \"two words\" && echo fine").unwrap();
        submit(&db, "w", a, "maker-1", "fixed").unwrap();
        assert_eq!(verify_next(&db, "w", root, true, &stop).unwrap(), Some((a, true)));
        assert_eq!(get(&db, "w", a).unwrap().status, "review");
        assert!(review(&db, "w", a, "maker-1", true, "").is_err(), "no self review");
        assert!(review(&db, "w", a, "critic", false, " ").is_err());
        review(&db, "w", a, "critic", true, "good").unwrap();
        assert_eq!(get(&db, "w", a).unwrap().status, "done");
        assert!(claims::list(&db, "w").unwrap().is_empty());
        assert_eq!(next_for(&db, "w", "maker-2", false).unwrap().unwrap().id, b);
    }

    #[test]
    fn a_hanging_command_is_killed() {
        let dir = tempfile::tempdir().unwrap();
        let command = if cfg!(windows) { "ping -n 30 127.0.0.1 >nul" } else { "sleep 30" };
        let outcome = run_command(dir.path(), command, Duration::from_millis(800), &AtomicBool::new(false)).unwrap();
        assert!(!outcome.passed);
        assert!(outcome.output.contains("timed out"));
    }
}

//! Scheduled prompts for one agent or a whole Squad, optionally recurring.
use crate::bays::AgentSpec;
use crate::db::{now_ms, Db};
use crate::{Error, Result};
use rusqlite::{params, TransactionBehavior};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Schedule {
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub workspace_id: String,
    pub title: String,
    pub spec: AgentSpec,
    /// Start a Squad with the prompt as its goal, instead of a single agent.
    pub squad: bool,
    pub prompt: String,
    pub next_run: i64,
    pub every_minutes: Option<i64>,
    pub enabled: bool,
    #[serde(default)]
    pub last_run: Option<i64>,
    #[serde(default)]
    pub last_result: String,
}

const COLUMNS: &str = "id,workspace_id,title,spec,squad,prompt,next_run,every_minutes,enabled,last_run,last_result";

fn row(r: &rusqlite::Row) -> rusqlite::Result<Schedule> {
    let spec: String = r.get(3)?;
    Ok(Schedule {
        id: r.get(0)?,
        workspace_id: r.get(1)?,
        title: r.get(2)?,
        spec: serde_json::from_str(&spec).unwrap_or(AgentSpec {
            command: String::new(),
            prompt_flag: None,
            ready_text: String::new(),
        }),
        squad: r.get(4)?,
        prompt: r.get(5)?,
        next_run: r.get(6)?,
        every_minutes: r.get(7)?,
        enabled: r.get(8)?,
        last_run: r.get(9)?,
        last_result: r.get(10)?,
    })
}

pub fn list(db: &Db, workspace_id: &str) -> Result<Vec<Schedule>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(&format!("SELECT {COLUMNS} FROM schedules WHERE workspace_id=?1 ORDER BY next_run"))?;
    let rows = stmt.query_map([workspace_id], row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn add(db: &Db, s: &Schedule) -> Result<i64> {
    if s.title.trim().is_empty() || s.prompt.trim().is_empty() || s.spec.command.trim().is_empty() {
        return Err(Error::Invalid("a schedule needs a title, a command and a prompt".into()));
    }
    if s.every_minutes.is_some_and(|m| m < 5) {
        return Err(Error::Invalid("repeat every 5 minutes or more".into()));
    }
    let conn = db.conn();
    conn.execute(
        "INSERT INTO schedules(workspace_id,title,spec,squad,prompt,next_run,every_minutes,enabled,last_result)
         VALUES(?1,?2,?3,?4,?5,?6,?7,1,'')",
        params![
            s.workspace_id,
            s.title.trim(),
            serde_json::to_string(&s.spec).unwrap_or_default(),
            s.squad,
            crate::gatekeeper::redact(&s.prompt),
            s.next_run,
            s.every_minutes
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn delete(db: &Db, id: i64) -> Result<()> {
    db.conn().execute("DELETE FROM schedules WHERE id=?1", [id])?;
    Ok(())
}

pub fn set_enabled(db: &Db, id: i64, enabled: bool) -> Result<()> {
    db.conn().execute("UPDATE schedules SET enabled=?2 WHERE id=?1", params![id, enabled])?;
    Ok(())
}

pub fn record_result(db: &Db, id: i64, result: &str) -> Result<()> {
    db.conn().execute("UPDATE schedules SET last_result=?2 WHERE id=?1", params![id, result])?;
    Ok(())
}

/// Everything due at `now`, already moved to its next time so it cannot fire twice.
/// Runs missed while the app was closed fire once, not once per missed interval.
pub fn take_due(db: &Db, now: i64) -> Result<Vec<Schedule>> {
    let mut conn = db.conn();
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let due: Vec<Schedule> = {
        let mut stmt = tx.prepare(&format!("SELECT {COLUMNS} FROM schedules WHERE enabled=1 AND next_run<=?1"))?;
        let rows = stmt.query_map([now], row)?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for s in &due {
        let (next, enabled) = match s.every_minutes {
            Some(m) => {
                let step = m * 60_000;
                (s.next_run + ((now - s.next_run) / step + 1) * step, true)
            }
            None => (s.next_run, false),
        };
        tx.execute(
            "UPDATE schedules SET next_run=?2, enabled=?3, last_run=?4, last_result='starting' WHERE id=?1",
            params![s.id, next, enabled, now_ms()],
        )?;
    }
    tx.commit()?;
    Ok(due)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fires_once_and_skips_missed_intervals() {
        let db = Db::open_in_memory().unwrap();
        let base = Schedule {
            id: 0,
            workspace_id: "w".into(),
            title: "t".into(),
            spec: AgentSpec { command: "claude".into(), prompt_flag: Some(String::new()), ready_text: String::new() },
            squad: false,
            prompt: "go".into(),
            next_run: 1_000,
            every_minutes: Some(10),
            enabled: true,
            last_run: None,
            last_result: String::new(),
        };
        add(&db, &base).unwrap();
        add(&db, &Schedule { every_minutes: None, title: "once".into(), ..base.clone() }).unwrap();
        let now = 1_000 + 35 * 60_000;
        assert_eq!(take_due(&db, now).unwrap().len(), 2);
        assert!(take_due(&db, now).unwrap().is_empty());
        let all = list(&db, "w").unwrap();
        let repeating = all.iter().find(|s| s.title == "t").unwrap();
        assert_eq!(repeating.next_run, 1_000 + 40 * 60_000);
        assert!(!all.iter().find(|s| s.title == "once").unwrap().enabled);
        assert!(add(&db, &Schedule { every_minutes: Some(1), ..base }).is_err());
    }
}

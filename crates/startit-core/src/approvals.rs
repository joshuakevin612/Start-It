//! Approval checkpoints: an agent asks, only the user decides.
use crate::db::{now_ms, Db};
use crate::{Error, Result};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::Serialize;

/// An approval for a push is good for this long, and for one use.
const VALID_MS: i64 = 15 * 60_000;

#[derive(Debug, Clone, Serialize)]
pub struct Approval {
    pub id: i64,
    pub at: i64,
    pub requester: String,
    pub action: String,
    pub detail: String,
    /// "pending", "approved", "rejected" or "used".
    pub status: String,
}

fn row(r: &rusqlite::Row) -> rusqlite::Result<Approval> {
    Ok(Approval {
        id: r.get(0)?,
        at: r.get(1)?,
        requester: r.get(2)?,
        action: r.get(3)?,
        detail: r.get(4)?,
        status: r.get(5)?,
    })
}

pub fn request(db: &Db, workspace_id: &str, requester: &str, action: &str, detail: &str) -> Result<i64> {
    if action.trim().is_empty() {
        return Err(Error::Invalid("say what you want to do".into()));
    }
    let conn = db.conn();
    conn.execute(
        "INSERT INTO approvals(workspace_id,at,requester,action,detail,status) VALUES(?1,?2,?3,?4,?5,'pending')",
        params![workspace_id, now_ms(), requester, action.trim(), crate::gatekeeper::redact(detail)],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn list(db: &Db, workspace_id: &str) -> Result<Vec<Approval>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT id,at,requester,action,detail,status FROM approvals WHERE workspace_id=?1
         ORDER BY status<>'pending', id DESC LIMIT 100",
    )?;
    let rows = stmt.query_map([workspace_id], row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn get(db: &Db, id: i64) -> Result<Approval> {
    db.conn()
        .query_row("SELECT id,at,requester,action,detail,status FROM approvals WHERE id=?1", [id], row)
        .optional()?
        .ok_or_else(|| Error::Invalid("no such approval request".into()))
}

/// The user's decision. Only a pending request can be decided.
pub fn decide(db: &Db, id: i64, approve: bool) -> Result<()> {
    let changed = db.conn().execute(
        "UPDATE approvals SET status=?2, decided_at=?3 WHERE id=?1 AND status='pending'",
        params![id, if approve { "approved" } else { "rejected" }, now_ms()],
    )?;
    if changed == 0 {
        return Err(Error::Invalid("that request was already decided".into()));
    }
    Ok(())
}

/// Spend a recent approval of `action` for this requester. True if there was one.
pub fn consume(db: &Db, workspace_id: &str, requester: &str, action: &str) -> Result<bool> {
    let mut conn = db.conn();
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let changed = tx.execute(
        "UPDATE approvals SET status='used' WHERE id=(
           SELECT id FROM approvals WHERE workspace_id=?1 AND requester=?2 AND action=?3
           AND status='approved' AND decided_at>?4 ORDER BY id LIMIT 1)",
        params![workspace_id, requester, action, now_ms() - VALID_MS],
    )?;
    tx.commit()?;
    Ok(changed == 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approval_is_single_use_and_decided_once() {
        let db = Db::open_in_memory().unwrap();
        let id = request(&db, "w", "maker-1", "git push", "main").unwrap();
        assert!(!consume(&db, "w", "maker-1", "git push").unwrap());
        decide(&db, id, true).unwrap();
        assert!(decide(&db, id, false).is_err());
        assert!(!consume(&db, "w", "maker-2", "git push").unwrap());
        assert!(consume(&db, "w", "maker-1", "git push").unwrap());
        assert!(!consume(&db, "w", "maker-1", "git push").unwrap());
    }
}

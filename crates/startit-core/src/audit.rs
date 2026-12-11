//! Append-only execution record with a hash chain. Never record file contents, prompts or keys.
use crate::db::{now_ms, Db};
use crate::gate::Actor;
use crate::Result;
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Serialize)]
pub struct AuditEvent {
    pub id: i64,
    pub at: i64,
    pub actor: String,
    pub action: String,
    pub target: String,
    pub outcome: String,
}

fn digest(prev: &str, at: i64, actor: &str, action: &str, target: &str, outcome: &str) -> String {
    let mut h = Sha256::new();
    for part in [prev, &at.to_string(), actor, action, target, outcome] {
        h.update((part.len() as u64).to_le_bytes());
        h.update(part.as_bytes());
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

pub fn record(db: &Db, actor: &Actor, action: &str, target: &str, outcome: &str) -> Result<()> {
    let mut guard = db.conn();
    // Immediate, so startit-cli in another process cannot fork the chain between read and insert.
    let conn = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let prev: String = conn
        .query_row("SELECT hash FROM audit_events ORDER BY id DESC LIMIT 1", [], |r| r.get(0))
        .optional()?
        .unwrap_or_default();
    let at = now_ms();
    let actor = actor.label();
    let hash = digest(&prev, at, &actor, action, target, outcome);
    conn.execute(
        "INSERT INTO audit_events(at,actor,action,target,outcome,prev_hash,hash)
         VALUES(?1,?2,?3,?4,?5,?6,?7)",
        params![at, actor, action, target, outcome, prev, hash],
    )?;
    conn.commit()?;
    Ok(())
}

/// Record how a fallible operation went, then pass its result through.
pub fn logged<T>(db: &Db, actor: &Actor, action: &str, target: &str, result: Result<T>) -> Result<T> {
    let outcome = match &result {
        Ok(_) => "ok".to_string(),
        Err(e) => format!("failed: {e}"),
    };
    record(db, actor, action, target, &outcome)?;
    result
}

pub fn recent(db: &Db, limit: u32) -> Result<Vec<AuditEvent>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT id,at,actor,action,target,outcome FROM audit_events ORDER BY id DESC LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit], |r| {
        Ok(AuditEvent {
            id: r.get(0)?,
            at: r.get(1)?,
            actor: r.get(2)?,
            action: r.get(3)?,
            target: r.get(4)?,
            outcome: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// True when no row has been altered or removed from the middle of the log.
pub fn verify(db: &Db) -> Result<bool> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT at,actor,action,target,outcome,prev_hash,hash FROM audit_events ORDER BY id",
    )?;
    let mut rows = stmt.query([])?;
    let mut last = String::new();
    while let Some(r) = rows.next()? {
        let (at, actor, action, target, outcome, prev, hash): (
            i64, String, String, String, String, String, String,
        ) = (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?);
        if prev != last || hash != digest(&prev, at, &actor, &action, &target, &outcome) {
            return Ok(false);
        }
        last = hash;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn append_only_and_tamper_evident() {
        let db = Db::open_in_memory().unwrap();
        record(&db, &Actor::User, "file.write", "a.txt", "ok").unwrap();
        record(&db, &Actor::Assistant, "file.write", "b.txt", "ok").unwrap();
        assert!(verify(&db).unwrap());
        assert!(db.conn().execute("DELETE FROM audit_events", []).is_err());
        assert!(db.conn().execute("UPDATE audit_events SET target='x'", []).is_err());
        db.conn()
            .execute_batch("DROP TRIGGER audit_no_update; UPDATE audit_events SET target='x' WHERE id=1;")
            .unwrap();
        assert!(!verify(&db).unwrap());
    }
}

//! Relay: the message bus agents and the user share. Text is redacted before it is stored.
use crate::db::{now_ms, Db};
use crate::{Error, Result};
use rusqlite::params;
use serde::Serialize;

/// Recipient meaning every agent.
pub const EVERYONE: &str = "all";
const MAX_BODY: usize = 8_000;

#[derive(Debug, Clone, Serialize)]
pub struct Message {
    pub id: i64,
    pub at: i64,
    pub sender: String,
    pub recipient: String,
    pub body: String,
}

pub fn send(db: &Db, workspace_id: &str, sender: &str, recipient: &str, body: &str) -> Result<i64> {
    let body = body.trim();
    if body.is_empty() || recipient.trim().is_empty() {
        return Err(Error::Invalid("a message needs a recipient and text".into()));
    }
    let body: String = crate::gatekeeper::redact(body).chars().take(MAX_BODY).collect();
    let conn = db.conn();
    conn.execute(
        "INSERT INTO relay_messages(workspace_id,at,sender,recipient,body) VALUES(?1,?2,?3,?4,?5)",
        params![workspace_id, now_ms(), sender, recipient.trim(), body],
    )?;
    Ok(conn.last_insert_rowid())
}

fn query(db: &Db, sql: &str, args: impl rusqlite::Params) -> Result<Vec<Message>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(args, |r| {
        Ok(Message { id: r.get(0)?, at: r.get(1)?, sender: r.get(2)?, recipient: r.get(3)?, body: r.get(4)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The latest messages, oldest first.
pub fn recent(db: &Db, workspace_id: &str, limit: u32) -> Result<Vec<Message>> {
    let mut all = query(
        db,
        "SELECT id,at,sender,recipient,body FROM relay_messages WHERE workspace_id=?1 ORDER BY id DESC LIMIT ?2",
        params![workspace_id, limit],
    )?;
    all.reverse();
    Ok(all)
}

/// Messages for `agent` it has not read yet; they are marked read.
pub fn inbox(db: &Db, workspace_id: &str, agent: &str) -> Result<Vec<Message>> {
    let key = format!("relay.read.{workspace_id}.{agent}");
    let seen: i64 = db.setting(&key)?.and_then(|v| v.parse().ok()).unwrap_or(0);
    let unread = query(
        db,
        "SELECT id,at,sender,recipient,body FROM relay_messages
         WHERE workspace_id=?1 AND id>?2 AND sender<>?3 AND (recipient=?3 OR recipient=?4) ORDER BY id",
        params![workspace_id, seen, agent, EVERYONE],
    )?;
    if let Some(last) = unread.last() {
        db.set_setting(&key, &last.id.to_string())?;
    }
    Ok(unread)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delivers_once_to_the_right_agent() {
        let db = Db::open_in_memory().unwrap();
        send(&db, "w", "lead", "maker-1", "do the thing").unwrap();
        send(&db, "w", "lead", EVERYONE, "heads up").unwrap();
        send(&db, "w", "maker-1", EVERYONE, "mine").unwrap();
        assert_eq!(inbox(&db, "w", "maker-1").unwrap().len(), 2);
        assert!(inbox(&db, "w", "maker-1").unwrap().is_empty());
        assert_eq!(inbox(&db, "w", "critic").unwrap().len(), 2);
        assert_eq!(recent(&db, "w", 10).unwrap().len(), 3);
    }
}

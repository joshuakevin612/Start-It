//! Claims: path leases that stop two agents editing the same files. A claim on a
//! folder covers everything inside it.
use crate::db::{now_ms, Db};
use crate::{Error, Result};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::Serialize;
use std::path::Path;

pub const DEFAULT_TTL_MINUTES: i64 = 120;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Claim {
    pub id: i64,
    pub path: String,
    pub owner: String,
    pub expires_at: i64,
}

/// Workspace-relative, forward slashes. Rejects anything outside the workspace.
pub fn normalize(root: &Path, path: &str) -> Result<String> {
    let full = crate::paths::resolve_for_change(root, path)?;
    let root = dunce::canonicalize(root)?;
    let rel = full.strip_prefix(&root).map_err(|_| Error::Path(path.into()))?;
    Ok(rel.to_string_lossy().replace('\\', "/"))
}

fn overlaps(a: &str, b: &str) -> bool {
    // Windows and macOS treat case variants as the same file.
    let (a, b) = (a.to_lowercase(), b.to_lowercase());
    a == b || a.starts_with(&format!("{b}/")) || b.starts_with(&format!("{a}/"))
}

fn live(conn: &Connection, workspace_id: &str) -> Result<Vec<Claim>> {
    let mut stmt = conn.prepare(
        "SELECT id,path,owner,expires_at FROM claims WHERE workspace_id=?1 AND expires_at>?2 ORDER BY path",
    )?;
    let rows = stmt.query_map(params![workspace_id, now_ms()], |r| {
        Ok(Claim { id: r.get(0)?, path: r.get(1)?, owner: r.get(2)?, expires_at: r.get(3)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn list(db: &Db, workspace_id: &str) -> Result<Vec<Claim>> {
    live(&db.conn(), workspace_id)
}

/// Claim every path or none of them. Claiming your own path again renews it.
pub fn acquire(db: &Db, workspace_id: &str, owner: &str, paths: &[String], ttl_minutes: i64) -> Result<()> {
    if paths.is_empty() {
        return Err(Error::Invalid("no paths to claim".into()));
    }
    let mut conn = db.conn();
    // Immediate, so agents in other processes cannot claim between the check and the insert.
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let held = live(&tx, workspace_id)?;
    let conflicts: Vec<String> = paths
        .iter()
        .flat_map(|p| held.iter().filter(|c| c.owner != owner && overlaps(p, &c.path)))
        .map(|c| format!("{} is claimed by {}", c.path, c.owner))
        .collect();
    if !conflicts.is_empty() {
        return Err(Error::Denied(conflicts.join("; ")));
    }
    let expires = now_ms() + ttl_minutes.clamp(1, 24 * 60) * 60_000;
    for path in paths {
        tx.execute(
            "DELETE FROM claims WHERE workspace_id=?1 AND owner=?2 AND lower(path)=lower(?3)",
            params![workspace_id, owner, path],
        )?;
        tx.execute(
            "INSERT INTO claims(workspace_id,path,owner,expires_at) VALUES(?1,?2,?3,?4)",
            params![workspace_id, path, owner, expires],
        )?;
    }
    tx.execute("DELETE FROM claims WHERE expires_at<=?1", [now_ms()])?;
    tx.commit()?;
    Ok(())
}

/// Keep an active agent's claims from expiring in the middle of long work.
pub fn renew(db: &Db, workspace_id: &str, owner: &str) -> Result<()> {
    db.conn().execute(
        "UPDATE claims SET expires_at=?3 WHERE workspace_id=?1 AND owner=?2 AND expires_at>?4 AND expires_at<?3",
        params![workspace_id, owner, now_ms() + DEFAULT_TTL_MINUTES * 60_000, now_ms()],
    )?;
    Ok(())
}

/// Release the owner's claims; an empty `paths` releases all of them.
pub fn release(db: &Db, workspace_id: &str, owner: &str, paths: &[String]) -> Result<usize> {
    let conn = db.conn();
    if paths.is_empty() {
        return Ok(conn.execute(
            "DELETE FROM claims WHERE workspace_id=?1 AND owner=?2",
            params![workspace_id, owner],
        )?);
    }
    let mut removed = 0;
    for path in paths {
        removed += conn.execute(
            "DELETE FROM claims WHERE workspace_id=?1 AND owner=?2 AND lower(path)=lower(?3)",
            params![workspace_id, owner, path],
        )?;
    }
    Ok(removed)
}

/// The claims by someone other than `owner` that cover any of `paths`.
pub fn blocking(db: &Db, workspace_id: &str, owner: &str, paths: &[String]) -> Result<Vec<Claim>> {
    Ok(list(db, workspace_id)?
        .into_iter()
        .filter(|c| c.owner != owner && paths.iter().any(|p| overlaps(p, &c.path)))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(path: &str) -> Vec<String> {
        vec![path.to_string()]
    }

    #[test]
    fn folders_cover_files_and_conflicts_take_nothing() {
        let db = Db::open_in_memory().unwrap();
        acquire(&db, "w", "maker-1", &one("src/ui"), 10).unwrap();
        let both = vec!["README.md".to_string(), "SRC/ui/App.tsx".to_string()];
        assert!(acquire(&db, "w", "maker-2", &both, 10).is_err());
        assert_eq!(list(&db, "w").unwrap().len(), 1, "no partial claim");
        acquire(&db, "w", "maker-2", &one("src/ui-kit"), 10).unwrap();
        acquire(&db, "w", "maker-1", &one("src/ui"), 10).unwrap();
        assert_eq!(list(&db, "w").unwrap().len(), 2, "renewed, not duplicated");
        assert_eq!(blocking(&db, "w", "maker-2", &one("src/ui/a.ts")).unwrap().len(), 1);
        assert_eq!(release(&db, "w", "maker-1", &[]).unwrap(), 1);
        acquire(&db, "w", "maker-2", &one("src/ui/App.tsx"), 10).unwrap();
    }

    #[test]
    fn expired_claims_do_not_block() {
        let db = Db::open_in_memory().unwrap();
        acquire(&db, "w", "a", &one("f"), 10).unwrap();
        db.conn().execute("UPDATE claims SET expires_at=0", []).unwrap();
        acquire(&db, "w", "b", &one("f"), 10).unwrap();
    }

    #[test]
    fn paths_stay_in_the_workspace() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(normalize(dir.path(), "src\\a.rs").unwrap(), "src/a.rs");
        assert!(normalize(dir.path(), "../x").is_err());
        assert!(normalize(dir.path(), ".git/config").is_err());
    }
}

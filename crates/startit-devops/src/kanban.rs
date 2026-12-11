//! Kanban board over the Squad `tasks` table, so the user and the agents share one list.
//! Agent work keeps the verified-completion state machine: the user cannot push it to done.
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use startit_core::audit::{self, AuditEvent};
use startit_core::db::{now_ms, Db};
use startit_core::gate::Actor;
use startit_core::{git, squad, Error, Result};
use std::path::Path;

pub const USER: &str = "user";
pub const COLUMNS: [&str; 5] = ["todo", "doing", "verifying", "review", "done"];
/// Columns the owner may move their own tasks between.
const OWN_COLUMNS: [&str; 3] = ["todo", "doing", "done"];

#[derive(Debug, Clone, Serialize)]
pub struct Card {
    pub id: i64,
    pub title: String,
    pub detail: String,
    /// "user", an agent name, or empty for "any agent".
    pub assignee: String,
    pub status: String,
    /// 1 high, 2 normal, 3 low.
    pub priority: i64,
    pub paths: Vec<String>,
    pub depends_on: Vec<i64>,
    /// Dependencies that are not done yet.
    pub blocked_by: Vec<i64>,
    pub summary: String,
    pub note: String,
    pub created_at: i64,
    pub updated_at: i64,
    /// Columns this card may be moved to by the user, enforced again by `move_card`.
    pub moves: Vec<String>,
    pub editable: bool,
    /// The user may approve or send back (the task waits for its Critic).
    pub reviewable: bool,
}

#[derive(Debug, Deserialize)]
pub struct NewCard {
    pub title: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub assignee: String,
    pub priority: i64,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub depends_on: Vec<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CardEdit {
    pub title: String,
    pub detail: String,
    pub assignee: String,
    pub priority: i64,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Metrics {
    pub counts: Vec<(String, i64)>,
    pub done_last_7_days: i64,
    /// Median created-to-done time over tasks that recorded their creation time.
    pub median_cycle_ms: Option<i64>,
    pub cycle_samples: i64,
}

#[derive(Debug, Serialize)]
pub struct Board {
    pub cards: Vec<Card>,
    pub metrics: Metrics,
    pub activity: Vec<AuditEvent>,
    pub commits: Vec<git::Commit>,
    pub verify_command: String,
}

fn is_own(assignee: &str) -> bool {
    assignee == USER
}

fn moves_for(status: &str, assignee: &str, blocked: bool) -> Vec<String> {
    if !is_own(assignee) || !OWN_COLUMNS.contains(&status) || blocked {
        return Vec::new();
    }
    OWN_COLUMNS.iter().filter(|c| **c != status).map(|c| c.to_string()).collect()
}

fn cards(conn: &Connection, workspace_id: &str) -> Result<Vec<Card>> {
    let mut stmt = conn.prepare(
        "SELECT id,title,detail,assignee,status,depends_on,paths,summary,note,priority,created_at,updated_at
         FROM tasks WHERE workspace_id=?1 ORDER BY priority, id",
    )?;
    let rows = stmt.query_map([workspace_id], |r| {
        let list = |i: usize| -> rusqlite::Result<String> { r.get(i) };
        Ok(Card {
            id: r.get(0)?,
            title: r.get(1)?,
            detail: r.get(2)?,
            assignee: r.get(3)?,
            status: r.get(4)?,
            depends_on: serde_json::from_str(&list(5)?).unwrap_or_default(),
            paths: serde_json::from_str(&list(6)?).unwrap_or_default(),
            summary: r.get(7)?,
            note: r.get(8)?,
            priority: r.get(9)?,
            created_at: r.get(10)?,
            updated_at: r.get(11)?,
            blocked_by: Vec::new(),
            moves: Vec::new(),
            editable: false,
            reviewable: false,
        })
    })?;
    let mut all: Vec<Card> = rows.collect::<rusqlite::Result<_>>()?;
    let done: Vec<i64> = all.iter().filter(|c| c.status == "done").map(|c| c.id).collect();
    let exists: Vec<i64> = all.iter().map(|c| c.id).collect();
    for c in &mut all {
        // A dependency that was deleted no longer blocks anything.
        c.blocked_by = c.depends_on.iter().copied().filter(|d| exists.contains(d) && !done.contains(d)).collect();
        c.moves = moves_for(&c.status, &c.assignee, !c.blocked_by.is_empty());
        c.editable = c.status == "todo";
        c.reviewable = c.status == "review";
    }
    Ok(all)
}

pub fn list(db: &Db, workspace_id: &str) -> Result<Vec<Card>> {
    cards(&db.conn(), workspace_id)
}

fn card(db: &Db, workspace_id: &str, id: i64) -> Result<Card> {
    list(db, workspace_id)?
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| Error::Invalid(format!("there is no task #{id}")))
}

fn check_priority(priority: i64) -> Result<()> {
    if (1..=3).contains(&priority) {
        Ok(())
    } else {
        Err(Error::Invalid("priority is 1 (high), 2 (normal) or 3 (low)".into()))
    }
}

fn check_assignee(assignee: &str) -> Result<String> {
    let a = assignee.trim();
    let valid = a.len() <= 32 && a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !valid {
        return Err(Error::Invalid("an assignee is \"user\" or an agent name of letters, numbers, - or _".into()));
    }
    Ok(a.to_string())
}

/// Create a task through Squad's own `add`, then set its priority.
pub fn create(db: &Db, workspace_id: &str, root: &Path, new: NewCard) -> Result<i64> {
    check_priority(new.priority)?;
    let assignee = check_assignee(&new.assignee)?;
    let id = squad::add(
        db,
        workspace_id,
        root,
        squad::NewTask { title: new.title, detail: new.detail, assignee, depends_on: new.depends_on, paths: new.paths },
    )?;
    db.conn().execute("UPDATE tasks SET priority=?2 WHERE id=?1", params![id, new.priority])?;
    Ok(id)
}

/// Title, detail, assignee and priority can change only before work starts.
pub fn edit(db: &Db, workspace_id: &str, id: i64, change: CardEdit) -> Result<()> {
    check_priority(change.priority)?;
    let assignee = check_assignee(&change.assignee)?;
    if change.title.trim().is_empty() {
        return Err(Error::Invalid("a task needs a title".into()));
    }
    let current = card(db, workspace_id, id)?;
    if current.status != "todo" {
        return Err(Error::Denied(format!("task #{id} has started; only tasks in todo can be edited")));
    }
    let changed = db.conn().execute(
        "UPDATE tasks SET title=?3,detail=?4,assignee=?5,priority=?6,updated_at=?7
         WHERE id=?1 AND workspace_id=?2 AND status='todo'",
        params![
            id,
            workspace_id,
            startit_core::gatekeeper::redact(change.title.trim()),
            startit_core::gatekeeper::redact(&change.detail),
            assignee,
            change.priority,
            now_ms()
        ],
    )?;
    if changed == 0 {
        return Err(Error::Invalid(format!("task #{id} started while you were editing it")));
    }
    Ok(())
}

/// The owner moves their own tasks. Anything an agent works on is verified by the app instead.
pub fn move_card(db: &Db, workspace_id: &str, id: i64, to: &str) -> Result<()> {
    if !COLUMNS.contains(&to) {
        return Err(Error::Invalid(format!("there is no column \"{to}\"")));
    }
    let c = card(db, workspace_id, id)?;
    if !is_own(&c.assignee) {
        return Err(Error::Denied(format!(
            "task #{id} is assigned to {}; agent work reaches done only through tests and review",
            if c.assignee.is_empty() { "any agent" } else { &c.assignee }
        )));
    }
    if !OWN_COLUMNS.contains(&to) {
        return Err(Error::Denied(format!("your own tasks move between todo, doing and done, not {to}")));
    }
    if !c.blocked_by.is_empty() {
        return Err(Error::Invalid(format!("task #{id} waits for {:?}", c.blocked_by)));
    }
    let changed = db.conn().execute(
        "UPDATE tasks SET status=?3,updated_at=?4 WHERE id=?1 AND workspace_id=?2 AND status=?5 AND assignee=?6",
        params![id, workspace_id, to, now_ms(), c.status, USER],
    )?;
    if changed == 0 {
        return Err(Error::Invalid(format!("task #{id} changed while you were moving it")));
    }
    Ok(())
}

pub fn median(values: &mut [i64]) -> Option<i64> {
    values.sort_unstable();
    let n = values.len();
    match n {
        0 => None,
        _ if n % 2 == 1 => Some(values[n / 2]),
        _ => Some((values[n / 2 - 1] + values[n / 2]) / 2),
    }
}

pub fn metrics(cards: &[Card], now: i64) -> Metrics {
    let counts = COLUMNS
        .iter()
        .map(|col| (col.to_string(), cards.iter().filter(|c| c.status == *col).count() as i64))
        .collect();
    let done: Vec<&Card> = cards.iter().filter(|c| c.status == "done").collect();
    let mut cycles: Vec<i64> = done
        .iter()
        .filter(|c| c.created_at > 0 && c.updated_at >= c.created_at)
        .map(|c| c.updated_at - c.created_at)
        .collect();
    Metrics {
        counts,
        done_last_7_days: done.iter().filter(|c| c.updated_at >= now - 7 * crate::DAY_MS).count() as i64,
        cycle_samples: cycles.len() as i64,
        median_cycle_ms: median(&mut cycles),
    }
}

fn activity(db: &Db) -> Result<Vec<AuditEvent>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT id,at,actor,action,target,outcome FROM audit_events
         WHERE action LIKE 'task.%' OR action LIKE 'kanban.%' ORDER BY id DESC LIMIT 25",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(AuditEvent { id: r.get(0)?, at: r.get(1)?, actor: r.get(2)?, action: r.get(3)?, target: r.get(4)?, outcome: r.get(5)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn board(db: &Db, workspace_id: &str, root: &Path) -> Result<Board> {
    let cards = list(db, workspace_id)?;
    Ok(Board {
        metrics: metrics(&cards, now_ms()),
        cards,
        activity: activity(db)?,
        // Not a repository, or no commits yet: the list is simply empty.
        commits: git::log(root, 12).unwrap_or_default(),
        verify_command: squad::verify_command(db, workspace_id)?.unwrap_or_default(),
    })
}

/// The board's changes by the owner, with the audit record that goes with them.
pub fn audited<T>(db: &Db, action: &str, target: &str, result: Result<T>) -> Result<T> {
    audit::logged(db, &Actor::User, action, target, result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new(title: &str, assignee: &str) -> NewCard {
        NewCard { title: title.into(), detail: String::new(), assignee: assignee.into(), priority: 2, paths: vec![], depends_on: vec![] }
    }

    fn setup() -> (Db, tempfile::TempDir) {
        (Db::open_in_memory().unwrap(), tempfile::tempdir().unwrap())
    }

    #[test]
    fn own_tasks_move_freely_agent_tasks_do_not() {
        let (db, dir) = setup();
        let mine = create(&db, "w", dir.path(), new("write docs", "user")).unwrap();
        let theirs = create(&db, "w", dir.path(), new("build it", "maker-1")).unwrap();
        let anyone = create(&db, "w", dir.path(), new("pool task", "")).unwrap();

        move_card(&db, "w", mine, "doing").unwrap();
        move_card(&db, "w", mine, "done").unwrap();
        move_card(&db, "w", mine, "todo").unwrap();
        assert!(move_card(&db, "w", mine, "review").is_err());
        assert!(move_card(&db, "w", mine, "verifying").is_err());
        assert!(move_card(&db, "w", mine, "nowhere").is_err());
        for id in [theirs, anyone] {
            for col in COLUMNS {
                assert!(matches!(move_card(&db, "w", id, col), Err(Error::Denied(_))), "{col}");
            }
        }
        let board = list(&db, "w").unwrap();
        assert!(board.iter().find(|c| c.id == theirs).unwrap().moves.is_empty());
        assert_eq!(board.iter().find(|c| c.id == mine).unwrap().moves, ["doing", "done"]);
    }

    #[test]
    fn review_state_belongs_to_the_state_machine() {
        let (db, dir) = setup();
        let id = create(&db, "w", dir.path(), new("agent work", "maker-1")).unwrap();
        db.conn().execute("UPDATE tasks SET status='review'", []).unwrap();
        let c = card(&db, "w", id).unwrap();
        assert!(c.reviewable && !c.editable && c.moves.is_empty());
        assert!(edit(&db, "w", id, CardEdit { title: "x".into(), detail: String::new(), assignee: "user".into(), priority: 1 }).is_err());
        squad::review(&db, "w", id, USER, true, "").unwrap();
        assert_eq!(card(&db, "w", id).unwrap().status, "done");
    }

    #[test]
    fn edit_only_while_todo_and_validates() {
        let (db, dir) = setup();
        let id = create(&db, "w", dir.path(), new("a", "")).unwrap();
        let change = |title: &str, priority| CardEdit { title: title.into(), detail: "d".into(), assignee: "user".into(), priority };
        edit(&db, "w", id, change("b", 1)).unwrap();
        let c = card(&db, "w", id).unwrap();
        assert_eq!((c.title.as_str(), c.assignee.as_str(), c.priority), ("b", "user", 1));
        assert!(edit(&db, "w", id, change(" ", 1)).is_err());
        assert!(edit(&db, "w", id, change("b", 4)).is_err());
        assert!(create(&db, "w", dir.path(), NewCard { priority: 0, ..new("x", "") }).is_err());
        assert!(create(&db, "w", dir.path(), new("x", "bad name!")).is_err());
        move_card(&db, "w", id, "doing").unwrap();
        assert!(edit(&db, "w", id, change("c", 2)).is_err());
    }

    #[test]
    fn dependencies_block_moves() {
        let (db, dir) = setup();
        let a = create(&db, "w", dir.path(), new("first", "user")).unwrap();
        let b = create(&db, "w", dir.path(), NewCard { depends_on: vec![a], ..new("second", "user") }).unwrap();
        assert_eq!(card(&db, "w", b).unwrap().blocked_by, [a]);
        assert!(move_card(&db, "w", b, "doing").is_err());
        move_card(&db, "w", a, "done").unwrap();
        move_card(&db, "w", b, "doing").unwrap();
        assert!(create(&db, "w", dir.path(), NewCard { depends_on: vec![99], ..new("x", "") }).is_err());
    }

    #[test]
    fn metrics_use_real_rows_only() {
        let (db, dir) = setup();
        assert_eq!(metrics(&[], 0).median_cycle_ms, None);
        let a = create(&db, "w", dir.path(), new("a", "user")).unwrap();
        let b = create(&db, "w", dir.path(), new("b", "user")).unwrap();
        let old = create(&db, "w", dir.path(), new("old", "user")).unwrap();
        let now = now_ms();
        let set = |id: i64, created: i64, updated: i64| {
            db.conn()
                .execute("UPDATE tasks SET status='done', created_at=?2, updated_at=?3 WHERE id=?1", params![id, created, updated])
                .unwrap();
        };
        set(a, now - 10_000, now - 4_000); // 6 s
        set(b, now - 20_000, now - 4_000); // 16 s
        set(old, 0, now - 30 * crate::DAY_MS); // no creation time: counted as done, not in the median
        let m = metrics(&list(&db, "w").unwrap(), now);
        assert_eq!(m.done_last_7_days, 2);
        assert_eq!((m.cycle_samples, m.median_cycle_ms), (2, Some(11_000)));
        assert_eq!(m.counts[4], ("done".to_string(), 3));
        assert_eq!(median(&mut [5, 1, 3]), Some(3));
    }

    #[test]
    fn board_has_activity_and_commits() {
        let (db, dir) = setup();
        let id = create(&db, "w", dir.path(), new("a", "user")).unwrap();
        audited(&db, "kanban.create", &format!("#{id}"), Ok(())).unwrap();
        let b = board(&db, "w", dir.path()).unwrap();
        assert_eq!(b.activity[0].action, "kanban.create");
        assert!(b.commits.is_empty());
        assert_eq!(b.cards.len(), 1);
    }
}

//! SQLite is the local source of truth. API keys are never stored here.
use crate::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

const MIGRATIONS: &[&str] = &[r#"
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, opened_at INTEGER NOT NULL);
CREATE TABLE providers (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, base_url TEXT NOT NULL,
  model TEXT NOT NULL, priority INTEGER NOT NULL, enabled INTEGER NOT NULL,
  input_price REAL, output_price REAL);
CREATE TABLE model_calls (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, provider_id TEXT NOT NULL, model TEXT NOT NULL,
  latency_ms INTEGER NOT NULL, input_tokens INTEGER, output_tokens INTEGER,
  cost_estimate REAL, error TEXT);
CREATE TABLE messages (
  id INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, at INTEGER NOT NULL,
  role TEXT NOT NULL, content TEXT NOT NULL, model TEXT);
CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
  target TEXT NOT NULL, outcome TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_events
  BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_events
  BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
"#,
    // The file a reply was about, when its whole content was sent.
    "ALTER TABLE messages ADD COLUMN context_path TEXT;",
    r#"
CREATE UNIQUE INDEX audit_chain ON audit_events(prev_hash);
CREATE TABLE claims (
  id INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, path TEXT NOT NULL, owner TEXT NOT NULL,
  expires_at INTEGER NOT NULL);
CREATE TABLE relay_messages (
  id INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, at INTEGER NOT NULL, sender TEXT NOT NULL,
  recipient TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL,
  assignee TEXT NOT NULL, status TEXT NOT NULL, depends_on TEXT NOT NULL, paths TEXT NOT NULL,
  summary TEXT NOT NULL, note TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE verifications (
  id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL, at INTEGER NOT NULL, command TEXT NOT NULL,
  exit_code INTEGER, passed INTEGER NOT NULL, output TEXT NOT NULL);
CREATE TABLE schedules (
  id INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, title TEXT NOT NULL, spec TEXT NOT NULL,
  squad INTEGER NOT NULL, prompt TEXT NOT NULL, next_run INTEGER NOT NULL, every_minutes INTEGER,
  enabled INTEGER NOT NULL, last_run INTEGER, last_result TEXT NOT NULL);
CREATE TABLE approvals (
  id INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, at INTEGER NOT NULL, requester TEXT NOT NULL,
  action TEXT NOT NULL, detail TEXT NOT NULL, status TEXT NOT NULL, decided_at INTEGER);
"#,
    // Phase 3 (developer operations) and Phase 4 (Launchpad core).
    r#"
ALTER TABLE tasks ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN priority INTEGER NOT NULL DEFAULT 2;
CREATE TABLE test_runs (
  id INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, at INTEGER NOT NULL, trigger TEXT NOT NULL,
  command TEXT NOT NULL, head TEXT NOT NULL, exit_code INTEGER, passed INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL, output TEXT NOT NULL);
CREATE TABLE reviews (
  id INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, at INTEGER NOT NULL, scope TEXT NOT NULL,
  head TEXT NOT NULL, model TEXT NOT NULL, summary TEXT NOT NULL, findings TEXT NOT NULL);
CREATE TABLE shiplog_posts (
  id INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, created_at INTEGER NOT NULL,
  commits TEXT NOT NULL, channel TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL,
  scheduled_at INTEGER, published_at INTEGER, external_id TEXT, external_url TEXT,
  error TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '');
CREATE TABLE deployments (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, project_name TEXT NOT NULL, url TEXT,
  state TEXT NOT NULL, target TEXT, created_at INTEGER NOT NULL, source TEXT NOT NULL,
  workspace_id TEXT, venture_id TEXT, checked_at INTEGER NOT NULL);
CREATE TABLE ventures (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, workspace_id TEXT, created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL);
CREATE TABLE brief_versions (
  id INTEGER PRIMARY KEY, venture_id TEXT NOT NULL, version INTEGER NOT NULL, at INTEGER NOT NULL,
  brief TEXT NOT NULL, reason TEXT NOT NULL, UNIQUE(venture_id, version));
CREATE TABLE spark_turns (
  id INTEGER PRIMARY KEY, venture_id TEXT NOT NULL, at INTEGER NOT NULL, topic TEXT NOT NULL,
  question TEXT NOT NULL, suggestion TEXT NOT NULL, answer TEXT, decision TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '');
CREATE TABLE war_room_reports (
  id INTEGER PRIMARY KEY, venture_id TEXT NOT NULL, at INTEGER NOT NULL,
  brief_version INTEGER NOT NULL, skeptic TEXT NOT NULL, champion TEXT NOT NULL,
  operator TEXT NOT NULL, synthesis TEXT NOT NULL, liftoff_score INTEGER NOT NULL,
  models TEXT NOT NULL);
CREATE TABLE cofounder_messages (
  id INTEGER PRIMARY KEY, venture_id TEXT NOT NULL, at INTEGER NOT NULL, role TEXT NOT NULL,
  content TEXT NOT NULL, model TEXT);
CREATE TABLE design_profiles (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, sources TEXT NOT NULL, tokens TEXT NOT NULL,
  notes TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE landing_pages (
  id INTEGER PRIMARY KEY, venture_id TEXT NOT NULL, brief_version INTEGER NOT NULL,
  design_profile_id INTEGER, slug TEXT NOT NULL, content TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, vercel_project TEXT,
  live_url TEXT, deployed_at INTEGER);
CREATE TABLE landing_revisions (
  id INTEGER PRIMARY KEY, page_id INTEGER NOT NULL, at INTEGER NOT NULL, content TEXT NOT NULL,
  instruction TEXT NOT NULL);
CREATE TABLE leads (
  id INTEGER PRIMARY KEY, venture_id TEXT NOT NULL, source TEXT NOT NULL, email TEXT NOT NULL,
  name TEXT NOT NULL, message TEXT NOT NULL, captured_at INTEGER NOT NULL,
  external_id TEXT UNIQUE, raw TEXT NOT NULL);
"#,
    // CRM: pipeline stage, tags and an activity history per lead.
    "ALTER TABLE leads ADD COLUMN stage TEXT NOT NULL DEFAULT 'new';
     ALTER TABLE leads ADD COLUMN tags TEXT NOT NULL DEFAULT '';
     CREATE TABLE lead_events (
       id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL, at INTEGER NOT NULL,
       kind TEXT NOT NULL, text TEXT NOT NULL);
     CREATE INDEX lead_events_lead ON lead_events(lead_id);",
    // Sign-up files already dealt with (deleted or merged), so a later sync does not bring them back.
    "CREATE TABLE handled_signups (external_id TEXT PRIMARY KEY, venture_id TEXT NOT NULL);",
    // Testimonials: only 'approved' ones are ever put on the published page.
    "CREATE TABLE testimonials (
       id INTEGER PRIMARY KEY, venture_id TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL,
       quote TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL, created_at INTEGER NOT NULL,
       external_id TEXT UNIQUE);",
    // Prospector: the ideal customer description per venture, and the real companies found for it.
    // Contact details are only ever copied from a page the app opened itself.
    "CREATE TABLE prospect_icp (venture_id TEXT PRIMARY KEY, icp TEXT NOT NULL, updated_at INTEGER NOT NULL);
     CREATE TABLE prospects (
       id INTEGER PRIMARY KEY, venture_id TEXT NOT NULL, company TEXT NOT NULL, website TEXT NOT NULL,
       site_key TEXT NOT NULL, why_fit TEXT NOT NULL, source_url TEXT NOT NULL, evidence TEXT NOT NULL,
       source_check TEXT NOT NULL, contact_name TEXT NOT NULL, contact_role TEXT NOT NULL,
       name_on_page INTEGER NOT NULL, email TEXT, email_page TEXT, status TEXT NOT NULL,
       lead_id INTEGER, found_at INTEGER NOT NULL, UNIQUE(venture_id, site_key));",
    // Growth items: Raise Room documents, Signal drafts, Nightshift events and comment drafts.
    // Everything starts as a draft; nothing here is ever sent or posted by the app.
    "CREATE TABLE growth_items (
       id INTEGER PRIMARY KEY, venture_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
       status TEXT NOT NULL, source_url TEXT, source_check TEXT, created_at INTEGER NOT NULL);
     CREATE INDEX growth_items_venture ON growth_items(venture_id, kind);",
    // Follow-up reminder per person (ms since 1970, set by the owner).
    "ALTER TABLE leads ADD COLUMN follow_up INTEGER;",
    // What each AI request was for, in words the owner reads in Settings.
    "ALTER TABLE model_calls ADD COLUMN purpose TEXT NOT NULL DEFAULT '';",
];

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Workspace {
    pub id: String,
    pub root: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredMessage {
    pub role: String,
    pub content: String,
    pub model: Option<String>,
    pub context_path: Option<String>,
}

pub struct Db(Mutex<Connection>);

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        Self::init(Connection::open(path)?)
    }

    pub fn open_in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(mut conn: Connection) -> Result<Self> {
        conn.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
        )?;
        loop {
            let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let version = tx.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? as usize;
            // An older startit-cli must not write to a schema it does not know.
            if version > MIGRATIONS.len() {
                return Err(crate::Error::Invalid("this data was written by a newer StartIt".into()));
            }
            let Some(sql) = MIGRATIONS.get(version) else { break };
            tx.execute_batch(sql)?;
            tx.pragma_update(None, "user_version", (version + 1) as i64)?;
            tx.commit()?;
        }
        Ok(Self(Mutex::new(conn)))
    }

    pub fn conn(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn setting(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row("SELECT value FROM settings WHERE key=?1", [key], |r| r.get(0))
            .optional()?)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        self.conn().execute(
            "INSERT INTO settings(key,value) VALUES(?1,?2)
             ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    /// Register a folder as a workspace (or reuse its id) and mark it most recent.
    pub fn open_workspace(&self, root: &Path) -> Result<Workspace> {
        let root = dunce::canonicalize(root)?;
        if !root.is_dir() {
            return Err(crate::Error::Invalid("not a folder".into()));
        }
        let root = root.to_string_lossy().into_owned();
        self.conn().execute(
            "INSERT INTO workspaces(id,root,opened_at) VALUES(?1,?2,?3)
             ON CONFLICT(root) DO UPDATE SET opened_at=excluded.opened_at",
            params![uuid::Uuid::now_v7().to_string(), root, now_ms()],
        )?;
        let id = self.conn().query_row(
            "SELECT id FROM workspaces WHERE root=?1",
            [&root],
            |r| r.get(0),
        )?;
        Ok(Workspace { id, root })
    }

    /// The id of an already known workspace at this folder.
    pub fn workspace_id_for(&self, root: &Path) -> Result<Option<String>> {
        let root = dunce::canonicalize(root)?.to_string_lossy().into_owned();
        Ok(self
            .conn()
            .query_row("SELECT id FROM workspaces WHERE root=?1", [root], |r| r.get(0))
            .optional()?)
    }

    pub fn workspace(&self, id: &str) -> Result<Workspace> {
        self.conn()
            .query_row("SELECT id,root FROM workspaces WHERE id=?1", [id], |r| {
                Ok(Workspace { id: r.get(0)?, root: r.get(1)? })
            })
            .optional()?
            .ok_or_else(|| crate::Error::Invalid("unknown workspace".into()))
    }

    pub fn last_workspace(&self) -> Result<Option<Workspace>> {
        let found = self
            .conn()
            .query_row(
                "SELECT id,root FROM workspaces ORDER BY opened_at DESC, rowid DESC LIMIT 1",
                [],
                |r| Ok(Workspace { id: r.get(0)?, root: r.get(1)? }),
            )
            .optional()?;
        Ok(found.filter(|w| Path::new(&w.root).is_dir()))
    }

    pub fn add_message(&self, workspace_id: &str, m: &StoredMessage) -> Result<()> {
        self.conn().execute(
            "INSERT INTO messages(workspace_id,at,role,content,model,context_path) VALUES(?1,?2,?3,?4,?5,?6)",
            params![workspace_id, now_ms(), m.role, m.content, m.model, m.context_path],
        )?;
        Ok(())
    }

    pub fn messages(&self, workspace_id: &str) -> Result<Vec<StoredMessage>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT role,content,model,context_path FROM messages WHERE workspace_id=?1 ORDER BY id",
        )?;
        let rows = stmt.query_map([workspace_id], |r| {
            Ok(StoredMessage {
                role: r.get(0)?,
                content: r.get(1)?,
                model: r.get(2)?,
                context_path: r.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn clear_messages(&self, workspace_id: &str) -> Result<()> {
        self.conn()
            .execute("DELETE FROM messages WHERE workspace_id=?1", [workspace_id])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_once_and_persists() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.db");
        Db::open(&file).unwrap().set_setting("k", "v").unwrap();
        let db = Db::open(&file).unwrap();
        assert_eq!(db.setting("k").unwrap().as_deref(), Some("v"));
    }

    #[test]
    fn reopening_a_folder_keeps_its_id() {
        let db = Db::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let a = db.open_workspace(dir.path()).unwrap();
        let b = db.open_workspace(dir.path()).unwrap();
        assert_eq!(a.id, b.id);
        assert_eq!(db.last_workspace().unwrap().unwrap().id, a.id);
    }
}

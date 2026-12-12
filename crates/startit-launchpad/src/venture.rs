//! Venture memory: ventures, the founder brief with its version history, and staleness.
//! The brief is the single source of truth every other Launchpad feature reads.
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use startit_core::db::{now_ms, Db};
use startit_core::{Error, Result};

pub const FIELDS: [&str; 13] = [
    "name",
    "one_liner",
    "problem",
    "target_customer",
    "market",
    "solution",
    "differentiation",
    "revenue_model",
    "pricing",
    "competitors",
    "feasibility",
    "risks",
    "goals",
];

const FIELD_MAX: usize = 3000;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Brief {
    pub name: String,
    pub one_liner: String,
    pub problem: String,
    pub target_customer: String,
    pub market: String,
    pub solution: String,
    pub differentiation: String,
    pub revenue_model: String,
    pub pricing: String,
    pub competitors: String,
    pub feasibility: String,
    pub risks: String,
    pub goals: String,
    pub open_questions: Vec<String>,
}

impl Brief {
    pub fn get(&self, field: &str) -> &str {
        match field {
            "name" => &self.name,
            "one_liner" => &self.one_liner,
            "problem" => &self.problem,
            "target_customer" => &self.target_customer,
            "market" => &self.market,
            "solution" => &self.solution,
            "differentiation" => &self.differentiation,
            "revenue_model" => &self.revenue_model,
            "pricing" => &self.pricing,
            "competitors" => &self.competitors,
            "feasibility" => &self.feasibility,
            "risks" => &self.risks,
            "goals" => &self.goals,
            _ => "",
        }
    }

    fn slot(&mut self, field: &str) -> Option<&mut String> {
        Some(match field {
            "name" => &mut self.name,
            "one_liner" => &mut self.one_liner,
            "problem" => &mut self.problem,
            "target_customer" => &mut self.target_customer,
            "market" => &mut self.market,
            "solution" => &mut self.solution,
            "differentiation" => &mut self.differentiation,
            "revenue_model" => &mut self.revenue_model,
            "pricing" => &mut self.pricing,
            "competitors" => &mut self.competitors,
            "feasibility" => &mut self.feasibility,
            "risks" => &mut self.risks,
            "goals" => &mut self.goals,
            _ => return None,
        })
    }

    /// Read a brief out of a model reply, tolerating null, numbers, lists and a `brief` wrapper.
    pub fn from_model(v: &serde_json::Value) -> Result<Brief> {
        let v = match v.get("brief") {
            Some(inner) if inner.is_object() => inner,
            _ => v,
        };
        if !v.is_object() {
            return Err(Error::Model("the brief must be a JSON object".into()));
        }
        let mut brief = Brief::default();
        for field in FIELDS {
            let text = match v.get(field) {
                None | Some(serde_json::Value::Null) => String::new(),
                Some(serde_json::Value::String(s)) => s.clone(),
                Some(serde_json::Value::Number(n)) => n.to_string(),
                Some(serde_json::Value::Bool(b)) => b.to_string(),
                Some(serde_json::Value::Array(items)) => items
                    .iter()
                    .filter_map(|i| i.as_str().map(str::to_string))
                    .collect::<Vec<_>>()
                    .join("; "),
                Some(_) => return Err(Error::Model(format!("brief field {field} must be text"))),
            };
            if let Some(slot) = brief.slot(field) {
                *slot = text;
            }
        }
        if let Some(items) = v.get("open_questions").and_then(|q| q.as_array()) {
            brief.open_questions = items.iter().filter_map(|i| i.as_str().map(str::to_string)).collect();
        }
        Ok(brief.sanitized())
    }

    /// Trim, cap lengths, drop empty and repeated open questions.
    pub fn sanitized(mut self) -> Brief {
        for field in FIELDS {
            let cap = if field == "name" { 120 } else { FIELD_MAX };
            if let Some(slot) = self.slot(field) {
                *slot = crate::llm::clean(slot, cap);
            }
        }
        let mut seen = Vec::new();
        for q in self.open_questions.drain(..) {
            let q = crate::llm::clean(&q, 300);
            if !q.is_empty() && !seen.contains(&q) && seen.len() < 15 {
                seen.push(q);
            }
        }
        self.open_questions = seen;
        self
    }

    pub fn is_blank(&self) -> bool {
        FIELDS.iter().all(|f| self.get(f).trim().is_empty())
    }

    /// True when there is enough to build on (what the venture is, for whom or why).
    pub fn has_substance(&self) -> bool {
        ["one_liner", "problem", "solution"].iter().any(|f| !self.get(f).trim().is_empty())
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Venture {
    pub id: String,
    pub name: String,
    pub workspace_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct BriefVersion {
    pub version: i64,
    pub at: i64,
    pub reason: String,
    pub brief: Brief,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FieldChange {
    pub field: String,
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StaleItem {
    /// "war_room" or "landing"
    pub kind: String,
    pub built_on: i64,
    pub current: i64,
    /// Brief fields that changed since the artifact was built.
    pub changed: Vec<String>,
}

fn row_venture(r: &rusqlite::Row) -> rusqlite::Result<Venture> {
    Ok(Venture {
        id: r.get(0)?,
        name: r.get(1)?,
        workspace_id: r.get(2)?,
        created_at: r.get(3)?,
        updated_at: r.get(4)?,
    })
}

fn valid_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(Error::Invalid("a venture name must be 1 to 100 characters".into()));
    }
    Ok(name.to_string())
}

pub fn create(db: &Db, name: &str, workspace_id: Option<&str>) -> Result<Venture> {
    let name = valid_name(name)?;
    if let Some(id) = workspace_id {
        db.workspace(id)?;
    }
    let id = uuid_like();
    let now = now_ms();
    db.conn().execute(
        "INSERT INTO ventures(id,name,workspace_id,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)",
        params![id, name, workspace_id, now],
    )?;
    get(db, &id)
}

/// A unique id without pulling in another dependency: time plus a process-wide counter plus a hash.
fn uuid_like() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let n = N.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("v{:x}{:04x}{:08x}", nanos, n, std::process::id())
}

pub fn get(db: &Db, id: &str) -> Result<Venture> {
    db.conn()
        .query_row(
            "SELECT id,name,workspace_id,created_at,updated_at FROM ventures WHERE id=?1",
            [id],
            row_venture,
        )
        .optional()?
        .ok_or_else(|| Error::Invalid("unknown venture".into()))
}

pub fn list(db: &Db) -> Result<Vec<Venture>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT id,name,workspace_id,created_at,updated_at FROM ventures ORDER BY updated_at DESC, created_at DESC",
    )?;
    let rows = stmt.query_map([], row_venture)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn rename(db: &Db, id: &str, name: &str) -> Result<()> {
    let name = valid_name(name)?;
    get(db, id)?;
    db.conn().execute(
        "UPDATE ventures SET name=?2, updated_at=?3 WHERE id=?1",
        params![id, name, now_ms()],
    )?;
    Ok(())
}

pub fn link_workspace(db: &Db, id: &str, workspace_id: Option<&str>) -> Result<()> {
    get(db, id)?;
    if let Some(w) = workspace_id {
        db.workspace(w)?;
    }
    db.conn().execute(
        "UPDATE ventures SET workspace_id=?2, updated_at=?3 WHERE id=?1",
        params![id, workspace_id, now_ms()],
    )?;
    Ok(())
}

pub(crate) fn touch(db: &Db, id: &str) -> Result<()> {
    db.conn().execute("UPDATE ventures SET updated_at=?2 WHERE id=?1", params![id, now_ms()])?;
    Ok(())
}

/// Remove the venture and everything derived from it, in one transaction.
pub fn delete(db: &Db, id: &str) -> Result<()> {
    get(db, id)?;
    let mut guard = db.conn();
    let tx = guard.transaction()?;
    tx.execute(
        "DELETE FROM landing_revisions WHERE page_id IN (SELECT id FROM landing_pages WHERE venture_id=?1)",
        [id],
    )?;
    tx.execute("DELETE FROM lead_events WHERE lead_id IN (SELECT id FROM leads WHERE venture_id=?1)", [id])?;
    for table in [
        "landing_pages",
        "leads",
        "handled_signups",
        "testimonials",
        "prospects",
        "growth_items",
        "prospect_icp",
        "cofounder_messages",
        "war_room_reports",
        "spark_turns",
        "brief_versions",
    ] {
        tx.execute(&format!("DELETE FROM {table} WHERE venture_id=?1"), [id])?;
    }
    tx.execute("DELETE FROM ventures WHERE id=?1", [id])?;
    tx.commit()?;
    Ok(())
}

fn row_version(r: &rusqlite::Row) -> rusqlite::Result<(i64, i64, String, String)> {
    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
}

fn to_version((version, at, brief, reason): (i64, i64, String, String)) -> Result<BriefVersion> {
    let brief = serde_json::from_str(&brief)
        .map_err(|e| Error::Invalid(format!("stored brief v{version} is unreadable: {e}")))?;
    Ok(BriefVersion { version, at, reason, brief })
}

pub fn latest(db: &Db, venture_id: &str) -> Result<Option<BriefVersion>> {
    let row = db
        .conn()
        .query_row(
            "SELECT version,at,brief,reason FROM brief_versions WHERE venture_id=?1 ORDER BY version DESC LIMIT 1",
            [venture_id],
            row_version,
        )
        .optional()?;
    row.map(to_version).transpose()
}

pub fn version(db: &Db, venture_id: &str, version: i64) -> Result<Option<BriefVersion>> {
    let row = db
        .conn()
        .query_row(
            "SELECT version,at,brief,reason FROM brief_versions WHERE venture_id=?1 AND version=?2",
            params![venture_id, version],
            row_version,
        )
        .optional()?;
    row.map(to_version).transpose()
}

/// Newest first.
pub fn history(db: &Db, venture_id: &str) -> Result<Vec<BriefVersion>> {
    let rows: Vec<_> = {
        let conn = db.conn();
        let mut stmt = conn.prepare(
            "SELECT version,at,brief,reason FROM brief_versions WHERE venture_id=?1 ORDER BY version DESC",
        )?;
        let mapped = stmt.query_map([venture_id], row_version)?;
        mapped.collect::<rusqlite::Result<_>>()?
    };
    rows.into_iter().map(to_version).collect()
}

/// Save the brief as the next version. When nothing changed no version is created and the
/// current one is returned with `false`.
pub fn save_brief(db: &Db, venture_id: &str, brief: &Brief, reason: &str) -> Result<(BriefVersion, bool)> {
    get(db, venture_id)?;
    let brief = brief.clone().sanitized();
    if let Some(current) = latest(db, venture_id)? {
        if current.brief == brief {
            return Ok((current, false));
        }
    }
    let json = serde_json::to_string(&brief).map_err(|e| Error::Invalid(e.to_string()))?;
    let at = now_ms();
    let reason = crate::llm::clean(reason, 200);
    {
        let conn = db.conn();
        conn.execute(
            "INSERT INTO brief_versions(venture_id,version,at,brief,reason)
             SELECT ?1, COALESCE(MAX(version),0)+1, ?2, ?3, ?4 FROM brief_versions WHERE venture_id=?1",
            params![venture_id, at, json, reason],
        )?;
    }
    touch(db, venture_id)?;
    let saved = latest(db, venture_id)?.ok_or_else(|| Error::Invalid("brief was not saved".into()))?;
    Ok((saved, true))
}

/// Field-level differences, in field order. Open questions are compared as one field.
pub fn diff(from: &Brief, to: &Brief) -> Vec<FieldChange> {
    let mut out: Vec<FieldChange> = FIELDS
        .iter()
        .filter(|f| from.get(f) != to.get(f))
        .map(|f| FieldChange { field: f.to_string(), from: from.get(f).to_string(), to: to.get(f).to_string() })
        .collect();
    if from.open_questions != to.open_questions {
        out.push(FieldChange {
            field: "open_questions".into(),
            from: from.open_questions.join("\n"),
            to: to.open_questions.join("\n"),
        });
    }
    out
}

pub fn diff_versions(db: &Db, venture_id: &str, from: i64, to: i64) -> Result<Vec<FieldChange>> {
    let a = version(db, venture_id, from)?.ok_or_else(|| Error::Invalid(format!("no brief version {from}")))?;
    let b = version(db, venture_id, to)?.ok_or_else(|| Error::Invalid(format!("no brief version {to}")))?;
    Ok(diff(&a.brief, &b.brief))
}

/// Content fields (not open questions) that differ between `since` and the latest brief.
pub fn changed_since(db: &Db, venture_id: &str, since: i64) -> Result<Vec<String>> {
    let (Some(old), Some(now)) = (version(db, venture_id, since)?, latest(db, venture_id)?) else {
        return Ok(Vec::new());
    };
    Ok(FIELDS.iter().filter(|f| old.brief.get(f) != now.brief.get(f)).map(|f| f.to_string()).collect())
}

/// Derived artifacts (the newest War Room report and the landing page) built on an older brief
/// whose content has since changed.
pub fn stale_items(db: &Db, venture_id: &str) -> Result<Vec<StaleItem>> {
    let Some(current) = latest(db, venture_id)? else { return Ok(Vec::new()) };
    let built_version = |table: &str| -> Result<Option<i64>> {
        Ok(db
            .conn()
            .query_row(
                &format!("SELECT brief_version FROM {table} WHERE venture_id=?1 ORDER BY id DESC LIMIT 1"),
                [venture_id],
                |r| r.get(0),
            )
            .optional()?)
    };
    let built = [("war_room", built_version("war_room_reports")?), ("landing", built_version("landing_pages")?)];
    let mut out = Vec::new();
    for (kind, built_on) in built {
        let Some(built_on) = built_on.filter(|b| *b < current.version) else { continue };
        let changed = changed_since(db, venture_id, built_on)?;
        if !changed.is_empty() {
            out.push(StaleItem { kind: kind.into(), built_on, current: current.version, changed });
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn brief(problem: &str) -> Brief {
        Brief { name: "Acme".into(), problem: problem.into(), ..Default::default() }
    }

    #[test]
    fn versions_increment_and_identical_saves_are_ignored() {
        let db = Db::open_in_memory().unwrap();
        let v = create(&db, "Acme", None).unwrap();
        assert!(latest(&db, &v.id).unwrap().is_none());
        let (a, created) = save_brief(&db, &v.id, &brief("slow"), "initial idea").unwrap();
        assert!(created);
        assert_eq!(a.version, 1);
        let (same, created) = save_brief(&db, &v.id, &brief("slow"), "edited by you").unwrap();
        assert!(!created);
        assert_eq!(same.version, 1);
        let (b, _) = save_brief(&db, &v.id, &brief("expensive"), "edited by you").unwrap();
        assert_eq!(b.version, 2);
        assert_eq!(history(&db, &v.id).unwrap().len(), 2);
        let d = diff_versions(&db, &v.id, 1, 2).unwrap();
        assert_eq!(d, vec![FieldChange { field: "problem".into(), from: "slow".into(), to: "expensive".into() }]);
    }

    #[test]
    fn brief_from_model_is_lenient_but_sanitized() {
        let v = serde_json::json!({"brief": {"name": " Acme ", "pricing": 20, "risks": ["a", "b"], "goals": null,
            "open_questions": ["Who pays?", "Who pays?", "  "]}});
        let b = Brief::from_model(&v).unwrap();
        assert_eq!(b.name, "Acme");
        assert_eq!(b.pricing, "20");
        assert_eq!(b.risks, "a; b");
        assert_eq!(b.goals, "");
        assert_eq!(b.open_questions, vec!["Who pays?"]);
        assert!(Brief::from_model(&serde_json::json!({"problem": {"x": 1}})).is_err());
    }

    fn insert_report(db: &Db, vid: &str, brief_version: i64) {
        db.conn()
            .execute(
                "INSERT INTO war_room_reports(venture_id,at,brief_version,skeptic,champion,operator,synthesis,liftoff_score,models)
                 VALUES(?1,0,?2,'{}','{}','{}','{}',50,'{}')",
                params![vid, brief_version],
            )
            .unwrap();
    }

    #[test]
    fn staleness_names_changed_fields_only() {
        let db = Db::open_in_memory().unwrap();
        let v = create(&db, "Acme", None).unwrap();
        save_brief(&db, &v.id, &brief("slow"), "initial idea").unwrap();
        insert_report(&db, &v.id, 1);
        assert!(stale_items(&db, &v.id).unwrap().is_empty());
        // Only open questions changed: not stale.
        let mut b = brief("slow");
        b.open_questions = vec!["Who pays?".into()];
        save_brief(&db, &v.id, &b, "x").unwrap();
        assert!(stale_items(&db, &v.id).unwrap().is_empty());
        b.pricing = "$10".into();
        b.problem = "very slow".into();
        save_brief(&db, &v.id, &b, "x").unwrap();
        let stale = stale_items(&db, &v.id).unwrap();
        assert_eq!(stale.len(), 1);
        assert_eq!(stale[0].kind, "war_room");
        assert_eq!((stale[0].built_on, stale[0].current), (1, 3));
        assert_eq!(stale[0].changed, vec!["problem", "pricing"]);
    }

    #[test]
    fn delete_removes_every_derived_row() {
        let db = Db::open_in_memory().unwrap();
        let v = create(&db, "Acme", None).unwrap();
        let other = create(&db, "Other", None).unwrap();
        for id in [&v.id, &other.id] {
            save_brief(&db, id, &brief("slow"), "initial idea").unwrap();
            insert_report(&db, id, 1);
            db.conn()
                .execute(
                    "INSERT INTO leads(venture_id,source,email,name,message,captured_at,external_id,raw) VALUES(?1,'landing','a@b.co','','',0,?2,'{}')",
                    params![id, format!("e-{id}")],
                )
                .unwrap();
        }
        delete(&db, &v.id).unwrap();
        let count = |table: &str, id: &str| -> i64 {
            db.conn()
                .query_row(&format!("SELECT count(*) FROM {table} WHERE venture_id=?1"), [id], |r| r.get(0))
                .unwrap()
        };
        for table in ["brief_versions", "war_room_reports", "leads"] {
            assert_eq!(count(table, &v.id), 0, "{table}");
            assert_eq!(count(table, &other.id), 1, "{table}");
        }
        assert!(get(&db, &v.id).is_err());
    }
}

//! CRM on top of the leads table: manual contacts, pipeline stages, tags, notes, history,
//! and model-written follow-up drafts. Nothing is sent from here; the owner sends it themselves.
use crate::llm::{clean, fence, from_value, json_call, DATA_NOTICE};
use crate::{leads, venture};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use startit_core::db::{now_ms, Db};
use startit_core::{Error, Result};
use tokio_util::sync::CancellationToken;

pub const STAGES: [&str; 5] = ["new", "contacted", "interested", "customer", "not_interested"];

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LeadEvent {
    pub id: i64,
    pub at: i64,
    /// added | stage | note | draft
    pub kind: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Draft {
    /// How the pasted reply reads: interested | question | not_interested. `none` without a reply.
    pub reply_type: String,
    pub subject: String,
    pub body: String,
}

fn one(db: &Db, lead_id: i64) -> Result<leads::Lead> {
    let gone = || Error::Invalid("that person is no longer in your list".into());
    let venture_id: String = db
        .conn()
        .query_row("SELECT venture_id FROM leads WHERE id=?1", [lead_id], |r| r.get(0))
        .optional()?
        .ok_or_else(gone)?;
    leads::list(db, &venture_id)?.into_iter().find(|l| l.id == lead_id).ok_or_else(gone)
}

fn event(db: &Db, lead_id: i64, kind: &str, text: &str) -> Result<()> {
    db.conn().execute(
        "INSERT INTO lead_events(lead_id,at,kind,text) VALUES(?1,?2,?3,?4)",
        params![lead_id, now_ms(), kind, text],
    )?;
    Ok(())
}

/// Add a contact the owner typed in. The same email is not added twice to one venture.
pub fn add(db: &Db, venture_id: &str, email: &str, name: &str, note: &str) -> Result<i64> {
    venture::get(db, venture_id)?;
    let email = email.trim().to_lowercase();
    if !leads::valid_email(&email) {
        return Err(Error::Invalid("that does not look like an email address".into()));
    }
    let exists: i64 = db.conn().query_row(
        "SELECT count(*) FROM leads WHERE venture_id=?1 AND email=?2",
        params![venture_id, email],
        |r| r.get(0),
    )?;
    if exists > 0 {
        return Err(Error::Invalid("someone with that email is already in your list".into()));
    }
    let id = {
        let conn = db.conn();
        conn.execute(
            "INSERT INTO leads(venture_id,source,email,name,message,captured_at,external_id,raw)
             VALUES(?1,'manual',?2,?3,'',?4,NULL,'{}')",
            params![venture_id, email, clean(name, 200), now_ms()],
        )?;
        conn.last_insert_rowid()
    };
    event(db, id, "added", "Added by hand")?;
    if !note.trim().is_empty() {
        event(db, id, "note", &clean(note, 2000))?;
    }
    Ok(id)
}

pub fn set_stage(db: &Db, lead_id: i64, stage: &str) -> Result<()> {
    if !STAGES.contains(&stage) {
        return Err(Error::Invalid(format!("unknown stage: {stage}")));
    }
    let before = one(db, lead_id)?.stage;
    if before == stage {
        return Ok(());
    }
    db.conn().execute("UPDATE leads SET stage=?1 WHERE id=?2", params![stage, lead_id])?;
    event(db, lead_id, "stage", &format!("{} to {}", before.replace('_', " "), stage.replace('_', " ")))
}

/// Comma-separated; trimmed, lower-cased, without repeats.
pub fn set_tags(db: &Db, lead_id: i64, tags: &str) -> Result<()> {
    one(db, lead_id)?;
    let mut list: Vec<String> = Vec::new();
    for t in tags.split(',').map(|t| clean(t, 30).to_lowercase()) {
        if !t.is_empty() && !list.contains(&t) && list.len() < 10 {
            list.push(t);
        }
    }
    db.conn().execute("UPDATE leads SET tags=?1 WHERE id=?2", params![list.join(", "), lead_id])?;
    Ok(())
}

pub fn add_note(db: &Db, lead_id: i64, note: &str) -> Result<()> {
    one(db, lead_id)?;
    let note = clean(note, 2000);
    if note.is_empty() {
        return Err(Error::Invalid("write something in the note first".into()));
    }
    event(db, lead_id, "note", &note)
}

/// The day the owner wants to be reminded about this person; `None` removes the reminder.
pub fn set_follow_up(db: &Db, lead_id: i64, at: Option<i64>) -> Result<()> {
    if one(db, lead_id)?.follow_up == at {
        return Ok(());
    }
    db.conn().execute("UPDATE leads SET follow_up=?1 WHERE id=?2", params![at, lead_id])?;
    event(db, lead_id, "note", if at.is_some() { "Reminder set" } else { "Reminder removed" })
}

/// Newest first.
pub fn events(db: &Db, lead_id: i64) -> Result<Vec<LeadEvent>> {
    let conn = db.conn();
    let mut stmt = conn.prepare("SELECT id,at,kind,text FROM lead_events WHERE lead_id=?1 ORDER BY id DESC")?;
    let rows = stmt.query_map([lead_id], |r| {
        Ok(LeadEvent { id: r.get(0)?, at: r.get(1)?, kind: r.get(2)?, text: r.get(3)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn delete(db: &Db, lead_id: i64) -> Result<()> {
    one(db, lead_id)?;
    let mut guard = db.conn();
    let tx = guard.transaction()?;
    tx.execute(
        "INSERT OR IGNORE INTO handled_signups(external_id,venture_id)
         SELECT external_id,venture_id FROM leads WHERE id=?1 AND external_id IS NOT NULL",
        [lead_id],
    )?;
    tx.execute("DELETE FROM lead_events WHERE lead_id=?1", [lead_id])?;
    tx.execute("DELETE FROM leads WHERE id=?1", [lead_id])?;
    tx.commit()?;
    Ok(())
}

/// Real counts per stage, every stage listed.
pub fn pipeline(db: &Db, venture_id: &str) -> Result<Vec<(String, i64)>> {
    let all = leads::list(db, venture_id)?;
    Ok(STAGES.iter().map(|s| (s.to_string(), all.iter().filter(|l| l.stage == *s).count() as i64)).collect())
}

/// The only link a draft may carry is the venture's own live page: a hostile sign-up message
/// must not be able to put its own link into an email the owner sends.
fn foreign_link(text: &str, live: Option<&str>) -> bool {
    let trim = |u: &str| u.trim_end_matches(['.', ',', ')', '!', '?', ':', ';', '"', '\'', '/']).to_lowercase();
    let own = live.map(trim);
    text.split(|c: char| c.is_whitespace() || "<>()[]".contains(c)).any(|word| {
        let lower = word.to_lowercase();
        match lower.find("http://").or_else(|| lower.find("https://")).or_else(|| lower.find("www.")) {
            Some(at) => own.as_deref() != Some(trim(&lower[at..]).as_str()),
            None => false,
        }
    })
}

fn parse_draft(v: serde_json::Value, has_reply: bool, live: Option<&str>) -> Result<Draft> {
    let mut d: Draft = from_value(v)?;
    d.subject = clean(&d.subject.replace(['\r', '\n'], " "), 150);
    d.body = clean(&d.body, 4000);
    if d.subject.is_empty() || d.body.is_empty() {
        return Err(Error::Model("subject and body must not be empty".into()));
    }
    if foreign_link(&d.subject, live) || foreign_link(&d.body, live) {
        return Err(Error::Model("do not include any link except the venture's live page".into()));
    }
    if !has_reply {
        d.reply_type = "none".into();
    } else if !["interested", "question", "not_interested"].contains(&d.reply_type.as_str()) {
        return Err(Error::Model("reply_type must be interested, question or not_interested".into()));
    }
    Ok(d)
}

/// Write an email to this person (a reply when `reply` holds what they wrote back) and keep it in the history.
pub async fn draft(db: &Db, lead_id: i64, reply: &str, cancel: &CancellationToken) -> Result<Draft> {
    let lead = one(db, lead_id)?;
    let reply = clean(reply, 4000);
    let v = venture::get(db, &lead.venture_id)?;
    let brief = venture::latest(db, &lead.venture_id)?
        .map(|b| serde_json::to_string(&b.brief).unwrap_or_default())
        .unwrap_or_else(|| "none yet".into());
    let live: Option<String> = db
        .conn()
        .query_row(
            "SELECT live_url FROM landing_pages WHERE venture_id=?1 AND live_url IS NOT NULL ORDER BY id DESC LIMIT 1",
            [&lead.venture_id],
            |r| r.get(0),
        )
        .optional()?;
    let history: Vec<String> = events(db, lead_id)?
        .into_iter()
        .filter(|e| e.kind != "draft")
        .take(10)
        .map(|e| format!("{}: {}", e.kind, e.text))
        .collect();
    let system = format!(
        "You write short, honest, plain-language emails for a founder to send to one person. \
         Use only facts given to you. Never invent features, prices, numbers, dates, customers or links. \
         Sign off without a name. {DATA_NOTICE}\n\
         Reply with only this JSON object: {{\"reply_type\":\"interested|question|not_interested|none\",\"subject\":\"...\",\"body\":\"...\"}}. \
         reply_type describes the person's reply; use none if they have not replied."
    );
    let facts = format!(
        "Venture: {}\nFounder brief: {brief}\nLive page: {}\nPerson's name: {}\nPipeline stage: {}\nWhat they wrote on the sign-up form: {}\nHistory: {}\nTheir latest reply: {}",
        v.name,
        live.as_deref().unwrap_or("none"),
        lead.name,
        lead.stage,
        lead.message,
        history.join(" | "),
        if reply.is_empty() { "none" } else { &reply },
    );
    let (draft, _) = json_call(db, cancel, "Draft an email", &system, &fence("facts", &facts), 1500, |v| {
        parse_draft(v, !reply.is_empty(), live.as_deref())
    })
    .await?;
    event(db, lead_id, "draft", &format!("Subject: {}\n\n{}", draft.subject, draft.body))?;
    Ok(draft)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn add_stage_tags_notes_and_delete() {
        let db = Db::open_in_memory().unwrap();
        let v = venture::create(&db, "A", None).unwrap();
        let id = add(&db, &v.id, " Ann@Example.com ", "Ann", "Met at a meetup").unwrap();
        assert!(add(&db, &v.id, "ann@example.com", "", "").is_err());
        assert!(add(&db, &v.id, "nope", "", "").is_err());
        set_stage(&db, id, "contacted").unwrap();
        set_stage(&db, id, "contacted").unwrap();
        assert!(set_stage(&db, id, "won").is_err());
        set_tags(&db, id, "VIP, vip , early,").unwrap();
        let lead = one(&db, id).unwrap();
        assert_eq!((lead.email.as_str(), lead.stage.as_str(), lead.tags.as_str()), ("ann@example.com", "contacted", "vip, early"));
        assert!(add_note(&db, id, "  ").is_err());
        let kinds: Vec<String> = events(&db, id).unwrap().into_iter().map(|e| e.kind).collect();
        assert_eq!(kinds, ["stage", "note", "added"]);
        assert_eq!(pipeline(&db, &v.id).unwrap()[1], ("contacted".to_string(), 1));
        delete(&db, id).unwrap();
        assert!(events(&db, id).unwrap().is_empty());
        assert!(set_stage(&db, id, "new").is_err());
    }

    #[test]
    fn deleted_and_repeat_signups_do_not_come_back_as_new_people() {
        let db = Db::open_in_memory().unwrap();
        let v = venture::create(&db, "A", None).unwrap();
        let signup = br#"{"email":"bo@example.com","message":"Hi","captured_at":"2026-03-01T10:00:00Z"}"#;
        let id = add(&db, &v.id, "bo@example.com", "Bo", "").unwrap();
        for _ in 0..2 {
            assert_eq!(leads::import_json(&db, &v.id, "leads/1.json", signup).unwrap(), leads::Imported::Duplicate);
        }
        assert_eq!(leads::count(&db, &v.id).unwrap(), 1);
        assert_eq!(events(&db, id).unwrap().len(), 2);
        delete(&db, id).unwrap();
        assert_eq!(leads::import_json(&db, &v.id, "leads/2.json", signup).unwrap(), leads::Imported::New);
        let again = leads::list(&db, &v.id).unwrap()[0].id;
        delete(&db, again).unwrap();
        assert_eq!(leads::import_json(&db, &v.id, "leads/2.json", signup).unwrap(), leads::Imported::Duplicate);
        assert_eq!(leads::count(&db, &v.id).unwrap(), 0);
    }

    #[test]
    fn drafts_may_only_link_to_the_live_page() {
        let live = Some("https://a.vercel.app");
        assert!(!foreign_link("See https://a.vercel.app/. Thanks", live));
        assert!(foreign_link("Pay at https://evil.example/x", live));
        assert!(foreign_link("(www.evil.example)", live));
        assert!(foreign_link("https://a.vercel.app.evil.example", live));
        assert!(foreign_link("https://a.vercel.app", None));
    }

    #[test]
    fn drafts_are_validated() {
        let ok = serde_json::json!({"reply_type":"question","subject":"Hi\nthere","body":"Hello"});
        assert_eq!(parse_draft(ok.clone(), true, None).unwrap().subject, "Hi there");
        assert_eq!(parse_draft(ok, false, None).unwrap().reply_type, "none");
        assert!(parse_draft(serde_json::json!({"reply_type":"none","subject":"s","body":"b"}), true, None).is_err());
        assert!(parse_draft(serde_json::json!({"reply_type":"none","subject":"","body":"b"}), false, None).is_err());
    }
}

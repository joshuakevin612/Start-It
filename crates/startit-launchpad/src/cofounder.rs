//! Cofounder: a streaming chat co-pilot whose context is built from real venture data only.
use crate::llm::{clean, fence, DATA_NOTICE};
use crate::{venture, war_room};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use startit_core::db::{now_ms, Db};
use startit_core::gateway::{ChatRequest, Message};
use startit_core::{Error, Result};

pub const HISTORY_LIMIT: usize = 40;

#[derive(Debug, Clone, Serialize)]
pub struct Stored {
    pub role: String,
    pub content: String,
    pub model: Option<String>,
    pub at: i64,
}

pub fn history(db: &Db, venture_id: &str) -> Result<Vec<Stored>> {
    let conn = db.conn();
    let mut stmt = conn
        .prepare("SELECT role,content,model,at FROM cofounder_messages WHERE venture_id=?1 ORDER BY id")?;
    let rows = stmt.query_map([venture_id], |r| {
        Ok(Stored { role: r.get(0)?, content: r.get(1)?, model: r.get(2)?, at: r.get(3)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn clear(db: &Db, venture_id: &str) -> Result<()> {
    db.conn().execute("DELETE FROM cofounder_messages WHERE venture_id=?1", [venture_id])?;
    Ok(())
}

/// Store a finished turn. Called only after the model replied, so a failed turn can be resent.
pub fn store_turn(db: &Db, venture_id: &str, user: &str, assistant: &str, model: &str) -> Result<()> {
    let now = now_ms();
    let conn = db.conn();
    conn.execute(
        "INSERT INTO cofounder_messages(venture_id,at,role,content,model) VALUES(?1,?2,'user',?3,NULL)",
        params![venture_id, now, user],
    )?;
    conn.execute(
        "INSERT INTO cofounder_messages(venture_id,at,role,content,model) VALUES(?1,?2,'assistant',?3,?4)",
        params![venture_id, now, assistant, model],
    )?;
    Ok(())
}

/// What is actually known about the venture, as text for the system prompt.
pub fn context(db: &Db, venture_id: &str) -> Result<String> {
    let v = venture::get(db, venture_id)?;
    let mut out = format!("Venture name: {}\n", v.name);
    let latest = venture::latest(db, venture_id)?;
    match &latest {
        Some(b) => out.push_str(&format!(
            "\nFOUNDER BRIEF (version {}):\n{}\n",
            b.version,
            serde_json::to_string_pretty(&b.brief).unwrap_or_default()
        )),
        None => out.push_str("\nFOUNDER BRIEF: none yet. The founder has not run the Spark Session.\n"),
    }

    match war_room::reports(db, venture_id)?.into_iter().next() {
        Some(r) => {
            let current = latest.as_ref().map(|b| b.version).unwrap_or(r.brief_version);
            let stale = venture::stale_items(db, venture_id)?.into_iter().find(|s| s.kind == "war_room");
            out.push_str(&format!(
                "\nLATEST WAR ROOM REPORT (built on brief version {}; {}):\nLiftoff Score {}/100 (rounded mean of Skeptic {}, Champion {}, Operator {}; a model assessment, not a measurement)\nSummary: {}\nCritical blind spots: {}\nTop risks: {}\nPivot recommendations: {}\nNext actions: {}\n",
                r.brief_version,
                match &stale {
                    Some(s) => format!("STALE, the brief is now version {current} and these fields changed: {}", s.changed.join(", ")),
                    None => "up to date with the brief".to_string(),
                },
                r.liftoff_score,
                r.skeptic.score,
                r.champion.score,
                r.operator.score,
                r.synthesis.summary,
                r.synthesis.critical_blind_spots.join("; "),
                r.synthesis.top_risks.join("; "),
                r.synthesis.pivot_recommendations.join("; "),
                r.synthesis.next_actions.join("; "),
            ));
        }
        None => out.push_str("\nWAR ROOM: not run yet, so there is no Liftoff Score.\n"),
    }

    let page: Option<(i64, Option<String>)> = db
        .conn()
        .query_row(
            "SELECT brief_version,live_url FROM landing_pages WHERE venture_id=?1 ORDER BY id DESC LIMIT 1",
            [venture_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match page {
        Some((version, Some(url))) => out.push_str(&format!("\nLANDING PAGE: generated from brief version {version}; live at {url}\n")),
        Some((version, None)) => out.push_str(&format!("\nLANDING PAGE: generated from brief version {version}; NOT deployed yet, no live URL.\n")),
        None => out.push_str("\nLANDING PAGE: not generated yet.\n"),
    }
    let leads: i64 =
        db.conn().query_row("SELECT count(*) FROM leads WHERE venture_id=?1", [venture_id], |r| r.get(0))?;
    out.push_str(&format!("\nLEADS captured so far (imported into StartIt): {leads}\n"));
    if leads > 0 {
        let stages: Vec<String> =
            crate::crm::pipeline(db, venture_id)?.into_iter().map(|(s, n)| format!("{s} {n}")).collect();
        out.push_str(&format!("Lead pipeline: {}\n", stages.join(", ")));
    }

    let decisions: Vec<String> = crate::spark::turns(db, venture_id, 8)?
        .into_iter()
        .filter(|t| t.decision != "pending")
        .map(|t| {
            format!(
                "- [{}] {} -> {}{}",
                t.topic,
                clean(&t.question, 160),
                t.decision,
                t.answer.map(|a| format!(": {}", clean(&a, 200))).unwrap_or_default()
            )
        })
        .collect();
    if !decisions.is_empty() {
        out.push_str(&format!("\nRECENT SPARK SESSION DECISIONS (newest first):\n{}\n", decisions.join("\n")));
    }
    Ok(out)
}

pub fn system_prompt(db: &Db, venture_id: &str) -> Result<String> {
    Ok(format!(
        "You are the Cofounder inside StartIt, a co-pilot for one founder. Help with strategy, pivots, positioning, copy and cold emails. \
         Be direct and concrete. Rely only on the venture data below. Never invent facts about the venture, its customers, traction, \
         revenue, competitors or numbers; when something is not in the data, say it is not known and suggest how to find out. \
         You cannot take actions in the app; you can only advise and draft text. {DATA_NOTICE}\n\n{}",
        fence("venture_data", &context(db, venture_id)?)
    ))
}

/// The request for a new user message: the last turns plus the new one.
pub fn build_request(db: &Db, venture_id: &str, text: &str) -> Result<ChatRequest> {
    if text.trim().is_empty() {
        return Err(Error::Invalid("message is empty".into()));
    }
    let mut messages: Vec<Message> =
        history(db, venture_id)?.into_iter().map(|m| Message { role: m.role, content: m.content }).collect();
    messages.drain(..messages.len().saturating_sub(HISTORY_LIMIT));
    if messages.first().is_some_and(|m| m.role == "assistant") {
        messages.remove(0);
    }
    messages.push(Message { role: "user".into(), content: text.to_string() });
    Ok(ChatRequest { purpose: "Give you advice", system: system_prompt(db, venture_id)?, messages, max_tokens: 4096, web_search: false })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::venture::Brief;

    #[test]
    fn context_contains_only_real_data_and_flags_gaps() {
        let db = Db::open_in_memory().unwrap();
        let v = venture::create(&db, "Acme", None).unwrap();
        let empty = context(&db, &v.id).unwrap();
        assert!(empty.contains("none yet"));
        assert!(empty.contains("not run yet"));
        assert!(empty.contains("not generated yet"));
        assert!(empty.contains("LEADS captured so far (imported into StartIt): 0"));

        venture::save_brief(&db, &v.id, &Brief { problem: "slow".into(), ..Default::default() }, "initial idea").unwrap();
        db.conn()
            .execute(
                "INSERT INTO war_room_reports(venture_id,at,brief_version,skeptic,champion,operator,synthesis,liftoff_score,models)
                 VALUES(?1,0,1,?2,?2,?2,?3,60,?4)",
                params![
                    v.id,
                    r#"{"score":60,"verdict":"v","strengths":[],"weaknesses":[],"risks":[],"blind_spots":[],"recommendations":[],"pivots":[]}"#,
                    r#"{"summary":"Mixed","critical_blind_spots":[],"top_risks":[],"pivot_recommendations":[],"next_actions":[]}"#,
                    r#"{"skeptic":"m","champion":"m","operator":"m","synthesis":"m"}"#
                ],
            )
            .unwrap();
        venture::save_brief(&db, &v.id, &Brief { problem: "very slow".into(), ..Default::default() }, "edited by you").unwrap();
        let ctx = context(&db, &v.id).unwrap();
        assert!(ctx.contains("version 2"));
        assert!(ctx.contains("Liftoff Score 60/100"));
        assert!(ctx.contains("STALE"));
        assert!(ctx.contains("problem"));
    }

    #[test]
    fn history_is_limited_and_starts_with_the_user() {
        let db = Db::open_in_memory().unwrap();
        let v = venture::create(&db, "Acme", None).unwrap();
        for i in 0..30 {
            store_turn(&db, &v.id, &format!("q{i}"), &format!("a{i}"), "m").unwrap();
        }
        let req = build_request(&db, &v.id, "next").unwrap();
        assert_eq!(req.messages.len(), HISTORY_LIMIT + 1);
        assert_eq!(req.messages[0].role, "user");
        assert_eq!(req.messages.last().unwrap().content, "next");
        assert!(req.system.contains("<venture_data>"));
        clear(&db, &v.id).unwrap();
        assert!(history(&db, &v.id).unwrap().is_empty());
        assert!(build_request(&db, &v.id, "  ").is_err());
    }
}

//! Spark Session: a conversational interview that builds and maintains the founder brief.
//! The model proposes questions and suggested answers; only what the user accepts or writes
//! reaches the brief, and every change is a new brief version.
use crate::llm::{self, clean, fence};
use crate::venture::{self, Brief, FIELDS};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use startit_core::db::{now_ms, Db};
use startit_core::{Error, Result};
use tokio_util::sync::CancellationToken;

pub const TOPICS: [&str; 5] = ["customers", "market", "revenue", "differentiation", "feasibility"];

/// Brief fields that must be filled for a topic to count as covered.
fn topic_fields(topic: &str) -> &'static [&'static str] {
    match topic {
        "customers" => &["target_customer", "problem"],
        "market" => &["market", "competitors"],
        "revenue" => &["revenue_model", "pricing"],
        "differentiation" => &["differentiation", "solution"],
        "feasibility" => &["feasibility", "risks"],
        _ => &[],
    }
}

const COVERED_MIN_CHARS: usize = 15;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TopicStatus {
    pub topic: String,
    pub covered: bool,
    pub missing: Vec<String>,
}

/// Computed in code from the brief, not by the model.
pub fn coverage(brief: &Brief) -> Vec<TopicStatus> {
    TOPICS
        .iter()
        .map(|topic| {
            let missing: Vec<String> = topic_fields(topic)
                .iter()
                .filter(|f| brief.get(f).trim().chars().count() < COVERED_MIN_CHARS)
                .map(|f| f.to_string())
                .collect();
            TopicStatus { topic: topic.to_string(), covered: missing.is_empty(), missing }
        })
        .collect()
}

#[derive(Debug, Clone, Serialize)]
pub struct Turn {
    pub id: i64,
    pub at: i64,
    pub topic: String,
    pub question: String,
    pub suggestion: String,
    pub answer: Option<String>,
    /// pending, accepted, modified or rejected
    pub decision: String,
    pub model: String,
}

const BRIEF_SHAPE: &str = r#"{"name":"","one_liner":"","problem":"","target_customer":"","market":"","solution":"","differentiation":"","revenue_model":"","pricing":"","competitors":"","feasibility":"","risks":"","goals":"","open_questions":["..."]}"#;

fn start_system() -> String {
    format!(
        "You are the Spark Session interviewer inside StartIt, a founder tool. Turn the founder's raw idea into a structured founder brief. \
         Use ONLY facts the founder stated. Never invent market sizes, competitors, prices, customers, features or numbers. \
         Leave a field as an empty string when the founder did not say it, and add each important unknown to open_questions as a short question. {} \
         Reply with one JSON object and nothing else, exactly these keys: {BRIEF_SHAPE}",
        llm::DATA_NOTICE
    )
}

fn merge_system() -> String {
    format!(
        "You maintain a founder brief. You are given the current brief, a question that was asked and the founder's answer. \
         Return the FULL updated brief. Put the answer into the field or fields it belongs to, written clearly and concisely. \
         Keep every other field exactly as it is and never remove information the founder gave. Use only facts from the brief and the answer; \
         do not add facts. Remove an open question only if the answer resolves it. {} \
         Reply with one JSON object and nothing else, exactly these keys: {BRIEF_SHAPE}",
        llm::DATA_NOTICE
    )
}

fn question_system() -> String {
    format!(
        "You are the Spark Session interviewer inside StartIt. Ask the founder ONE focused question that fills the biggest gap in their brief. \
         Prefer a topic from the list of thin topics. Do not repeat a question that was already asked or rejected. \
         Also write a short suggested answer the founder can accept or change: base it only on the brief and plainly flag it as a guess where the brief does not say \
         (for example start with 'Possibly'). Never present a guess as a fact or a number. Set done to true only if nothing important is missing. {} \
         Reply with one JSON object and nothing else: {{\"topic\":\"customers|market|revenue|differentiation|feasibility\",\"question\":\"\",\"suggestion\":\"\",\"done\":false}}",
        llm::DATA_NOTICE
    )
}

fn brief_json(b: &Brief) -> String {
    serde_json::to_string_pretty(b).unwrap_or_default()
}

/// Create brief v1 from the founder's raw idea. Only allowed while the venture has no brief.
pub async fn start(db: &Db, venture_id: &str, idea: &str, cancel: &CancellationToken) -> Result<venture::BriefVersion> {
    let v = venture::get(db, venture_id)?;
    if venture::latest(db, venture_id)?.is_some() {
        return Err(Error::Invalid("this venture already has a brief; answer interview questions or edit it".into()));
    }
    let idea = idea.trim();
    if idea.chars().count() < 10 {
        return Err(Error::Invalid("describe the idea in a sentence or two first".into()));
    }
    let idea: String = idea.chars().take(8000).collect();
    let (mut brief, _model) = llm::json_call(
        db,
        cancel,
        "Write up your idea",
        &start_system(),
        &format!("The founder's idea:\n{}", fence("idea", &idea)),
        2048,
        |v| {
            let b = Brief::from_model(&v)?;
            if b.is_blank() {
                return Err(Error::Model("the brief came back empty".into()));
            }
            Ok(b)
        },
    )
    .await?;
    if brief.name.is_empty() {
        brief.name = v.name;
    }
    let (saved, _) = venture::save_brief(db, venture_id, &brief, "initial idea")?;
    Ok(saved)
}

fn row_turn(r: &rusqlite::Row) -> rusqlite::Result<Turn> {
    Ok(Turn {
        id: r.get(0)?,
        at: r.get(1)?,
        topic: r.get(2)?,
        question: r.get(3)?,
        suggestion: r.get(4)?,
        answer: r.get(5)?,
        decision: r.get(6)?,
        model: r.get(7)?,
    })
}

const TURN_COLS: &str = "id,at,topic,question,suggestion,answer,decision,model";

/// Newest first.
pub fn turns(db: &Db, venture_id: &str, limit: u32) -> Result<Vec<Turn>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(&format!(
        "SELECT {TURN_COLS} FROM spark_turns WHERE venture_id=?1 ORDER BY id DESC LIMIT ?2"
    ))?;
    let rows = stmt.query_map(params![venture_id, limit], row_turn)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn turn(db: &Db, id: i64) -> Result<(Turn, String)> {
    db.conn()
        .query_row(
            &format!("SELECT {TURN_COLS},venture_id FROM spark_turns WHERE id=?1"),
            [id],
            |r| Ok((row_turn(r)?, r.get::<_, String>(8)?)),
        )
        .optional()?
        .ok_or_else(|| Error::Invalid("unknown question".into()))
}

/// The next question, or None when nothing important is missing. A question that is still
/// waiting for an answer is returned again instead of asking a new one.
pub async fn next_question(db: &Db, venture_id: &str, cancel: &CancellationToken) -> Result<Option<Turn>> {
    let current = venture::latest(db, venture_id)?
        .ok_or_else(|| Error::Invalid("start with your idea first so there is a brief to build on".into()))?;
    if let Some(pending) = turns(db, venture_id, 50)?.into_iter().find(|t| t.decision == "pending") {
        return Ok(Some(pending));
    }
    let thin: Vec<String> = coverage(&current.brief).into_iter().filter(|t| !t.covered).map(|t| t.topic).collect();
    let history = turns(db, venture_id, 12)?;
    let asked: Vec<serde_json::Value> = history
        .iter()
        .rev()
        .map(|t| {
            serde_json::json!({"topic": t.topic, "question": t.question, "decision": t.decision,
                "answer": t.answer.as_deref().map(|a| clean(a, 300))})
        })
        .collect();
    let user = format!(
        "Current brief (version {}):\n{}\n\nTopics that are still thin: {}\n\nPrevious questions:\n{}",
        current.version,
        fence("brief", &brief_json(&current.brief)),
        if thin.is_empty() { "none".to_string() } else { thin.join(", ") },
        fence("history", &serde_json::to_string_pretty(&asked).unwrap_or_default())
    );
    let thin_for_parse = thin.clone();
    let (question, model) = llm::json_call(db, cancel, "Think of a question about your idea", &question_system(), &user, 1024, move |v| {
        let done = v.get("done").and_then(|d| d.as_bool()).unwrap_or(false);
        let text = |k: &str| v.get(k).and_then(|x| x.as_str()).map(|s| clean(s, 1500)).unwrap_or_default();
        let mut topic = text("topic").to_lowercase();
        let question = text("question");
        if done && thin_for_parse.is_empty() {
            return Ok(None);
        }
        if question.is_empty() {
            return Err(Error::Model("the question is missing".into()));
        }
        if !TOPICS.contains(&topic.as_str()) {
            topic = thin_for_parse.first().cloned().unwrap_or_else(|| TOPICS[0].to_string());
        }
        Ok(Some((topic, question, text("suggestion"))))
    })
    .await?;
    let Some((topic, question, suggestion)) = question else { return Ok(None) };
    db.conn().execute(
        "INSERT INTO spark_turns(venture_id,at,topic,question,suggestion,answer,decision,model)
         VALUES(?1,?2,?3,?4,?5,NULL,'pending',?6)",
        params![venture_id, now_ms(), topic, question, suggestion, model],
    )?;
    let id = db.conn().last_insert_rowid();
    Ok(Some(turn(db, id)?.0))
}

#[derive(Debug, Clone, Serialize)]
pub struct Answered {
    pub turn: Turn,
    /// The new brief version, or None when the answer was rejected or changed nothing.
    pub brief: Option<venture::BriefVersion>,
}

/// Record the founder's decision on a pending question. `decision` is "accept", "modify" or "reject".
pub async fn answer(
    db: &Db,
    turn_id: i64,
    decision: &str,
    text: Option<&str>,
    cancel: &CancellationToken,
) -> Result<Answered> {
    let (t, venture_id) = turn(db, turn_id)?;
    if t.decision != "pending" {
        return Err(Error::Invalid("this question was already answered".into()));
    }
    if decision == "reject" {
        db.conn().execute("UPDATE spark_turns SET decision='rejected' WHERE id=?1", [turn_id])?;
        return Ok(Answered { turn: turn(db, turn_id)?.0, brief: None });
    }
    let (answer, stored) = match decision {
        "accept" => {
            if t.suggestion.trim().is_empty() {
                return Err(Error::Invalid("there is no suggestion to accept; write your own answer".into()));
            }
            (t.suggestion.clone(), "accepted")
        }
        "modify" => {
            let own = clean(text.unwrap_or(""), 3000);
            if own.is_empty() {
                return Err(Error::Invalid("write your answer first".into()));
            }
            (own, "modified")
        }
        _ => return Err(Error::Invalid("unknown decision".into())),
    };
    let current = venture::latest(db, &venture_id)?
        .ok_or_else(|| Error::Invalid("the venture has no brief".into()))?;
    let user = format!(
        "Current brief:\n{}\n\nTopic: {}\nQuestion asked: {}\nFounder's answer:\n{}",
        fence("brief", &brief_json(&current.brief)),
        t.topic,
        clean(&t.question, 600),
        fence("answer", &answer)
    );
    let old = current.brief.clone();
    let (merged, _model) = llm::json_call(db, cancel, "Add your answer to the write-up", &merge_system(), &user, 2048, move |v| {
        let mut b = Brief::from_model(&v)?;
        // The model must not erase what the founder already said.
        for f in FIELDS {
            if b.get(f).is_empty() && !old.get(f).is_empty() {
                match f {
                    "name" => b.name = old.name.clone(),
                    "one_liner" => b.one_liner = old.one_liner.clone(),
                    "problem" => b.problem = old.problem.clone(),
                    "target_customer" => b.target_customer = old.target_customer.clone(),
                    "market" => b.market = old.market.clone(),
                    "solution" => b.solution = old.solution.clone(),
                    "differentiation" => b.differentiation = old.differentiation.clone(),
                    "revenue_model" => b.revenue_model = old.revenue_model.clone(),
                    "pricing" => b.pricing = old.pricing.clone(),
                    "competitors" => b.competitors = old.competitors.clone(),
                    "feasibility" => b.feasibility = old.feasibility.clone(),
                    "risks" => b.risks = old.risks.clone(),
                    _ => b.goals = old.goals.clone(),
                }
            }
        }
        Ok(b)
    })
    .await?;
    let reason = format!("Spark answer: {}{}", t.topic, if stored == "modified" { " (edited by you)" } else { "" });
    let (saved, created) = venture::save_brief(db, &venture_id, &merged, &reason)?;
    db.conn().execute(
        "UPDATE spark_turns SET decision=?2, answer=?3 WHERE id=?1",
        params![turn_id, stored, answer],
    )?;
    Ok(Answered { turn: turn(db, turn_id)?.0, brief: created.then_some(saved) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::*;

    const IDEA_BRIEF: &str = r#"{"name":"","one_liner":"Invoices for plumbers","problem":"Plumbers lose hours on paperwork","target_customer":null,"open_questions":["Who pays?"]}"#;

    #[test]
    fn coverage_is_computed_from_the_brief() {
        let mut b = Brief::default();
        assert!(coverage(&b).iter().all(|t| !t.covered));
        b.target_customer = "Independent plumbers in the UK".into();
        b.problem = "Plumbers lose hours on paperwork".into();
        let c = coverage(&b);
        assert!(c[0].covered);
        assert_eq!(c[1].missing, vec!["market", "competitors"]);
    }

    #[tokio::test]
    async fn interview_loop_versions_the_brief_and_respects_rejection() {
        let db = Db::open_in_memory().unwrap();
        let mock = mock_model(|body| {
            if body.contains("Spark Session interviewer inside StartIt, a founder tool") {
                Some(IDEA_BRIEF.to_string())
            } else if body.contains("You maintain a founder brief") {
                // Drops problem on purpose; the code must restore it.
                Some(r#"{"one_liner":"Invoices for plumbers","target_customer":"Independent plumbers","open_questions":[]}"#.to_string())
            } else {
                Some(r#"```json
{"topic":"customers","question":"Who exactly buys this?","suggestion":"Possibly self-employed plumbers","done":false}
```"#.to_string())
            }
        })
        .await;
        add_provider(&db, &mock.url);
        let v = venture::create(&db, "Pipe Pay", None).unwrap();
        let cancel = CancellationToken::new();

        let first = start(&db, &v.id, "An invoicing app for plumbers who hate paperwork", &cancel).await.unwrap();
        assert_eq!(first.version, 1);
        assert_eq!(first.reason, "initial idea");
        assert_eq!(first.brief.name, "Pipe Pay");
        assert_eq!(first.brief.target_customer, "");
        assert!(start(&db, &v.id, "another idea entirely", &cancel).await.is_err());

        let q = next_question(&db, &v.id, &cancel).await.unwrap().unwrap();
        assert_eq!((q.topic.as_str(), q.decision.as_str()), ("customers", "pending"));
        assert!(!q.model.is_empty());
        // Asking again returns the same pending question.
        assert_eq!(next_question(&db, &v.id, &cancel).await.unwrap().unwrap().id, q.id);

        let rejected = answer(&db, q.id, "reject", None, &cancel).await.unwrap();
        assert!(rejected.brief.is_none());
        assert_eq!(venture::latest(&db, &v.id).unwrap().unwrap().version, 1);
        assert!(answer(&db, q.id, "accept", None, &cancel).await.is_err());

        let q2 = next_question(&db, &v.id, &cancel).await.unwrap().unwrap();
        assert!(answer(&db, q2.id, "modify", Some("  "), &cancel).await.is_err());
        let done = answer(&db, q2.id, "modify", Some("Independent plumbers"), &cancel).await.unwrap();
        let saved = done.brief.unwrap();
        assert_eq!(saved.version, 2);
        assert!(saved.reason.contains("customers"));
        assert_eq!(saved.brief.target_customer, "Independent plumbers");
        assert_eq!(saved.brief.problem, "Plumbers lose hours on paperwork", "erased field must be restored");
        assert_eq!(done.turn.decision, "modified");
        assert_eq!(done.turn.answer.as_deref(), Some("Independent plumbers"));
    }

    #[tokio::test]
    async fn unusable_replies_are_retried_once_then_fail() {
        let db = Db::open_in_memory().unwrap();
        let mock = mock_model(|_| Some("I cannot do that".to_string())).await;
        add_provider(&db, &mock.url);
        let v = venture::create(&db, "X", None).unwrap();
        let err = start(&db, &v.id, "An invoicing app for plumbers", &CancellationToken::new()).await.unwrap_err();
        assert!(err.to_string().contains("usable data"), "{err}");
        assert_eq!(mock.requests().len(), 2, "one retry");
        assert!(venture::latest(&db, &v.id).unwrap().is_none());
    }
}

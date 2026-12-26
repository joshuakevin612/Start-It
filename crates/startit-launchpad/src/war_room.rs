//! War Room: three independent personas critique the brief, then a synthesis.
//! The Liftoff Score is the rounded mean of the three persona scores: a model assessment, not a measurement.
use crate::llm::{self, clean, fence};
use crate::venture::{self, Brief};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use startit_core::db::{now_ms, Db};
use startit_core::{Error, Result};
use tokio_util::sync::CancellationToken;

pub const PERSONAS: [&str; 3] = ["Skeptic", "Champion", "Operator"];

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PersonaReport {
    pub score: u8,
    pub verdict: String,
    pub strengths: Vec<String>,
    pub weaknesses: Vec<String>,
    pub risks: Vec<String>,
    pub blind_spots: Vec<String>,
    pub recommendations: Vec<String>,
    pub pivots: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Synthesis {
    pub summary: String,
    pub critical_blind_spots: Vec<String>,
    pub top_risks: Vec<String>,
    pub pivot_recommendations: Vec<String>,
    pub next_actions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Models {
    pub skeptic: String,
    pub champion: String,
    pub operator: String,
    pub synthesis: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Report {
    pub id: i64,
    pub venture_id: String,
    pub at: i64,
    pub brief_version: i64,
    pub skeptic: PersonaReport,
    pub champion: PersonaReport,
    pub operator: PersonaReport,
    pub synthesis: Synthesis,
    pub liftoff_score: u8,
    pub models: Models,
}

/// Progress for the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Progress {
    Started { brief_version: i64 },
    Persona { persona: String, score: u8, model: String },
    Synthesizing,
}

/// The formula shown in the UI.
pub const FORMULA: &str = "Liftoff Score = rounded mean of the Skeptic, Champion and Operator scores. It is a model assessment of the written brief, not a measurement.";

pub fn liftoff(skeptic: u8, champion: u8, operator: u8) -> u8 {
    ((skeptic as f64 + champion as f64 + operator as f64) / 3.0).round() as u8
}

fn list(v: &serde_json::Value, key: &str) -> Vec<String> {
    let items: Vec<String> = match v.get(key) {
        Some(serde_json::Value::Array(a)) => a
            .iter()
            .filter_map(|i| match i {
                serde_json::Value::String(s) => Some(s.clone()),
                serde_json::Value::Object(_) | serde_json::Value::Number(_) => Some(i.to_string()),
                _ => None,
            })
            .collect(),
        Some(serde_json::Value::String(s)) if !s.trim().is_empty() => vec![s.clone()],
        _ => vec![],
    };
    items.into_iter().map(|s| clean(&s, 600)).filter(|s| !s.is_empty()).take(12).collect()
}

fn text(v: &serde_json::Value, key: &str, max: usize) -> String {
    v.get(key).and_then(|x| x.as_str()).map(|s| clean(s, max)).unwrap_or_default()
}

pub fn parse_persona(v: &serde_json::Value) -> Result<PersonaReport> {
    let score = match v.get("score") {
        Some(serde_json::Value::Number(n)) => n.as_f64(),
        Some(serde_json::Value::String(s)) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
    .filter(|s| s.is_finite())
    .ok_or_else(|| Error::Model("the score is missing or not a number".into()))?;
    let verdict = text(v, "verdict", 800);
    if verdict.is_empty() {
        return Err(Error::Model("the verdict is missing".into()));
    }
    let report = PersonaReport {
        score: score.clamp(0.0, 100.0).round() as u8,
        verdict,
        strengths: list(v, "strengths"),
        weaknesses: list(v, "weaknesses"),
        risks: list(v, "risks"),
        blind_spots: list(v, "blind_spots"),
        recommendations: list(v, "recommendations"),
        pivots: list(v, "pivots"),
    };
    if report.strengths.is_empty() && report.weaknesses.is_empty() && report.risks.is_empty() {
        return Err(Error::Model("the report has no strengths, weaknesses or risks".into()));
    }
    Ok(report)
}

pub fn parse_synthesis(v: &serde_json::Value) -> Result<Synthesis> {
    let s = Synthesis {
        summary: text(v, "summary", 2000),
        critical_blind_spots: list(v, "critical_blind_spots"),
        top_risks: list(v, "top_risks"),
        pivot_recommendations: list(v, "pivot_recommendations"),
        next_actions: list(v, "next_actions"),
    };
    if s.summary.is_empty() {
        return Err(Error::Model("the summary is missing".into()));
    }
    Ok(s)
}

const PERSONA_SHAPE: &str = r#"{"score":0,"verdict":"","strengths":[""],"weaknesses":[""],"risks":[""],"blind_spots":[""],"recommendations":[""],"pivots":[""]}"#;

fn persona_system(persona: &str) -> String {
    let focus = match persona {
        "Skeptic" => "You are the Skeptic. Challenge assumptions, demand, differentiation and viability. Look for why this could fail: unproven demand, weak differentiation, crowded markets, wishful thinking.",
        "Champion" => "You are the Champion. Find the opportunities, strengths, positioning and growth paths. Argue the best honest case for this venture, but only from what the brief supports.",
        _ => "You are the Operator. Judge execution: resources, costs, timeline, feasibility, the first customers and what it takes to deliver. Be concrete about what is hard to do.",
    };
    format!(
        "{focus} You are one of three independent members of a venture War Room inside StartIt. Judge ONLY from the founder brief. \
         Do not invent statistics, market sizes, competitors or facts; where the brief is silent, say so under blind_spots instead of assuming. \
         score is an integer 0-100 for the venture's viability from your point of view. Each list has at most 6 short items. \
         Write for someone who has never run a business: short everyday words and no business jargon. {} \
         Reply with one JSON object and nothing else: {PERSONA_SHAPE}",
        llm::DATA_NOTICE
    )
}

fn synthesis_system() -> String {
    format!(
        "You chair a venture War Room inside StartIt. Three members (Skeptic, Champion, Operator) have each reviewed a founder brief. \
         Synthesize their reports into one balanced assessment. Use only what the reports and the brief say; do not add outside facts or numbers. \
         Write for someone who has never run a business: short everyday words, no business jargon, and never name the members. {} \
         Reply with one JSON object and nothing else: {{\"summary\":\"\",\"critical_blind_spots\":[\"\"],\"top_risks\":[\"\"],\"pivot_recommendations\":[\"\"],\"next_actions\":[\"\"]}}",
        llm::DATA_NOTICE
    )
}

fn brief_user(version: i64, brief: &Brief) -> String {
    format!(
        "Founder brief (version {version}):\n{}",
        fence("brief", &serde_json::to_string_pretty(brief).unwrap_or_default())
    )
}

/// Run the whole War Room. If any call fails nothing is saved.
pub async fn run(
    db: &Db,
    venture_id: &str,
    cancel: &CancellationToken,
    progress: &(dyn Fn(Progress) + Send + Sync),
) -> Result<Report> {
    let current = venture::latest(db, venture_id)?
        .ok_or_else(|| Error::Invalid("this venture has no brief yet; use the Venture page first".into()))?;
    if !current.brief.has_substance() {
        return Err(Error::Invalid("the brief is too empty to review; describe the idea first".into()));
    }
    progress(Progress::Started { brief_version: current.version });
    let user = brief_user(current.version, &current.brief);
    let one = |persona: &'static str| {
        let user = user.clone();
        async move {
            let (report, model) =
                llm::json_call(db, cancel, "Review your idea", &persona_system(persona), &user, 2048, |v| parse_persona(&v)).await?;
            progress(Progress::Persona { persona: persona.into(), score: report.score, model: model.clone() });
            Ok::<_, Error>((report, model))
        }
    };
    let ((skeptic, m1), (champion, m2), (operator, m3)) =
        tokio::try_join!(one("Skeptic"), one("Champion"), one("Operator"))?;

    progress(Progress::Synthesizing);
    let reports = serde_json::json!({"skeptic": skeptic, "champion": champion, "operator": operator});
    let synth_user = format!(
        "{}\n\nThe three reports:\n{}",
        brief_user(current.version, &current.brief),
        fence("reports", &serde_json::to_string_pretty(&reports).unwrap_or_default())
    );
    let (synthesis, m4) =
        llm::json_call(db, cancel, "Sum up the three reviews", &synthesis_system(), &synth_user, 2048, |v| parse_synthesis(&v)).await?;

    let score = liftoff(skeptic.score, champion.score, operator.score);
    let models = Models { skeptic: m1, champion: m2, operator: m3, synthesis: m4 };
    let at = now_ms();
    db.conn().execute(
        "INSERT INTO war_room_reports(venture_id,at,brief_version,skeptic,champion,operator,synthesis,liftoff_score,models)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![
            venture_id,
            at,
            current.version,
            json(&skeptic),
            json(&champion),
            json(&operator),
            json(&synthesis),
            score as i64,
            json(&models)
        ],
    )?;
    let id = db.conn().last_insert_rowid();
    venture::touch(db, venture_id)?;
    Ok(Report {
        id,
        venture_id: venture_id.into(),
        at,
        brief_version: current.version,
        skeptic,
        champion,
        operator,
        synthesis,
        liftoff_score: score,
        models,
    })
}

fn json<T: Serialize>(v: &T) -> String {
    serde_json::to_string(v).unwrap_or_default()
}

fn read_report(r: &rusqlite::Row) -> rusqlite::Result<Report> {
    fn parse<T: serde::de::DeserializeOwned>(r: &rusqlite::Row, i: usize) -> rusqlite::Result<T> {
        let s: String = r.get(i)?;
        serde_json::from_str(&s).map_err(|e| rusqlite::Error::FromSqlConversionFailure(i, rusqlite::types::Type::Text, Box::new(e)))
    }
    Ok(Report {
        id: r.get(0)?,
        venture_id: r.get(1)?,
        at: r.get(2)?,
        brief_version: r.get(3)?,
        skeptic: parse(r, 4)?,
        champion: parse(r, 5)?,
        operator: parse(r, 6)?,
        synthesis: parse(r, 7)?,
        liftoff_score: r.get::<_, i64>(8)?.clamp(0, 100) as u8,
        models: parse(r, 9)?,
    })
}

/// Newest first.
pub fn reports(db: &Db, venture_id: &str) -> Result<Vec<Report>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT id,venture_id,at,brief_version,skeptic,champion,operator,synthesis,liftoff_score,models
         FROM war_room_reports WHERE venture_id=?1 ORDER BY id DESC",
    )?;
    let rows = stmt.query_map([venture_id], read_report)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::*;
    use std::sync::Mutex;

    fn persona_json(score: i64) -> String {
        format!(r#"{{"score":{score},"verdict":"v","strengths":["s"],"weaknesses":["w"],"risks":["r"],"blind_spots":[],"recommendations":["x"],"pivots":[]}}"#)
    }

    fn reply_for(body: &str) -> Option<String> {
        Some(if body.contains("You are the Skeptic") {
            persona_json(40)
        } else if body.contains("You are the Champion") {
            persona_json(81)
        } else if body.contains("You are the Operator") {
            persona_json(60)
        } else {
            r#"{"summary":"Mixed.","critical_blind_spots":["demand"],"top_risks":["r"],"pivot_recommendations":[],"next_actions":["talk to 5 plumbers"]}"#.into()
        })
    }

    fn seeded(db: &Db) -> String {
        let v = venture::create(db, "Acme", None).unwrap();
        venture::save_brief(db, &v.id, &Brief { name: "Acme".into(), one_liner: "Invoices".into(), ..Default::default() }, "initial idea").unwrap();
        v.id
    }

    #[test]
    fn score_is_the_rounded_mean_and_inputs_are_clamped() {
        assert_eq!(liftoff(40, 81, 60), 60); // 60.33
        assert_eq!(liftoff(10, 10, 11), 10); // 10.33
        assert_eq!(liftoff(1, 1, 2), 1);
        assert_eq!(liftoff(1, 2, 2), 2); // 1.67
        let p = parse_persona(&serde_json::json!({"score": 140.4, "verdict": "x", "risks": ["a"]})).unwrap();
        assert_eq!(p.score, 100);
        assert_eq!(parse_persona(&serde_json::json!({"score": "-5", "verdict": "x", "risks": ["a"]})).unwrap().score, 0);
        assert!(parse_persona(&serde_json::json!({"verdict": "x", "risks": ["a"]})).is_err());
        assert!(parse_persona(&serde_json::json!({"score": 5, "verdict": "x"})).is_err());
    }

    #[tokio::test]
    async fn runs_three_personas_and_stores_one_report() {
        let db = Db::open_in_memory().unwrap();
        let mock = mock_model(reply_for).await;
        add_provider(&db, &mock.url);
        let vid = seeded(&db);
        let events = Mutex::new(Vec::new());
        let report = run(&db, &vid, &CancellationToken::new(), &|e| events.lock().unwrap().push(e)).await.unwrap();
        assert_eq!((report.skeptic.score, report.champion.score, report.operator.score), (40, 81, 60));
        assert_eq!(report.liftoff_score, 60);
        assert_eq!(report.brief_version, 1);
        assert_eq!(report.models.synthesis, "mock-model");
        let events = events.into_inner().unwrap();
        assert_eq!(events.iter().filter(|e| matches!(e, Progress::Persona { .. })).count(), 3);
        assert!(matches!(events.last(), Some(Progress::Synthesizing)));
        let stored = reports(&db, &vid).unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].synthesis.next_actions, vec!["talk to 5 plumbers"]);
    }

    #[tokio::test]
    async fn a_failed_persona_saves_nothing() {
        let db = Db::open_in_memory().unwrap();
        let mock = mock_model(|body| if body.contains("You are the Operator") { None } else { reply_for(body) }).await;
        add_provider(&db, &mock.url);
        let vid = seeded(&db);
        assert!(run(&db, &vid, &CancellationToken::new(), &|_| {}).await.is_err());
        assert!(reports(&db, &vid).unwrap().is_empty());
    }

    #[tokio::test]
    async fn needs_a_brief_with_substance() {
        let db = Db::open_in_memory().unwrap();
        let v = venture::create(&db, "Acme", None).unwrap();
        assert!(run(&db, &v.id, &CancellationToken::new(), &|_| {}).await.is_err());
    }
}

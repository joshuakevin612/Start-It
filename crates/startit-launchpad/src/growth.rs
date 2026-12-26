//! Growth tools built on the founder brief and real records: Raise Room documents, Signal drafts,
//! Nightshift (weekly agenda, event radar, comment scout) and analytics.
//! Everything the model writes is a draft the owner reads, edits and sends or posts themselves;
//! the app sends nothing. Found events and discussions are checked against the page they came from.
use crate::llm::{clean, fence, from_value, json_call, json_call_with, DATA_NOTICE};
use crate::prospector::{fetcher, squash, visible_text};
use crate::{crm, leads, venture, war_room};
use reqwest::Url;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use startit_core::db::{now_ms, Db};
use startit_core::{Error, Result};
use tokio_util::sync::CancellationToken;

pub const STATUSES: [&str; 4] = ["draft", "approved", "rejected", "done"];

/// (kind, plain name, what to write)
pub const KINDS: &[(&str, &str, &str)] = &[
    ("raise_summary", "Executive summary", "a one-page executive summary for investors: problem, solution, customer, how it makes money, why now, and what is still unproven"),
    ("raise_memo", "Investment memo", "an investment memorandum with sections: overview, problem, solution, market, business model, competition, risks, and plan"),
    ("raise_deck", "Pitch deck outline", "a pitch deck outline: one numbered slide per line with its title and the two or three points that go on it"),
    ("raise_assumptions", "Business assumptions", "a list of the business and financial assumptions behind this venture, each marked 'stated by the founder' or 'to be validated', with no numbers beyond those in the facts"),
    ("raise_dataroom", "Data room summary", "a data room summary: which documents exist from the facts, which are missing, and what an investor will ask for"),
    ("signal_linkedin", "LinkedIn post", "a LinkedIn post of 80 to 180 words that talks about the problem and invites feedback; plain, honest, no hype, at most three hashtags"),
    ("signal_instagram", "Instagram caption", "an Instagram caption of under 100 words with a short hook and up to five hashtags"),
    ("signal_youtube", "YouTube video script", "a 60 to 90 second YouTube script: hook, problem, idea, call to action; with short scene notes"),
    ("signal_email", "Email sequence", "a three-email cold outreach sequence (day 0, day 3, day 7). Each email has a subject and a short body. Separate the emails with a line of three dashes"),
    ("signal_mail", "Direct-mail copy", "copy for a postcard: headline, three short lines, and a call to action"),
];

pub fn kind_name(kind: &str) -> Option<&'static str> {
    KINDS.iter().find(|k| k.0 == kind).map(|k| k.1)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Item {
    pub id: i64,
    pub venture_id: String,
    pub kind: String,
    pub title: String,
    pub body: String,
    /// draft | approved | rejected | done
    pub status: String,
    pub source_url: Option<String>,
    /// confirmed | partial | unconfirmed for found items; none for written ones
    pub source_check: Option<String>,
    pub created_at: i64,
}

const COLUMNS: &str = "id,venture_id,kind,title,body,status,source_url,source_check,created_at";

fn row(r: &rusqlite::Row) -> rusqlite::Result<Item> {
    Ok(Item {
        id: r.get(0)?, venture_id: r.get(1)?, kind: r.get(2)?, title: r.get(3)?, body: r.get(4)?,
        status: r.get(5)?, source_url: r.get(6)?, source_check: r.get(7)?, created_at: r.get(8)?,
    })
}

/// Items whose kind starts with `prefix`, newest first.
pub fn list(db: &Db, venture_id: &str, prefix: &str) -> Result<Vec<Item>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM growth_items WHERE venture_id=?1 AND kind LIKE ?2 ESCAPE '\\' ORDER BY id DESC"
    ))?;
    let rows = stmt.query_map(params![venture_id, format!("{}%", prefix.replace(['\\', '%'], "").replace('_', "\\_"))], row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn one(db: &Db, id: i64) -> Result<Item> {
    db.conn()
        .query_row(&format!("SELECT {COLUMNS} FROM growth_items WHERE id=?1"), [id], row)
        .optional()?
        .ok_or_else(|| Error::Invalid("that item is no longer here".into()))
}

fn insert(db: &Db, venture_id: &str, kind: &str, title: &str, body: &str, source: Option<(&str, &str)>) -> Result<i64> {
    let conn = db.conn();
    conn.execute(
        "INSERT INTO growth_items(venture_id,kind,title,body,status,source_url,source_check,created_at)
         VALUES(?1,?2,?3,?4,'draft',?5,?6,?7)",
        params![venture_id, kind, title, body, source.map(|s| s.0), source.map(|s| s.1), now_ms()],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn set_status(db: &Db, id: i64, status: &str) -> Result<()> {
    if !STATUSES.contains(&status) {
        return Err(Error::Invalid("unknown status".into()));
    }
    one(db, id)?;
    db.conn().execute("UPDATE growth_items SET status=?2 WHERE id=?1", params![id, status])?;
    Ok(())
}

pub fn edit(db: &Db, id: i64, title: &str, body: &str) -> Result<()> {
    one(db, id)?;
    let (title, body) = (clean(title, 200), clean(body, 20000));
    if title.is_empty() || body.is_empty() {
        return Err(Error::Invalid("the title and the text cannot be empty".into()));
    }
    db.conn().execute("UPDATE growth_items SET title=?2, body=?3 WHERE id=?1", params![id, title, body])?;
    Ok(())
}

pub fn delete(db: &Db, id: i64) -> Result<()> {
    one(db, id)?;
    db.conn().execute("DELETE FROM growth_items WHERE id=?1", [id])?;
    Ok(())
}

// ---------- facts from real records ----------

fn live_url(db: &Db, venture_id: &str) -> Result<Option<String>> {
    Ok(db
        .conn()
        .query_row(
            "SELECT live_url FROM landing_pages WHERE venture_id=?1 AND live_url IS NOT NULL ORDER BY id DESC LIMIT 1",
            [venture_id],
            |r| r.get(0),
        )
        .optional()?)
}

/// What the app actually knows about this venture. The model may use nothing else.
pub fn facts(db: &Db, venture_id: &str) -> Result<String> {
    let v = venture::get(db, venture_id)?;
    let brief = venture::latest(db, venture_id)?
        .filter(|b| b.brief.has_substance())
        .ok_or_else(|| Error::Invalid("describe your idea first, on the Idea page".into()))?;
    let mut out = format!("Venture: {}\nFounder brief: {}\n", v.name, serde_json::to_string(&brief.brief).unwrap_or_default());
    if let Some(r) = war_room::reports(db, venture_id)?.first() {
        out.push_str(&format!(
            "Latest review (a model's opinion of the written idea, not a measurement): Liftoff Score {} of 100. {} Blind spots: {}.\n",
            r.liftoff_score, r.synthesis.summary, r.synthesis.critical_blind_spots.join("; ")
        ));
    }
    let people = leads::count(db, venture_id)?;
    let pipeline: Vec<String> = crm::pipeline(db, venture_id)?.into_iter().map(|(s, n)| format!("{s}: {n}")).collect();
    out.push_str(&format!("People who signed up or were added: {people} ({})\n", pipeline.join(", ")));
    out.push_str(&format!("Live page: {}\n", live_url(db, venture_id)?.as_deref().unwrap_or("not published yet")));
    out.push_str("No revenue, funding, user or growth numbers are recorded. Do not state any.");
    Ok(out)
}

#[derive(Deserialize)]
struct Written {
    #[serde(default)]
    title: String,
    #[serde(default)]
    body: String,
}

/// Write one document or draft (Raise Room or Signal) from the venture's real facts.
pub async fn generate(db: &Db, venture_id: &str, kind: &str, note: &str, cancel: &CancellationToken) -> Result<Item> {
    let (_, name, task) = *KINDS.iter().find(|k| k.0 == kind).ok_or_else(|| Error::Invalid("unknown kind of text".into()))?;
    let facts = facts(db, venture_id)?;
    let system = format!(
        "You write {task}. Use only the facts given. Never invent customers, revenue, funding, user numbers, quotes, dates or links; \
         where something is not known write 'To be filled in' instead. Plain words, no hype. {DATA_NOTICE}\n\
         Reply with only this JSON object: {{\"title\":\"short title\",\"body\":\"the full text, with line breaks as \\n\"}}."
    );
    let ask = format!("{}\n{}", fence("facts", &facts), fence("owner_note", &clean(note, 1000)));
    let (w, _) = json_call(db, cancel, "Write a post or document", &system, &ask, 4096, |v| {
        let w: Written = from_value(v)?;
        if clean(&w.body, 20000).len() < 20 {
            return Err(Error::Model("the text is too short".into()));
        }
        Ok(w)
    })
    .await?;
    let title = if w.title.trim().is_empty() { name.to_string() } else { clean(&w.title, 200) };
    let id = insert(db, venture_id, kind, &title, &clean(&w.body, 20000), None)?;
    one(db, id)
}

// ---------- Nightshift: event radar and comment scout ----------

#[derive(Deserialize)]
struct Found {
    #[serde(default)]
    title: String,
    #[serde(default)]
    source_url: String,
    #[serde(default)]
    evidence: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    draft_comment: String,
}

async fn check_source(f: &crate::moodboard::fetch::Fetcher, url: &Url, title: &str, evidence: &str) -> &'static str {
    let Ok((_, html)) = f.get(url, crate::moodboard::fetch::Kind::Page).await else { return "unconfirmed" };
    let text = squash(&visible_text(&html));
    let quote = squash(evidence);
    let named = squash(title).len() >= 4 && text.contains(&squash(title)[..squash(title).len().min(24)]);
    match (named, quote.len() >= 12 && text.contains(&quote)) {
        (_, true) => "confirmed",
        (true, false) => "partial",
        _ => "unconfirmed",
    }
}

/// Search the web for events ("night_event") or discussions worth joining ("night_comment").
pub async fn discover(db: &Db, venture_id: &str, kind: &str, cancel: &CancellationToken) -> Result<Vec<Item>> {
    let comments = match kind {
        "night_event" => false,
        "night_comment" => true,
        _ => return Err(Error::Invalid("unknown search".into())),
    };
    let facts = facts(db, venture_id)?;
    let known: Vec<String> = list(db, venture_id, kind)?.into_iter().filter_map(|i| i.source_url).collect();
    let task = if comments {
        "find recent public discussions (on LinkedIn, Reddit, Hacker News or forums) where people describe the problem this venture solves, and for each write a short, helpful, honest comment the founder could post: add value, no sales pitch, no links, no claims about the product that the facts do not support"
    } else {
        "find upcoming real conferences, meetups, demo days or competitions that this founder could attend, with the date and place as written on the page"
    };
    let system = format!(
        "You use live web search to {task}. Only list things you actually found in this search; never invent one. \
         Each needs source_url (the page) and evidence (a short sentence copied word for word from that page). \
         Skip the already-known links. {DATA_NOTICE}\n\
         Reply with only a JSON array of at most 6 objects: \
         [{{\"title\":\"...\",\"source_url\":\"https://...\",\"evidence\":\"...\",\"summary\":\"one or two sentences{}\",\"draft_comment\":\"{}\"}}]. Reply [] if nothing real was found.",
        if comments { "" } else { " including date and place" },
        if comments { "the comment" } else { "" }
    );
    let ask = format!("{}\n{}", fence("facts", &facts), fence("known_links", &known.join("\n")));
    let (found, _) = json_call_with(db, cancel, "Search the web for events and conversations", &system, &ask, 4096, true, |v| {
        let list = if v.is_array() { v } else { v.get("items").cloned().unwrap_or_default() };
        from_value::<Vec<Found>>(list)
    })
    .await?;
    let fetcher = fetcher()?;
    let mut keep = Vec::new();
    for f in found.into_iter().take(6) {
        let Ok(url) = Url::parse(f.source_url.trim()) else { continue };
        if !matches!(url.scheme(), "http" | "https") || f.title.trim().is_empty() || known.contains(&url.to_string()) || keep.iter().any(|(_, u): &(Found, Url)| *u == url) {
            continue;
        }
        keep.push((f, url));
    }
    let checks = futures_util::future::join_all(keep.iter().map(|(f, u)| check_source(&fetcher, u, &f.title, &f.evidence))).await;
    let mut out = Vec::new();
    for ((f, url), check) in keep.into_iter().zip(checks) {
        let body = if comments {
            format!("{}\n\nDraft comment (edit it, then post it yourself):\n{}", clean(&f.summary, 500), clean(&f.draft_comment, 1500))
        } else {
            clean(&f.summary, 800)
        };
        let id = insert(db, venture_id, kind, &clean(&f.title, 200), &body, Some((url.as_str(), check)))?;
        out.push(one(db, id)?);
    }
    Ok(out)
}

// ---------- Nightshift: weekly agenda (no model; real records only) ----------

const WEEK_MS: i64 = 7 * 24 * 3600 * 1000;

pub fn agenda(db: &Db, venture_id: &str) -> Result<Vec<String>> {
    let v = venture::get(db, venture_id)?;
    let mut out = Vec::new();
    let has_brief = venture::latest(db, venture_id)?.is_some_and(|b| b.brief.has_substance());
    if !has_brief {
        out.push("Describe your idea so the rest can be built from it.".to_string());
        return Ok(out);
    }
    let stale = venture::stale_items(db, venture_id)?;
    if !stale.is_empty() {
        out.push(format!("Your idea changed after {} thing(s) were made; look them over and redo what is out of date.", stale.len()));
    }
    if war_room::reports(db, venture_id)?.is_empty() {
        out.push("Review your idea: three AI reviewers tell you what is weak and what to do next.".into());
    }
    if live_url(db, venture_id)?.is_none() {
        out.push("Publish your website so people can leave their email.".into());
    }
    let all = leads::list(db, venture_id)?;
    let now = now_ms();
    let new = all.iter().filter(|l| l.stage == "new").count();
    if new > 0 {
        out.push(format!("{new} {} you have not contacted yet.", if new == 1 { "person" } else { "people" }));
    }
    let quiet: Vec<&leads::Lead> = {
        let conn = db.conn();
        all.iter()
            .filter(|l| l.stage == "contacted")
            .filter(|l| {
                let last: Option<i64> = conn.query_row("SELECT max(at) FROM lead_events WHERE lead_id=?1", [l.id], |r| r.get(0)).ok().flatten();
                last.is_some_and(|t| now - t > WEEK_MS)
            })
            .collect()
    };
    if !quiet.is_empty() {
        out.push(format!("{} contacted more than a week ago with no note since: {}. Follow up or record what they said.", quiet.len(), quiet.iter().take(3).map(|l| l.email.as_str()).collect::<Vec<_>>().join(", ")));
    }
    out.extend(waiting(db, venture_id)?.into_iter().map(|w| w.text));
    if out.is_empty() {
        out.push(format!("Nothing is waiting on you for \"{}\". Share your website with a few more people who have the problem.", v.name));
    }
    Ok(out)
}

// ---------- waiting for the owner ----------

/// Something only the owner can decide or do, and the page where they do it.
#[derive(Debug, Serialize)]
pub struct Waiting {
    pub text: String,
    pub view: &'static str,
}

pub fn waiting(db: &Db, venture_id: &str) -> Result<Vec<Waiting>> {
    venture::get(db, venture_id)?;
    let mut out = Vec::new();
    let mut add = |n: usize, one: &str, many: &str, view: &'static str| {
        if n > 0 {
            out.push(Waiting { text: if n == 1 { format!("1 {one}") } else { format!("{n} {many}") }, view });
        }
    };
    let now = now_ms();
    let due = leads::list(db, venture_id)?
        .iter()
        .filter(|l| l.stage != "not_interested" && l.follow_up.is_some_and(|t| t <= now))
        .count();
    add(due, "person to follow up with today", "people to follow up with today", "leads");
    let count = |sql: &str| -> Result<usize> { Ok(db.conn().query_row(sql, [venture_id], |r| r.get::<_, i64>(0))? as usize) };
    add(
        count("SELECT count(*) FROM testimonials WHERE venture_id=?1 AND status='pending'")?,
        "customer quote waits for your decision",
        "customer quotes wait for your decision",
        "testimonials",
    );
    add(
        count("SELECT count(*) FROM growth_items WHERE venture_id=?1 AND status='draft' AND kind NOT LIKE 'raise%'")?,
        "draft to read and approve",
        "drafts to read and approve",
        "share",
    );
    add(
        count("SELECT count(*) FROM growth_items WHERE venture_id=?1 AND status='draft' AND kind LIKE 'raise%'")?,
        "investor document to check",
        "investor documents to check",
        "warroom",
    );
    add(
        count("SELECT count(*) FROM prospects WHERE venture_id=?1 AND status='new'")?,
        "company found that you have not looked at",
        "companies found that you have not looked at",
        "leads",
    );
    Ok(out)
}

// ---------- analytics: counts of real records ----------

#[derive(Debug, Serialize)]
pub struct Analytics {
    pub people: i64,
    pub by_stage: Vec<(String, i64)>,
    /// (week starting, new people) for the last 8 weeks, oldest first.
    pub per_week: Vec<(i64, i64)>,
    pub from_page: i64,
    pub added_by_hand: i64,
    pub testimonials_approved: i64,
    pub companies_found: i64,
    pub companies_confirmed: i64,
    pub drafts: i64,
    pub done: i64,
    /// (stage, times someone was moved into it in the last 30 days).
    pub moves: Vec<(String, i64)>,
}

pub fn analytics(db: &Db, venture_id: &str) -> Result<Analytics> {
    venture::get(db, venture_id)?;
    let all = leads::list(db, venture_id)?;
    let now = now_ms();
    let per_week = (0..8)
        .rev()
        .map(|w| {
            let (from, to) = (now - (w + 1) * WEEK_MS, now - w * WEEK_MS);
            (from, all.iter().filter(|l| l.captured_at > from && l.captured_at <= to).count() as i64)
        })
        .collect();
    let count = |sql: &str| -> Result<i64> { Ok(db.conn().query_row(sql, [venture_id], |r| r.get(0))?) };
    let mut moves = Vec::new();
    for stage in crm::STAGES {
        let n: i64 = db.conn().query_row(
            "SELECT count(*) FROM lead_events e JOIN leads l ON l.id=e.lead_id
             WHERE l.venture_id=?1 AND e.kind='stage' AND e.at>?2 AND e.text LIKE ?3",
            rusqlite::params![venture_id, now - 30 * 24 * 3600 * 1000, format!("% to {}", stage.replace('_', " "))],
            |r| r.get(0),
        )?;
        if n > 0 {
            moves.push((stage.to_string(), n));
        }
    }
    Ok(Analytics {
        moves,
        people: all.len() as i64,
        by_stage: crm::pipeline(db, venture_id)?,
        per_week,
        from_page: all.iter().filter(|l| l.source == "landing").count() as i64,
        added_by_hand: all.iter().filter(|l| l.source != "landing").count() as i64,
        testimonials_approved: count("SELECT count(*) FROM testimonials WHERE venture_id=?1 AND status='approved'")?,
        companies_found: count("SELECT count(*) FROM prospects WHERE venture_id=?1")?,
        companies_confirmed: count("SELECT count(*) FROM prospects WHERE venture_id=?1 AND source_check='confirmed'")?,
        drafts: count("SELECT count(*) FROM growth_items WHERE venture_id=?1 AND status='draft'")?,
        done: count("SELECT count(*) FROM growth_items WHERE venture_id=?1 AND status='done'")?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::*;

    fn with_brief(db: &Db) -> String {
        let v = venture::create(db, "Acme", None).unwrap();
        let b = venture::Brief { name: "Acme".into(), one_liner: "Invoices for plumbers".into(), problem: "Late payments".into(), ..Default::default() };
        venture::save_brief(db, &v.id, &b, "t").unwrap();
        v.id
    }

    #[tokio::test]
    async fn writes_drafts_from_facts_and_manages_them() {
        let db = Db::open_in_memory().unwrap();
        let blank = venture::create(&db, "Empty", None).unwrap();
        let cancel = CancellationToken::new();
        assert!(generate(&db, &blank.id, "raise_summary", "", &cancel).await.is_err());
        let v = with_brief(&db);
        let mock = mock_model(|_| Some(r#"{"title":"One page","body":"Problem: late payments. Funding: To be filled in."}"#.into())).await;
        add_provider(&db, &mock.url);
        assert!(generate(&db, &v, "nonsense", "", &cancel).await.is_err());
        let item = generate(&db, &v, "raise_summary", "keep it short", &cancel).await.unwrap();
        assert_eq!((item.status.as_str(), item.kind.as_str()), ("draft", "raise_summary"));
        let sent = mock.requests().join("");
        assert!(sent.contains("keep it short") && sent.contains("Invoices for plumbers") && sent.contains("Do not state any"));
        edit(&db, item.id, "Edited", "New text").unwrap();
        assert!(edit(&db, item.id, "", "x").is_err());
        set_status(&db, item.id, "approved").unwrap();
        assert!(set_status(&db, item.id, "sent").is_err());
        assert_eq!(list(&db, &v, "raise_").unwrap()[0].title, "Edited");
        assert!(list(&db, &v, "signal_").unwrap().is_empty());
        delete(&db, item.id).unwrap();
        assert!(one(&db, item.id).is_err());
    }

    #[tokio::test]
    async fn found_events_are_checked_against_their_page() {
        let db = Db::open_in_memory().unwrap();
        let v = with_brief(&db);
        let (site, _) = http_server(|p, _| match p {
            "/real" => Some((200, "text/html", vec![], b"<h1>Plumbing Founders Meetup</h1><p>Join us on 5 March in Pune.</p>".to_vec())),
            _ => None,
        })
        .await;
        let reply = serde_json::json!([
            {"title":"Plumbing Founders Meetup","source_url":format!("{site}/real"),"evidence":"Join us on 5 March in Pune.","summary":"5 March, Pune"},
            {"title":"Imaginary Summit","source_url":format!("{site}/missing"),"evidence":"Not a real page quote","summary":"made up"},
            {"title":"Bad link","source_url":"nonsense","evidence":"x","summary":"x"}
        ]);
        let mock = mock_model(move |_| Some(reply.to_string())).await;
        add_search_provider(&db, &mock.url);
        let found = discover(&db, &v, "night_event", &CancellationToken::new()).await.unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!(found.iter().find(|i| i.title.contains("Meetup")).unwrap().source_check.as_deref(), Some("confirmed"));
        assert_eq!(found.iter().find(|i| i.title.contains("Imaginary")).unwrap().source_check.as_deref(), Some("unconfirmed"));
        // The same links are not listed again.
        assert!(discover(&db, &v, "night_event", &CancellationToken::new()).await.unwrap().is_empty());
        assert!(discover(&db, &v, "other", &CancellationToken::new()).await.is_err());
    }

    #[test]
    fn agenda_and_analytics_count_only_real_records() {
        let db = Db::open_in_memory().unwrap();
        let blank = venture::create(&db, "Empty", None).unwrap();
        assert_eq!(agenda(&db, &blank.id).unwrap().len(), 1);
        let v = with_brief(&db);
        let a = agenda(&db, &v).unwrap();
        assert!(a.iter().any(|l| l.contains("Review your idea")) && a.iter().any(|l| l.contains("Publish your website")));
        let id = crm::add(&db, &v, "a@b.co", "A", "").unwrap();
        crm::set_stage(&db, id, "contacted").unwrap();
        db.conn().execute("UPDATE lead_events SET at=at-?1 WHERE lead_id=?2", params![2 * WEEK_MS, id]).unwrap();
        assert!(agenda(&db, &v).unwrap().iter().any(|l| l.contains("more than a week ago") && l.contains("a@b.co")));
        let stats = analytics(&db, &v).unwrap();
        assert_eq!((stats.people, stats.added_by_hand, stats.from_page, stats.companies_found), (1, 1, 0, 0));
        assert_eq!(stats.per_week.len(), 8);
        assert_eq!(stats.per_week.iter().map(|w| w.1).sum::<i64>(), 1);
        assert_eq!(stats.by_stage.iter().find(|s| s.0 == "contacted").unwrap().1, 1);
        assert_eq!(stats.moves, vec![("contacted".to_string(), 1)]);
        assert!(!waiting(&db, &v).unwrap().iter().any(|w| w.text.contains("follow up")));
        crm::set_follow_up(&db, id, Some(now_ms() - 1)).unwrap();
        assert!(waiting(&db, &v).unwrap().iter().any(|w| w.view == "leads" && w.text.contains("1 person to follow up")));
        crm::set_follow_up(&db, id, None).unwrap();
        assert!(waiting(&db, &v).unwrap().is_empty());
        venture::delete(&db, &v).unwrap();
        assert!(list(&db, &v, "").unwrap().is_empty());
    }
}

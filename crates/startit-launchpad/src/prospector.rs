//! Prospector: describe the ideal customer, search the live web for real companies that fit, and
//! check every claim against the page it came from. The model only suggests; the app opens the
//! source page itself. A contact email is kept only when it is written on a page the app opened
//! and belongs to the company's own website. Nothing is guessed or invented.
use crate::llm::{clean, fence, from_value, json_call, json_call_with, DATA_NOTICE};
use crate::moodboard::fetch::{Fetcher, Kind};
use crate::{crm, leads, venture};
use regex::Regex;
use reqwest::Url;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use startit_core::db::{now_ms, Db};
use startit_core::{Error, Result};
use tokio_util::sync::CancellationToken;

pub const MAX_PER_SEARCH: usize = 8;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Icp {
    /// Who they are, in one or two sentences.
    pub who: String,
    /// Size or stage (for example "5 to 50 employees").
    pub size: String,
    /// The problem that makes them need this.
    pub pain: String,
    /// Places or signals where such companies can be found.
    pub where_to_find: String,
    /// Companies or kinds of company to leave out.
    pub avoid: String,
}

impl Icp {
    fn cleaned(mut self) -> Result<Icp> {
        self.who = clean(&self.who, 600);
        self.size = clean(&self.size, 200);
        self.pain = clean(&self.pain, 600);
        self.where_to_find = clean(&self.where_to_find, 600);
        self.avoid = clean(&self.avoid, 400);
        if self.who.is_empty() {
            return Err(Error::Invalid("say who you want to find".into()));
        }
        Ok(self)
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Prospect {
    pub id: i64,
    pub venture_id: String,
    pub company: String,
    pub website: String,
    pub why_fit: String,
    pub source_url: String,
    /// What the source page was said to show.
    pub evidence: String,
    /// confirmed (company and wording found on the page) | partial (company found, wording differs) | unconfirmed
    pub source_check: String,
    pub contact_name: String,
    pub contact_role: String,
    /// The contact's name was found on a page the app opened.
    pub name_on_page: bool,
    /// Only ever an address read from a page the app opened, on the company's own website.
    pub email: Option<String>,
    pub email_page: Option<String>,
    /// new | saved | dismissed
    pub status: String,
    pub lead_id: Option<i64>,
    pub found_at: i64,
}

// ---------- ideal customer ----------

pub fn get_icp(db: &Db, venture_id: &str) -> Result<Option<Icp>> {
    let text: Option<String> = db
        .conn()
        .query_row("SELECT icp FROM prospect_icp WHERE venture_id=?1", [venture_id], |r| r.get(0))
        .optional()?;
    Ok(text.and_then(|t| serde_json::from_str(&t).ok()))
}

pub fn save_icp(db: &Db, venture_id: &str, icp: Icp) -> Result<Icp> {
    venture::get(db, venture_id)?;
    let icp = icp.cleaned()?;
    db.conn().execute(
        "INSERT INTO prospect_icp(venture_id,icp,updated_at) VALUES(?1,?2,?3)
         ON CONFLICT(venture_id) DO UPDATE SET icp=excluded.icp, updated_at=excluded.updated_at",
        params![venture_id, serde_json::to_string(&icp).map_err(|e| Error::Invalid(e.to_string()))?, now_ms()],
    )?;
    Ok(icp)
}

fn brief_text(db: &Db, venture_id: &str) -> Result<String> {
    let v = venture::get(db, venture_id)?;
    let latest = venture::latest(db, venture_id)?;
    match latest {
        Some(b) if b.brief.has_substance() => Ok(format!(
            "Venture: {}\nBrief: {}",
            v.name,
            serde_json::to_string(&b.brief).unwrap_or_default()
        )),
        _ => Err(Error::Invalid("describe your idea first, on the Idea page, so there is something to search for".into())),
    }
}

/// Ask the model to describe the ideal customer from the founder brief. Saved, and editable afterwards.
pub async fn draft_icp(db: &Db, venture_id: &str, cancel: &CancellationToken) -> Result<Icp> {
    let brief = brief_text(db, venture_id)?;
    let system = format!(
        "You describe the ideal first customer for a new venture, using only the founder brief. \
         Be specific enough that someone could recognise a matching company. Do not invent facts about the market. {DATA_NOTICE}\n\
         Reply with only this JSON object: {{\"who\":\"...\",\"size\":\"...\",\"pain\":\"...\",\"where_to_find\":\"...\",\"avoid\":\"...\"}}. \
         Use plain words. Leave a field empty if the brief gives nothing to go on."
    );
    let (icp, _) = json_call(db, cancel, "Describe your ideal customer", &system, &fence("brief", &brief), 1200, |v| from_value::<Icp>(v)?.cleaned()).await?;
    save_icp(db, venture_id, icp)
}

// ---------- search ----------

#[derive(Debug, Deserialize)]
struct RawProspect {
    #[serde(default)]
    company: String,
    #[serde(default)]
    website: String,
    #[serde(default)]
    why_fit: String,
    #[serde(default)]
    source_url: String,
    #[serde(default)]
    evidence: String,
    #[serde(default)]
    contact_name: String,
    #[serde(default)]
    contact_role: String,
}

struct Candidate {
    company: String,
    site: Url,
    site_key: String,
    why_fit: String,
    source: Url,
    evidence: String,
    contact_name: String,
    contact_role: String,
}

/// `example.com` for `https://www.Example.com/about`.
pub fn site_key(url: &Url) -> String {
    url.host_str().unwrap_or("").trim_start_matches("www.").to_ascii_lowercase()
}

fn parse_web_url(raw: &str) -> Option<Url> {
    let raw = raw.trim();
    let text = if raw.contains("://") { raw.to_string() } else { format!("https://{raw}") };
    let url = Url::parse(&text).ok()?;
    let ok = matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some_and(|h| h.contains('.'))
        && url.username().is_empty()
        && url.password().is_none();
    ok.then_some(url)
}

fn parse_candidates(v: serde_json::Value) -> Result<Vec<RawProspect>> {
    let list = if v.is_array() { v } else { v.get("prospects").cloned().unwrap_or(serde_json::Value::Null) };
    let list: Vec<RawProspect> = from_value(list)?;
    Ok(list)
}

fn to_candidate(raw: RawProspect) -> Option<Candidate> {
    let site = parse_web_url(&raw.website)?;
    let source = parse_web_url(&raw.source_url)?;
    let company = clean(&raw.company, 120);
    if company.is_empty() {
        return None;
    }
    Some(Candidate {
        site_key: site_key(&site),
        company,
        site,
        why_fit: clean(&raw.why_fit, 500),
        source,
        evidence: clean(&raw.evidence, 400),
        contact_name: clean(&raw.contact_name, 100),
        contact_role: clean(&raw.contact_role, 100),
    })
}

// ---------- checking against the real page ----------

/// Lowercase letters and digits only, so wording matches across spacing, punctuation and tags.
pub(crate) fn squash(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

pub(crate) fn visible_text(html: &str) -> String {
    let no_code = Regex::new(r"(?is)<(script|style|noscript)[^>]*>.*?</\s*(script|style|noscript)\s*>").expect("regex");
    let tags = Regex::new(r"(?s)<[^>]*>").expect("regex");
    let t = no_code.replace_all(html, " ");
    let t = tags.replace_all(&t, " ");
    t.replace("&nbsp;", " ").replace("&amp;", "&").replace("&#39;", "'").replace("&quot;", "\"")
}

/// Addresses written on a page (plain text or mailto links) that belong to `site_key`'s own domain.
pub fn emails_on_page(html: &str, site_key: &str) -> Vec<String> {
    let re = Regex::new(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}").expect("regex");
    let mut out: Vec<String> = Vec::new();
    for m in re.find_iter(html) {
        let email = m.as_str().trim_matches('.').to_ascii_lowercase();
        let Some((_, domain)) = email.rsplit_once('@') else { continue };
        let own = domain == site_key || domain.ends_with(&format!(".{site_key}"));
        let image = [".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".css", ".js"].iter().any(|e| email.ends_with(e));
        if own && !image && leads::valid_email(&email) && !out.contains(&email) {
            out.push(email);
        }
    }
    out
}

struct Checked {
    source_check: &'static str,
    name_on_page: bool,
    email: Option<String>,
    email_page: Option<String>,
}

async fn check(fetcher: &Fetcher, c: &Candidate) -> Checked {
    let mut out = Checked { source_check: "unconfirmed", name_on_page: false, email: None, email_page: None };
    let mut pages: Vec<(Url, String)> = Vec::new();
    let mut source_text = None;
    if let Ok((url, html)) = fetcher.get(&c.source, Kind::Page).await {
        let text = squash(&visible_text(&html));
        source_text = Some(text);
        pages.push((url, html));
    }
    // The company's own pages: where its public contact details usually are.
    for path in ["", "/contact", "/about"] {
        if let Ok(url) = c.site.join(path) {
            if pages.iter().any(|(u, _)| u == &url) {
                continue;
            }
            if let Ok(p) = fetcher.get(&url, Kind::Page).await {
                pages.push(p);
            }
            if pages.iter().any(|(_, h)| !emails_on_page(h, &c.site_key).is_empty()) {
                break;
            }
        }
    }
    if let Some(text) = &source_text {
        let name = squash(&c.company);
        let brand = c.site_key.split('.').next().map(squash).unwrap_or_default();
        let named = (name.len() >= 2 && text.contains(&name)) || (brand.len() >= 4 && text.contains(&brand));
        let quote = squash(&c.evidence);
        out.source_check = match (named, quote.len() >= 12 && text.contains(&quote)) {
            (true, true) => "confirmed",
            (true, false) => "partial",
            _ => "unconfirmed",
        };
    }
    let person = squash(&c.contact_name);
    if person.len() >= 4 {
        out.name_on_page = pages.iter().any(|(_, h)| squash(&visible_text(h)).contains(&person));
    }
    for (url, html) in &pages {
        if let Some(e) = emails_on_page(html, &c.site_key).into_iter().next() {
            out.email = Some(e);
            out.email_page = Some(url.to_string());
            break;
        }
    }
    out
}

pub(crate) fn fetcher() -> Result<Fetcher> {
    // Debug builds may check local test pages; real builds never reach into this computer or a private network.
    if cfg!(debug_assertions) {
        Fetcher::new()
    } else {
        Fetcher::public_only()
    }
}

/// Search the web for companies that match the ideal customer. Returns the new ones found.
pub async fn search(db: &Db, venture_id: &str, cancel: &CancellationToken) -> Result<Vec<Prospect>> {
    let brief = brief_text(db, venture_id)?;
    let icp = get_icp(db, venture_id)?
        .ok_or_else(|| Error::Invalid("write down who you want to find first".into()))?;
    let known: Vec<String> = list(db, venture_id)?.into_iter().map(|p| p.website).collect();
    let system = format!(
        "You find real companies that match an ideal customer description, using live web search. \
         Only list companies you actually found on the web in this search; never invent a company, address or quote. \
         Each entry needs the company's own website and the web page where you found it (source_url) with a short \
         sentence copied word for word from that page (evidence). Give a contact (name and role) only if a page names that person \
         in that role. Do not give email addresses. Fewer, real results are better than many uncertain ones. \
         Skip the websites already listed as known. {DATA_NOTICE}\n\
         Reply with only a JSON array of at most {MAX_PER_SEARCH} objects: \
         [{{\"company\":\"...\",\"website\":\"https://...\",\"why_fit\":\"one sentence\",\"source_url\":\"https://...\",\"evidence\":\"...\",\"contact_name\":\"\",\"contact_role\":\"\"}}]. \
         Reply with [] if nothing real was found."
    );
    let ask = format!(
        "{}\n{}\n{}",
        fence("brief", &brief),
        fence("ideal_customer", &serde_json::to_string(&icp).unwrap_or_default()),
        fence("known_websites", &known.join("\n")),
    );
    let (raw, _) = json_call_with(db, cancel, "Search the web for companies", &system, &ask, 4096, true, parse_candidates).await?;
    let mut seen: Vec<String> = known.iter().filter_map(|w| parse_web_url(w)).map(|u| site_key(&u)).collect();
    let mut found = Vec::new();
    for c in raw.into_iter().filter_map(to_candidate) {
        if seen.contains(&c.site_key) {
            continue;
        }
        seen.push(c.site_key.clone());
        found.push(c);
        if found.len() >= MAX_PER_SEARCH {
            break;
        }
    }
    let fetcher = fetcher()?;
    let checks = futures_util::future::join_all(found.iter().map(|c| check(&fetcher, c))).await;
    let mut added = Vec::new();
    for (c, k) in found.into_iter().zip(checks) {
        let inserted = db.conn().execute(
            "INSERT OR IGNORE INTO prospects(venture_id,company,website,site_key,why_fit,source_url,evidence,source_check,
               contact_name,contact_role,name_on_page,email,email_page,status,found_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,'new',?14)",
            params![
                venture_id, c.company, c.site.to_string(), c.site_key, c.why_fit, c.source.to_string(), c.evidence,
                k.source_check, c.contact_name, c.contact_role, k.name_on_page, k.email, k.email_page, now_ms()
            ],
        )?;
        if inserted > 0 {
            added.push(db.conn().last_insert_rowid());
        }
    }
    Ok(list(db, venture_id)?.into_iter().filter(|p| added.contains(&p.id)).collect())
}

// ---------- the list ----------

fn row(r: &rusqlite::Row) -> rusqlite::Result<Prospect> {
    Ok(Prospect {
        id: r.get(0)?,
        venture_id: r.get(1)?,
        company: r.get(2)?,
        website: r.get(3)?,
        why_fit: r.get(4)?,
        source_url: r.get(5)?,
        evidence: r.get(6)?,
        source_check: r.get(7)?,
        contact_name: r.get(8)?,
        contact_role: r.get(9)?,
        name_on_page: r.get(10)?,
        email: r.get(11)?,
        email_page: r.get(12)?,
        status: r.get(13)?,
        lead_id: r.get(14)?,
        found_at: r.get(15)?,
    })
}

const COLUMNS: &str = "id,venture_id,company,website,why_fit,source_url,evidence,source_check,contact_name,contact_role,
    name_on_page,email,email_page,status,lead_id,found_at";

pub fn list(db: &Db, venture_id: &str) -> Result<Vec<Prospect>> {
    let conn = db.conn();
    let mut stmt =
        conn.prepare(&format!("SELECT {COLUMNS} FROM prospects WHERE venture_id=?1 ORDER BY found_at DESC, id DESC"))?;
    let rows = stmt.query_map([venture_id], row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn one(db: &Db, id: i64) -> Result<Prospect> {
    db.conn()
        .query_row(&format!("SELECT {COLUMNS} FROM prospects WHERE id=?1"), [id], row)
        .optional()?
        .ok_or_else(|| Error::Invalid("that company is no longer in your list".into()))
}

/// Hide a company from the list. It stays recorded, so a later search does not bring it back.
pub fn dismiss(db: &Db, id: i64) -> Result<()> {
    one(db, id)?;
    db.conn().execute("UPDATE prospects SET status='dismissed' WHERE id=?1 AND status='new'", [id])?;
    Ok(())
}

/// Put a dismissed company back in the list.
pub fn restore(db: &Db, id: i64) -> Result<()> {
    one(db, id)?;
    db.conn().execute("UPDATE prospects SET status='new' WHERE id=?1 AND status='dismissed'", [id])?;
    Ok(())
}

/// Move a company into the people list (CRM). Only possible when a real email was found on its website.
pub fn add_to_people(db: &Db, id: i64) -> Result<i64> {
    let p = one(db, id)?;
    if let Some(lead) = p.lead_id {
        return Ok(lead);
    }
    let Some(email) = p.email.clone() else {
        return Err(Error::Invalid(
            "no email address was found on this company's website, so it cannot be added. Open their website and use the contact form or a link there".into(),
        ));
    };
    let name = if p.contact_name.is_empty() { p.company.clone() } else { format!("{} ({})", p.contact_name, p.company) };
    let note = format!("Found by Prospector. {} Source: {}", p.why_fit, p.source_url);
    let lead = crm::add(db, &p.venture_id, &email, &name, &note)?;
    db.conn().execute("UPDATE prospects SET status='saved', lead_id=?2 WHERE id=?1", params![id, lead])?;
    Ok(lead)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::*;

    fn venture_with_brief(db: &Db) -> String {
        let v = venture::create(db, "Acme", None).unwrap();
        let brief = venture::Brief {
            name: "Acme".into(),
            one_liner: "Invoices for plumbers".into(),
            problem: "Plumbers chase late payments".into(),
            ..Default::default()
        };
        venture::save_brief(db, &v.id, &brief, "test").unwrap();
        v.id
    }

    #[test]
    fn emails_must_be_on_the_page_and_on_the_companys_own_domain() {
        let html = r#"<a href="mailto:Hello@Acme-Plumbing.com">mail</a> sales@other.com logo@2x.acme-plumbing.com.png
            jo@shop.acme-plumbing.com hello@acme-plumbing.com"#;
        assert_eq!(emails_on_page(html, "acme-plumbing.com"), ["hello@acme-plumbing.com", "jo@shop.acme-plumbing.com"]);
        assert!(emails_on_page("no addresses here", "acme-plumbing.com").is_empty());
        assert!(emails_on_page("x@evilacme-plumbing.com", "acme-plumbing.com").is_empty());
    }

    #[test]
    fn deleting_an_idea_removes_its_prospector_data() {
        let db = Db::open_in_memory().unwrap();
        let v = venture_with_brief(&db);
        save_icp(&db, &v, Icp { who: "Plumbers".into(), ..Default::default() }).unwrap();
        db.conn()
            .execute(
                "INSERT INTO prospects(venture_id,company,website,site_key,why_fit,source_url,evidence,source_check,contact_name,contact_role,name_on_page,status,found_at)
                 VALUES(?1,'A','https://a.test','a.test','','https://a.test','','confirmed','','',0,'new',1)",
                [&v],
            )
            .unwrap();
        venture::delete(&db, &v).unwrap();
        assert!(list(&db, &v).unwrap().is_empty());
        assert!(get_icp(&db, &v).unwrap().is_none());
    }

    #[test]
    fn keys_and_urls() {
        let u = parse_web_url("WWW.Acme.com/about").unwrap();
        assert_eq!(site_key(&u), "acme.com");
        assert!(parse_web_url("ftp://acme.com").is_none());
        assert!(parse_web_url("localhost").is_none());
        assert!(parse_web_url("https://user:pw@acme.com").is_none());
        assert_eq!(squash("Acme, Inc. — Plumbing!"), "acmeincplumbing");
    }

    #[test]
    fn ideal_customer_needs_a_description() {
        let db = Db::open_in_memory().unwrap();
        let v = venture_with_brief(&db);
        assert!(save_icp(&db, &v, Icp::default()).is_err());
        let icp = save_icp(&db, &v, Icp { who: " Small plumbing firms ".into(), ..Default::default() }).unwrap();
        assert_eq!(get_icp(&db, &v).unwrap().unwrap(), icp);
        assert_eq!(icp.who, "Small plumbing firms");
    }

    #[tokio::test]
    async fn finds_checks_and_never_invents_contacts() {
        let db = Db::open_in_memory().unwrap();
        let v = venture_with_brief(&db);
        // Local test pages stand in for the live web.
        let (site, _) = http_server(|path, _| {
            let page = match path {
                "/" | "/contact" => "<h1>Acme Plumbing</h1><p>Call us. Email info@acme-test.example</p>",
                "/source" => "<p>Acme Plumbing is a family firm that serves 40 homes a week. Owner: Dana Reyes.</p>",
                "/other" => "<p>An unrelated page.</p>",
                _ => return None,
            };
            Some((200, "text/html", vec![], page.as_bytes().to_vec()))
        })
        .await;
        let reply = serde_json::json!([
            {"company":"Acme Plumbing","website":site,"why_fit":"Plumbing firm","source_url":format!("{site}/source"),
             "evidence":"a family firm that serves 40 homes a week","contact_name":"Dana Reyes","contact_role":"Owner"},
            {"company":"Ghost Pipes","website":"https://ghost-pipes.invalid","why_fit":"Made up","source_url":format!("{site}/other"),
             "evidence":"a quote that is not on the page","contact_name":"Nobody Real","contact_role":"CEO"},
            {"company":"Bad Link","website":"nonsense","why_fit":"x","source_url":"also nonsense","evidence":"x"}
        ]);
        let mock = mock_model(move |_| Some(format!("```json\n{reply}\n```"))).await;
        add_search_provider(&db, &mock.url);
        let cancel = CancellationToken::new();
        assert!(search(&db, &v, &cancel).await.is_err(), "needs an ideal customer first");
        save_icp(&db, &v, Icp { who: "Plumbing firms".into(), ..Default::default() }).unwrap();
        let found = search(&db, &v, &cancel).await.unwrap();
        assert_eq!(found.len(), 2, "the entry with unusable links is dropped");
        let acme = found.iter().find(|p| p.company == "Acme Plumbing").unwrap();
        assert_eq!(acme.source_check, "confirmed");
        assert!(acme.name_on_page, "the owner's name is on the source page");
        assert!(acme.email.is_none(), "an address on another domain than the website is not accepted");
        let ghost = found.iter().find(|p| p.company == "Ghost Pipes").unwrap();
        assert_eq!(ghost.source_check, "unconfirmed");
        assert!(!ghost.name_on_page);
        assert!(ghost.email.is_none());
        // The same site is never listed twice, and the request asked the provider to search.
        assert!(search(&db, &v, &cancel).await.unwrap().is_empty());
        assert_eq!(list(&db, &v).unwrap().len(), 2);
        assert!(mock.requests().iter().any(|r| r.contains("web_search_options") || r.contains("mock-search")));
        // No email, so it cannot become a person in the list.
        assert!(add_to_people(&db, acme.id).is_err());
        dismiss(&db, ghost.id).unwrap();
        assert_eq!(list(&db, &v).unwrap().iter().find(|p| p.id == ghost.id).unwrap().status, "dismissed");
        restore(&db, ghost.id).unwrap();
    }

    #[test]
    fn a_company_with_a_found_email_can_be_added_to_people_once() {
        let db = Db::open_in_memory().unwrap();
        let v = venture_with_brief(&db);
        let insert = |site: &str, email: Option<&str>| {
            db.conn()
                .execute(
                    "INSERT INTO prospects(venture_id,company,website,site_key,why_fit,source_url,evidence,source_check,
                       contact_name,contact_role,name_on_page,email,email_page,status,found_at)
                     VALUES(?1,'Acme Plumbing',?2,?2,'Fits','https://acme.test/s','q','confirmed','Dana','Owner',1,?3,'https://acme.test/contact','new',1)",
                    params![v, site, email],
                )
                .unwrap();
            db.conn().last_insert_rowid()
        };
        let with = insert("acme.test", Some("office@acme.test"));
        let without = insert("other.test", None);
        let lead = add_to_people(&db, with).unwrap();
        assert_eq!(add_to_people(&db, with).unwrap(), lead, "adding twice does not add a second person");
        assert_eq!(leads::count(&db, &v).unwrap(), 1);
        assert_eq!(one(&db, with).unwrap().status, "saved");
        assert!(add_to_people(&db, without).is_err());
        assert!(add_to_people(&db, 9999).is_err());
    }

    #[tokio::test]
    async fn needs_a_search_capable_model() {
        let db = Db::open_in_memory().unwrap();
        let v = venture_with_brief(&db);
        let mock = mock_model(|_| Some("[]".into())).await;
        add_provider(&db, &mock.url); // model "mock-model" cannot search
        save_icp(&db, &v, Icp { who: "Anyone".into(), ..Default::default() }).unwrap();
        let err = search(&db, &v, &CancellationToken::new()).await.unwrap_err().to_string();
        assert!(err.contains("cannot search the web"), "{err}");
        assert!(mock.requests().is_empty());
    }

    #[tokio::test]
    async fn drafts_an_ideal_customer_from_the_brief() {
        let db = Db::open_in_memory().unwrap();
        let blank = venture::create(&db, "Empty", None).unwrap();
        assert!(draft_icp(&db, &blank.id, &CancellationToken::new()).await.is_err());
        let v = venture_with_brief(&db);
        let mock = mock_model(|_| Some(r#"{"who":"Small plumbing firms","size":"2-10 staff","pain":"late payments","where_to_find":"trade directories","avoid":""}"#.into())).await;
        add_provider(&db, &mock.url);
        let icp = draft_icp(&db, &v, &CancellationToken::new()).await.unwrap();
        assert_eq!(icp.size, "2-10 staff");
        assert_eq!(get_icp(&db, &v).unwrap().unwrap(), icp);
    }
}

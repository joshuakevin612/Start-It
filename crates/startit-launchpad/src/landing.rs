//! Landing page generator: the model writes the copy as validated JSON; HTML is rendered
//! deterministically in Rust (see `render`). Every change keeps a revision.
use crate::llm::{self, clean, fence};
use crate::moodboard::{self, css::Tokens};
use crate::render::{self, Site};
use crate::venture::{self, Brief};
use regex::Regex;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use startit_core::db::{now_ms, Db};
use startit_core::{Error, Result};
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Hero {
    pub headline: String,
    pub subheadline: String,
    pub cta_label: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Feature {
    pub title: String,
    pub body: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Faq {
    pub q: String,
    pub a: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FinalCta {
    pub headline: String,
    pub cta_label: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Form {
    pub heading: String,
    pub button_label: String,
    pub collect_name: bool,
    pub collect_message: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Content {
    pub title: String,
    pub meta_description: String,
    pub hero: Hero,
    pub problem: String,
    pub features: Vec<Feature>,
    pub how_it_works: Vec<String>,
    pub faq: Vec<Faq>,
    pub final_cta: FinalCta,
    pub form: Form,
}

fn need(label: &str, s: &mut String, max: usize) -> Result<()> {
    *s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.is_empty() {
        return Err(Error::Invalid(format!("{label} is empty")));
    }
    if s.chars().count() > max {
        return Err(Error::Invalid(format!("{label} is longer than {max} characters")));
    }
    Ok(())
}

impl Content {
    /// Normalize whitespace and check the shape. Nothing is silently truncated.
    pub fn validated(mut self) -> Result<Content> {
        need("title", &mut self.title, 90)?;
        need("meta_description", &mut self.meta_description, 220)?;
        need("hero.headline", &mut self.hero.headline, 160)?;
        need("hero.subheadline", &mut self.hero.subheadline, 400)?;
        need("hero.cta_label", &mut self.hero.cta_label, 40)?;
        need("problem", &mut self.problem, 1500)?;
        if !(3..=6).contains(&self.features.len()) {
            return Err(Error::Invalid(format!("there must be 3 to 6 features, not {}", self.features.len())));
        }
        for f in &mut self.features {
            need("feature title", &mut f.title, 120)?;
            need("feature body", &mut f.body, 600)?;
        }
        if self.how_it_works.len() > 6 {
            return Err(Error::Invalid("how_it_works has more than 6 steps".into()));
        }
        for s in &mut self.how_it_works {
            need("how_it_works step", s, 300)?;
        }
        if self.faq.len() > 8 {
            return Err(Error::Invalid("faq has more than 8 questions".into()));
        }
        for f in &mut self.faq {
            need("faq question", &mut f.q, 200)?;
            need("faq answer", &mut f.a, 800)?;
        }
        need("final_cta.headline", &mut self.final_cta.headline, 160)?;
        need("final_cta.cta_label", &mut self.final_cta.cta_label, 40)?;
        need("form.heading", &mut self.form.heading, 200)?;
        need("form.button_label", &mut self.form.button_label, 40)?;
        Ok(self)
    }

    /// Read model output, which may nest steps as objects.
    pub fn from_model(mut v: serde_json::Value) -> Result<Content> {
        if let Some(inner) = v.get("content").filter(|c| c.is_object()).cloned() {
            v = inner;
        }
        if let Some(steps) = v.get_mut("how_it_works").and_then(|s| s.as_array_mut()) {
            for step in steps.iter_mut() {
                if let Some(o) = step.as_object() {
                    let order = ["title", "name", "step", "text", "description", "body", "detail"];
                    let mut parts: Vec<&str> = order.iter().filter_map(|k| o.get(*k).and_then(|x| x.as_str())).collect();
                    if parts.is_empty() {
                        parts = o.values().filter_map(|x| x.as_str()).collect();
                    }
                    let joined = parts.join(": ");
                    *step = serde_json::Value::String(joined);
                }
            }
        }
        llm::from_value::<Content>(v)?.validated()
    }

    fn all_text(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }
}

/// Reject copy that makes up proof the founder never gave: testimonials, customer counts,
/// logos, awards, prices. A phrase is allowed when the brief (or the user's own instruction) uses it.
/// This is a best-effort guard on top of the prompt, not a guarantee.
pub fn invented_claims(content: &Content, allowed_text: &str) -> Vec<String> {
    let re = Regex::new(
        r"(?i)(testimonial|trusted by|as seen (?:in|on)|award[- ]winning|\b\d[\d,.]*\s*\+?\s*(?:customers|users|clients|companies|teams|downloads|reviews|businesses)\b|[$€£]\s?\d[\d,.]*)",
    )
    .expect("valid regex");
    let allowed = allowed_text.to_lowercase();
    let mut found: Vec<String> = re
        .find_iter(&content.all_text())
        .map(|m| m.as_str().to_string())
        .filter(|m| !allowed.contains(&m.to_lowercase()))
        .collect();
    found.dedup();
    found
}

#[derive(Debug, Clone, Serialize)]
pub struct LandingPage {
    pub id: i64,
    pub venture_id: String,
    pub brief_version: i64,
    pub design_profile_id: Option<i64>,
    pub slug: String,
    pub content: Content,
    pub created_at: i64,
    pub updated_at: i64,
    pub vercel_project: Option<String>,
    pub live_url: Option<String>,
    pub deployed_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Revision {
    pub id: i64,
    pub at: i64,
    pub instruction: String,
    pub content: Content,
}

const PAGE_COLS: &str = "id,venture_id,brief_version,design_profile_id,slug,content,created_at,updated_at,vercel_project,live_url,deployed_at";

fn row(r: &rusqlite::Row) -> rusqlite::Result<LandingPage> {
    let content: String = r.get(5)?;
    Ok(LandingPage {
        id: r.get(0)?,
        venture_id: r.get(1)?,
        brief_version: r.get(2)?,
        design_profile_id: r.get(3)?,
        slug: r.get(4)?,
        content: serde_json::from_str(&content)
            .map_err(|e| rusqlite::Error::FromSqlConversionFailure(5, rusqlite::types::Type::Text, Box::new(e)))?,
        created_at: r.get(6)?,
        updated_at: r.get(7)?,
        vercel_project: r.get(8)?,
        live_url: r.get(9)?,
        deployed_at: r.get(10)?,
    })
}

/// The venture's landing page, if one was generated.
pub fn get(db: &Db, venture_id: &str) -> Result<Option<LandingPage>> {
    Ok(db
        .conn()
        .query_row(
            &format!("SELECT {PAGE_COLS} FROM landing_pages WHERE venture_id=?1 ORDER BY id DESC LIMIT 1"),
            [venture_id],
            row,
        )
        .optional()?)
}

pub fn get_by_id(db: &Db, id: i64) -> Result<LandingPage> {
    db.conn()
        .query_row(&format!("SELECT {PAGE_COLS} FROM landing_pages WHERE id=?1"), [id], row)
        .optional()?
        .ok_or_else(|| Error::Invalid("unknown landing page".into()))
}

pub fn slugify(name: &str) -> String {
    let mut slug = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
    }
    let slug: String = slug.trim_end_matches('-').chars().take(40).collect();
    let slug = slug.trim_end_matches('-').to_string();
    if slug.is_empty() { "startit-site".into() } else { slug }
}

/// The address used for sitemap, robots and canonical tags: the live URL when known,
/// otherwise the address Vercel would normally assign (a guess until the first deploy).
pub fn base_url(page: &LandingPage) -> (String, bool) {
    match page.live_url.as_deref().filter(|u| !u.trim().is_empty()) {
        Some(url) => (url.trim_end_matches('/').to_string(), true),
        None => (format!("https://{}.vercel.app", page.slug), false),
    }
}

fn write_revision(db: &Db, page_id: i64, content: &Content, instruction: &str) -> Result<()> {
    db.conn().execute(
        "INSERT INTO landing_revisions(page_id,at,content,instruction) VALUES(?1,?2,?3,?4)",
        params![page_id, now_ms(), serde_json::to_string(content).unwrap_or_default(), clean(instruction, 500)],
    )?;
    Ok(())
}

const CONTENT_SHAPE: &str = r#"{"title":"","meta_description":"","hero":{"headline":"","subheadline":"","cta_label":""},"problem":"","features":[{"title":"","body":""}],"how_it_works":["step"],"faq":[{"q":"","a":""}],"final_cta":{"headline":"","cta_label":""},"form":{"heading":"","button_label":"","collect_name":true,"collect_message":false}}"#;

fn rules() -> String {
    format!(
        "Hard rules: use ONLY facts from the founder brief. NEVER invent testimonials, customer or user counts, metrics, logos, press mentions, awards, \
         partners, ratings or prices that are not in the brief. If the brief gives no price, do not mention one. The product may not exist yet, so do not say it \
         is available or launched unless the brief says so; the call to action should invite interest, such as joining a list or asking for early access. \
         Write plain, specific copy for the target customer, with no hype words and no placeholders. title is at most 70 characters, meta_description at most 160. \
         features has 3 to 6 items, how_it_works at most 5 short steps, faq at most 5 questions that the brief can honestly answer (leave the list empty if it cannot). \
         form.collect_name and form.collect_message are booleans. {} Reply with one JSON object and nothing else, exactly this shape: {CONTENT_SHAPE}",
        llm::DATA_NOTICE
    )
}

fn gen_system() -> String {
    format!("You are the landing-page copywriter inside StartIt. Write the content for a one-page site that collects email leads for the venture. {}", rules())
}

fn edit_system() -> String {
    format!(
        "You edit the content of an existing landing page inside StartIt. Apply the user's instruction to the current content and return the FULL updated content. \
         Change only what the instruction asks for. {}",
        rules()
    )
}

fn brief_text(b: &Brief) -> String {
    serde_json::to_string_pretty(b).unwrap_or_default()
}

fn parse_checked(allowed: String) -> impl Fn(serde_json::Value) -> Result<Content> {
    move |v| {
        let content = Content::from_model(v).map_err(|e| Error::Model(e.to_string()))?;
        let claims = invented_claims(&content, &allowed);
        if claims.is_empty() {
            Ok(content)
        } else {
            Err(Error::Model(format!(
                "the copy contains claims that are not in the brief ({}); remove them",
                claims.join(", ")
            )))
        }
    }
}

/// Generate (or regenerate) the page from the latest brief.
pub async fn generate(db: &Db, venture_id: &str, profile_id: Option<i64>, cancel: &CancellationToken) -> Result<LandingPage> {
    let v = venture::get(db, venture_id)?;
    let current = venture::latest(db, venture_id)?
        .ok_or_else(|| Error::Invalid("this venture has no brief yet; use the Venture page first".into()))?;
    if !current.brief.has_substance() {
        return Err(Error::Invalid("the brief is too empty to write a page from; describe the idea first".into()));
    }
    if let Some(id) = profile_id {
        moodboard::get(db, id)?;
    }
    let text = brief_text(&current.brief);
    let user = format!("Founder brief (version {}):\n{}", current.version, fence("brief", &text));
    let (content, _model) = llm::json_call(db, cancel, "Write your website", &gen_system(), &user, 4096, parse_checked(text)).await?;
    let now = now_ms();
    let existing = get(db, venture_id)?;
    let id = match existing {
        Some(page) => {
            db.conn().execute(
                "UPDATE landing_pages SET brief_version=?2, design_profile_id=?3, content=?4, updated_at=?5 WHERE id=?1",
                params![page.id, current.version, profile_id, serde_json::to_string(&content).unwrap_or_default(), now],
            )?;
            page.id
        }
        None => {
            db.conn().execute(
                "INSERT INTO landing_pages(venture_id,brief_version,design_profile_id,slug,content,created_at,updated_at)
                 VALUES(?1,?2,?3,?4,?5,?6,?6)",
                params![
                    venture_id,
                    current.version,
                    profile_id,
                    slugify(&v.name),
                    serde_json::to_string(&content).unwrap_or_default(),
                    now
                ],
            )?;
            db.conn().last_insert_rowid()
        }
    };
    write_revision(db, id, &content, "generated")?;
    get_by_id(db, id)
}

fn store(db: &Db, id: i64, content: &Content, why: &str) -> Result<LandingPage> {
    db.conn().execute(
        "UPDATE landing_pages SET content=?2, updated_at=?3 WHERE id=?1",
        params![id, serde_json::to_string(content).unwrap_or_default(), now_ms()],
    )?;
    write_revision(db, id, content, why)?;
    get_by_id(db, id)
}

/// Apply a natural-language instruction.
pub async fn edit_with_instruction(db: &Db, page_id: i64, instruction: &str, cancel: &CancellationToken) -> Result<LandingPage> {
    let instruction = clean(instruction, 1000);
    if instruction.is_empty() {
        return Err(Error::Invalid("say what should change".into()));
    }
    let page = get_by_id(db, page_id)?;
    let brief = venture::latest(db, &page.venture_id)?.map(|b| brief_text(&b.brief)).unwrap_or_default();
    let user = format!(
        "Founder brief:\n{}\n\nCurrent page content:\n{}\n\nInstruction:\n{}",
        fence("brief", &brief),
        fence("content", &serde_json::to_string_pretty(&page.content).unwrap_or_default()),
        fence("instruction", &instruction)
    );
    let allowed = format!("{brief}\n{instruction}");
    let (content, _) = llm::json_call(db, cancel, "Change your website", &edit_system(), &user, 4096, parse_checked(allowed)).await?;
    store(db, page_id, &content, &instruction)
}

/// Direct edits made by the user. The user's own words are not checked for claims.
pub fn save_content(db: &Db, page_id: i64, content: Content) -> Result<LandingPage> {
    get_by_id(db, page_id)?;
    let content = content.validated()?;
    store(db, page_id, &content, "edited by you")
}

pub fn set_design(db: &Db, page_id: i64, profile_id: Option<i64>) -> Result<LandingPage> {
    get_by_id(db, page_id)?;
    if let Some(id) = profile_id {
        moodboard::get(db, id)?;
    }
    db.conn().execute(
        "UPDATE landing_pages SET design_profile_id=?2, updated_at=?3 WHERE id=?1",
        params![page_id, profile_id, now_ms()],
    )?;
    get_by_id(db, page_id)
}

/// Newest first.
pub fn revisions(db: &Db, page_id: i64) -> Result<Vec<Revision>> {
    let conn = db.conn();
    let mut stmt =
        conn.prepare("SELECT id,at,instruction,content FROM landing_revisions WHERE page_id=?1 ORDER BY id DESC LIMIT 100")?;
    let rows = stmt.query_map([page_id], |r| {
        let content: String = r.get(3)?;
        Ok(Revision {
            id: r.get(0)?,
            at: r.get(1)?,
            instruction: r.get(2)?,
            content: serde_json::from_str(&content)
                .map_err(|e| rusqlite::Error::FromSqlConversionFailure(3, rusqlite::types::Type::Text, Box::new(e)))?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn restore(db: &Db, page_id: i64, revision_id: i64) -> Result<LandingPage> {
    let revision = revisions(db, page_id)?
        .into_iter()
        .find(|r| r.id == revision_id)
        .ok_or_else(|| Error::Invalid("unknown revision".into()))?;
    store(db, page_id, &revision.content, &format!("restored revision #{revision_id}"))
}

/// Record a deployment. Called by the deploy integration once a deployment is confirmed live.
pub fn record_deployment(db: &Db, page_id: i64, vercel_project: &str, live_url: &str) -> Result<()> {
    db.conn().execute(
        "UPDATE landing_pages SET vercel_project=?2, live_url=?3, deployed_at=?4 WHERE id=?1",
        params![page_id, vercel_project, live_url, now_ms()],
    )?;
    Ok(())
}

fn tokens_for(db: &Db, page: &LandingPage) -> Result<Option<Tokens>> {
    Ok(match page.design_profile_id {
        Some(id) => moodboard::find(db, id)?.map(|p| p.tokens),
        None => None,
    })
}

fn site(db: &Db, page: &LandingPage) -> Result<Site> {
    let (base_url, canonical) = base_url(page);
    Ok(Site { name: venture::get(db, &page.venture_id)?.name, base_url, canonical })
}

/// The page as one HTML document for the sandboxed preview.
pub fn preview_html(db: &Db, page: &LandingPage) -> Result<String> {
    let html = render::index_html(&page.content, tokens_for(db, page)?.as_ref(), &site(db, page)?);
    Ok(render::with_quotes(html, &crate::testimonials::approved(db, &page.venture_id)?))
}

/// The files to deploy: (path, bytes). This is the crate's own type because the Vercel client
/// in startit-devops did not exist when this was written; the deploy integration converts it.
pub fn site_files(db: &Db, page: &LandingPage) -> Result<Vec<(String, Vec<u8>)>> {
    let site = site(db, page)?;
    let tokens = tokens_for(db, page)?;
    let html = render::with_quotes(
        render::index_html(&page.content, tokens.as_ref(), &site),
        &crate::testimonials::approved(db, &page.venture_id)?,
    );
    let package = serde_json::json!({
        "name": page.slug, "private": true, "type": "module",
        "dependencies": {"@vercel/blob": BLOB_SDK_RANGE},
    });
    Ok(vec![
        ("index.html".into(), html.into_bytes()),
        ("sitemap.xml".into(), render::sitemap_xml(&site.base_url).into_bytes()),
        ("robots.txt".into(), render::robots_txt(&site.base_url).into_bytes()),
        ("api/lead.js".into(), LEAD_FUNCTION.as_bytes().to_vec()),
        ("package.json".into(), serde_json::to_vec_pretty(&package).unwrap_or_default()),
        ("testimonial.html".into(), render::share_html(tokens.as_ref(), &site.name).into_bytes()),
        ("api/testimonial.js".into(), crate::testimonials::FUNCTION.as_bytes().to_vec()),
    ])
}

/// Private blob stores need @vercel/blob 2.3 or newer.
pub const BLOB_SDK_RANGE: &str = "^2.3.0";

/// The environment variable of a read-write token. Only needed when the owner connects a store by hand;
/// a store that StartIt connects gives the site `BLOB_STORE_ID` and an OIDC token instead.
pub const BLOB_TOKEN_ENV: &str = "BLOB_READ_WRITE_TOKEN";

/// The Vercel Function that receives the form. It stores one JSON object per lead in a
/// private Vercel Blob store under `leads/`, and records no IP address or user agent.
pub const LEAD_FUNCTION: &str = r#"// Receives the landing page form and stores one JSON object per lead in a PRIVATE Vercel Blob store.
// Needs a private Blob store connected to this project and @vercel/blob >= 2.3. The SDK signs in by itself:
// with the OIDC token and BLOB_STORE_ID that Vercel adds when the store is connected, or else with a
// BLOB_READ_WRITE_TOKEN variable. No credential is passed here.
import { put } from '@vercel/blob';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

function readBody(req) {
  const body = req.body;
  if (body && typeof body === 'object') return body;
  if (typeof body === 'string') {
    try {
      return JSON.parse(body);
    } catch {
      return Object.fromEntries(new URLSearchParams(body));
    }
  }
  return {};
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }
  const wantsJson = String(req.headers.accept || '').includes('application/json');
  const finish = (status, error, redirect) => {
    if (wantsJson) return res.status(status).json(error ? { ok: false, error } : { ok: true });
    res.statusCode = 303;
    res.setHeader('Location', redirect);
    return res.end();
  };

  const data = readBody(req);
  // Honeypot: real visitors never see this field. Pretend it worked.
  if (text(data.company_website, 200)) return finish(200, null, '/?subscribed=1');

  const email = text(data.email, 255).toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) {
    return finish(400, 'Please enter a valid email address.', '/?error=1');
  }
  const page = text(data.page, 200);
  const lead = {
    email,
    name: text(data.name, 200),
    message: text(data.message, 2000),
    captured_at: new Date().toISOString(),
    page: page.startsWith('/') ? page : '/',
  };
  try {
    await put(`leads/${Date.now()}.json`, JSON.stringify(lead), {
      access: 'private',
      addRandomSuffix: true,
      contentType: 'application/json',
    });
  } catch {
    return finish(500, 'Could not save your details. Please try again.', '/?error=1');
  }
  return finish(200, null, '/?subscribed=1');
}
"#;

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::testutil::*;

    pub fn sample() -> Content {
        Content {
            title: "Pipe Pay: invoices for plumbers".into(),
            meta_description: "Send invoices from your phone.".into(),
            hero: Hero { headline: "Invoice in a minute".into(), subheadline: "Built for plumbers.".into(), cta_label: "Join the list".into() },
            problem: "Paperwork eats evenings.".into(),
            features: (1..=3).map(|i| Feature { title: format!("Feature {i}"), body: "Does a thing.".into() }).collect(),
            how_it_works: vec!["Add the job".into(), "Send the invoice".into()],
            faq: vec![Faq { q: "Is it live?".into(), a: "Not yet.".into() }],
            final_cta: FinalCta { headline: "Be first".into(), cta_label: "Get updates".into() },
            form: Form { heading: "Leave your email".into(), button_label: "Notify me".into(), collect_name: true, collect_message: false },
        }
    }

    fn content_json(c: &Content) -> String {
        serde_json::to_string(c).unwrap()
    }

    fn seeded(db: &Db) -> String {
        let v = venture::create(db, "Pipe Pay!", None).unwrap();
        let brief = Brief { name: "Pipe Pay".into(), one_liner: "Invoices for plumbers".into(), pricing: "From $9 a month".into(), ..Default::default() };
        venture::save_brief(db, &v.id, &brief, "initial idea").unwrap();
        v.id
    }

    #[test]
    fn validation_checks_shape_and_normalizes_whitespace() {
        let mut c = sample();
        c.title = "  Pipe   Pay ".into();
        assert_eq!(c.validated().unwrap().title, "Pipe Pay");
        let mut c = sample();
        c.features.truncate(2);
        assert!(c.validated().is_err());
        let mut c = sample();
        c.hero.headline = "x".repeat(161);
        assert!(c.validated().unwrap_err().to_string().contains("hero.headline"));
        let mut c = sample();
        c.form.button_label = " ".into();
        assert!(c.validated().is_err());
        let v = serde_json::json!({"content": {"title":"T","meta_description":"M","hero":{"headline":"H","subheadline":"S","cta_label":"C"},
            "problem":"P","features":[{"title":"a","body":"b"},{"title":"a","body":"b"},{"title":"a","body":"b"}],
            "how_it_works":[{"title":"One","text":"do it"}],"faq":[],"final_cta":{"headline":"F","cta_label":"G"},
            "form":{"heading":"H","button_label":"B","collect_name":false,"collect_message":true}}});
        let c = Content::from_model(v).unwrap();
        assert_eq!(c.how_it_works, vec!["One: do it"]);
        assert!(c.form.collect_message);
    }

    #[test]
    fn invented_claims_are_caught_unless_the_brief_says_them() {
        let mut c = sample();
        assert!(invented_claims(&c, "").is_empty());
        c.hero.subheadline = "Trusted by 2,000+ plumbers".into();
        c.features[0].body = "Only $19 a month. Award-winning.".into();
        let claims = invented_claims(&c, "");
        assert!(claims.iter().any(|m| m.to_lowercase().contains("trusted by")), "{claims:?}");
        assert!(claims.iter().any(|m| m.contains("$19")));
        assert!(claims.iter().any(|m| m.to_lowercase().contains("award")));
        assert!(invented_claims(&c, "price: $19 a month").iter().all(|m| !m.contains("$19")));
    }

    #[tokio::test]
    async fn generates_revises_and_restores() {
        let db = Db::open_in_memory().unwrap();
        let good = sample();
        let mut edited = good.clone();
        edited.hero.headline = "Invoice in seconds".into();
        let (g, e) = (content_json(&good), content_json(&edited));
        let mock = mock_model(move |body| {
            Some(if body.contains("You edit the content") { e.clone() } else { g.clone() })
        })
        .await;
        add_provider(&db, &mock.url);
        let vid = seeded(&db);
        let cancel = CancellationToken::new();

        let page = generate(&db, &vid, None, &cancel).await.unwrap();
        assert_eq!(page.slug, "pipe-pay");
        assert_eq!(page.brief_version, 1);
        assert_eq!(page.content.hero.headline, "Invoice in a minute");
        assert_eq!(revisions(&db, page.id).unwrap().len(), 1);

        let page2 = edit_with_instruction(&db, page.id, "punchier headline", &cancel).await.unwrap();
        assert_eq!(page2.content.hero.headline, "Invoice in seconds");
        let revs = revisions(&db, page.id).unwrap();
        assert_eq!((revs.len(), revs[0].instruction.as_str()), (2, "punchier headline"));

        let mut direct = page2.content.clone();
        direct.problem = "My own words.".into();
        let page3 = save_content(&db, page.id, direct).unwrap();
        assert_eq!(page3.content.problem, "My own words.");
        assert!(save_content(&db, page.id, Content::default()).is_err());

        let first = revs.last().unwrap().id;
        let back = restore(&db, page.id, first).unwrap();
        assert_eq!(back.content, good);
        assert_eq!(revisions(&db, page.id).unwrap()[0].instruction, format!("restored revision #{first}"));
        assert!(restore(&db, page.id, 9999).is_err());

        // Regenerating updates the same page.
        let again = generate(&db, &vid, None, &cancel).await.unwrap();
        assert_eq!(again.id, page.id);
        assert_eq!(get(&db, &vid).unwrap().unwrap().id, page.id);
    }

    #[tokio::test]
    async fn invented_testimonials_are_rejected_and_nothing_is_saved() {
        let db = Db::open_in_memory().unwrap();
        let mut bad = sample();
        bad.hero.subheadline = "Loved by 5,000 customers".into();
        let b = content_json(&bad);
        let mock = mock_model(move |_| Some(b.clone())).await;
        add_provider(&db, &mock.url);
        let vid = seeded(&db);
        let err = generate(&db, &vid, None, &CancellationToken::new()).await.unwrap_err();
        assert!(err.to_string().contains("not in the brief"), "{err}");
        assert!(get(&db, &vid).unwrap().is_none());
    }

    #[tokio::test]
    async fn site_files_are_complete() {
        let db = Db::open_in_memory().unwrap();
        let good = content_json(&sample());
        let mock = mock_model(move |_| Some(good.clone())).await;
        add_provider(&db, &mock.url);
        let vid = seeded(&db);
        let page = generate(&db, &vid, None, &CancellationToken::new()).await.unwrap();
        let files = site_files(&db, &page).unwrap();
        let names: Vec<&str> = files.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, vec!["index.html", "sitemap.xml", "robots.txt", "api/lead.js", "package.json", "testimonial.html", "api/testimonial.js"]);
        let get_file = |n: &str| String::from_utf8(files.iter().find(|(f, _)| f == n).unwrap().1.clone()).unwrap();
        assert!(get_file("sitemap.xml").contains("https://pipe-pay.vercel.app/"));
        let pkg: serde_json::Value = serde_json::from_str(&get_file("package.json")).unwrap();
        assert_eq!(pkg["dependencies"]["@vercel/blob"], BLOB_SDK_RANGE);
        let lead = get_file("api/lead.js");
        assert!(lead.contains("access: 'private'"));
        assert!(!lead.contains("process.env") && !lead.contains("token,"), "the SDK signs in by itself; no credential is passed");
        record_deployment(&db, page.id, "pipe-pay", "https://pipe-pay-abc.vercel.app/").unwrap();
        let live = get_by_id(&db, page.id).unwrap();
        let files = site_files(&db, &live).unwrap();
        assert!(String::from_utf8_lossy(&files[0].1).contains("rel=\"canonical\" href=\"https://pipe-pay-abc.vercel.app/\""));
    }

    #[test]
    fn slugs() {
        assert_eq!(slugify("  Pipe Pay!! "), "pipe-pay");
        assert_eq!(slugify("***"), "startit-site");
        assert!(slugify(&"a".repeat(80)).len() <= 40);
    }
}

//! Testimonials: people send them through the published page's share link (or the owner types in
//! one they were given), the owner approves or rejects, and only approved ones go on the page.
use crate::blob::BlobClient;
use crate::leads::{self, SyncReport};
use crate::llm::clean;
use crate::venture;
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use startit_core::db::{now_ms, Db};
use startit_core::{Error, Result};

pub const PREFIX: &str = "testimonials/";
/// Files handled per sync, so a flood of junk cannot stall the app.
const BATCH: usize = 100;

/// Drop invisible direction overrides that can make a quote read differently from what is stored.
fn visible(s: &str) -> String {
    s.chars().filter(|c| !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')).collect()
}

/// The serverless function behind testimonial.html.
pub const FUNCTION: &str = r#"// Stores one testimonial per file in the same PRIVATE Vercel Blob store as the sign-ups.
// Nothing is shown on the site until the owner approves it in StartIt and publishes again.
import { put } from '@vercel/blob';

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }
  let data = req.body;
  if (typeof data === 'string') data = Object.fromEntries(new URLSearchParams(data));
  data = data || {};
  // Honeypot: real visitors never see this field. Pretend it worked.
  if (text(data.company_website, 200)) return res.status(200).json({ ok: true });
  const item = {
    quote: text(data.quote, 600),
    name: text(data.name, 100),
    role: text(data.role, 100),
    consent: data.consent === 'yes',
    captured_at: new Date().toISOString(),
  };
  if (/https?:\/\/|www\./i.test(`${item.quote} ${item.name} ${item.role}`)) {
    return res.status(400).json({ ok: false, error: 'Please leave out web links.' });
  }
  if (!item.quote || !item.name || !item.consent) {
    return res.status(400).json({ ok: false, error: 'Please fill in your words and name, and tick the box.' });
  }
  try {
    await put(`testimonials/${Date.now()}.json`, JSON.stringify(item), {
      access: 'private',
      addRandomSuffix: true,
      contentType: 'application/json',
    });
  } catch {
    return res.status(500).json({ ok: false, error: 'Could not save it. Please try again.' });
  }
  return res.status(200).json({ ok: true });
}
"#;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Testimonial {
    pub id: i64,
    pub name: String,
    pub role: String,
    pub quote: String,
    /// pending | approved | rejected
    pub status: String,
    /// form | manual
    pub source: String,
    pub created_at: i64,
}

pub fn list(db: &Db, venture_id: &str) -> Result<Vec<Testimonial>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT id,name,role,quote,status,source,created_at FROM testimonials
         WHERE venture_id=?1 ORDER BY created_at DESC, id DESC",
    )?;
    let rows = stmt.query_map([venture_id], |r| {
        Ok(Testimonial {
            id: r.get(0)?,
            name: r.get(1)?,
            role: r.get(2)?,
            quote: r.get(3)?,
            status: r.get(4)?,
            source: r.get(5)?,
            created_at: r.get(6)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// (name, role, quote) of what may be published, oldest first.
pub fn approved(db: &Db, venture_id: &str) -> Result<Vec<(String, String, String)>> {
    Ok(list(db, venture_id)?
        .into_iter()
        .rev()
        .filter(|t| t.status == "approved")
        .map(|t| (t.name, t.role, t.quote))
        .collect())
}

/// One the owner was given directly. `consent`: the person agreed it may be published.
pub fn add(db: &Db, venture_id: &str, name: &str, role: &str, quote: &str, consent: bool) -> Result<()> {
    venture::get(db, venture_id)?;
    let (name, role, quote) = (clean(&visible(name), 100), clean(&visible(role), 100), clean(&visible(quote), 600));
    if name.is_empty() || quote.is_empty() {
        return Err(Error::Invalid("write both their words and their name".into()));
    }
    if !consent {
        return Err(Error::Invalid("ask them first: you need their permission to publish their words".into()));
    }
    db.conn().execute(
        "INSERT INTO testimonials(venture_id,name,role,quote,status,source,created_at)
         VALUES(?1,?2,?3,?4,'pending','manual',?5)",
        params![venture_id, name, role, quote, now_ms()],
    )?;
    Ok(())
}

pub fn set_status(db: &Db, id: i64, status: &str) -> Result<()> {
    if !["pending", "approved", "rejected"].contains(&status) {
        return Err(Error::Invalid(format!("unknown status: {status}")));
    }
    if db.conn().execute("UPDATE testimonials SET status=?1 WHERE id=?2", params![status, id])? == 0 {
        return Err(Error::Invalid("that testimonial no longer exists".into()));
    }
    Ok(())
}

pub fn delete(db: &Db, id: i64) -> Result<()> {
    let mut guard = db.conn();
    let tx = guard.transaction()?;
    tx.execute(
        "INSERT OR IGNORE INTO handled_signups(external_id,venture_id)
         SELECT external_id,venture_id FROM testimonials WHERE id=?1 AND external_id IS NOT NULL",
        [id],
    )?;
    tx.execute("DELETE FROM testimonials WHERE id=?1", [id])?;
    tx.commit()?;
    Ok(())
}

/// Validate and store one submitted file. Always arrives as pending.
fn import_json(db: &Db, venture_id: &str, external_id: &str, bytes: &[u8]) -> Result<leads::Imported> {
    let owner: Option<String> = db
        .conn()
        .query_row(
            "SELECT venture_id FROM testimonials WHERE external_id=?1
             UNION SELECT venture_id FROM handled_signups WHERE external_id=?1",
            [external_id],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(owner) = owner {
        return if owner == venture_id {
            Ok(leads::Imported::Duplicate)
        } else {
            Err(Error::Invalid(format!("{external_id} already belongs to another venture")))
        };
    }
    let v: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| Error::Invalid("not valid JSON".into()))?;
    if v.get("consent").and_then(|c| c.as_bool()) != Some(true) {
        return Err(Error::Invalid("no permission to publish was given".into()));
    }
    let quote = visible(&leads::text_field(&v, "quote", 600, true)?);
    let name = visible(&leads::text_field(&v, "name", 100, true)?);
    let role = visible(&leads::text_field(&v, "role", 100, false)?);
    if quote.is_empty() || name.is_empty() {
        return Err(Error::Invalid("the words or the name are empty".into()));
    }
    let captured = leads::text_field(&v, "captured_at", 40, true)?;
    let at = leads::parse_time(&captured).ok_or_else(|| Error::Invalid("captured_at is not a valid time".into()))?;
    db.conn().execute(
        "INSERT INTO testimonials(venture_id,name,role,quote,status,source,created_at,external_id)
         VALUES(?1,?2,?3,?4,'pending','form',?5,?6)",
        params![venture_id, name, role, quote, at, external_id],
    )?;
    Ok(leads::Imported::New)
}

/// Bring new submissions in from the Blob store and remove the stored copies. Bad files stay.
pub async fn sync(db: &Db, venture_id: &str, client: &BlobClient) -> Result<SyncReport> {
    let items = client.list(PREFIX).await?;
    let mut report = SyncReport { listed: items.len(), ..Default::default() };
    let mut safe = Vec::new();
    let files: Vec<_> = items.iter().filter(|i| i.pathname.ends_with(".json")).collect();
    if files.len() > BATCH {
        report.skipped.push(format!("{} more are waiting; click the button again", files.len() - BATCH));
    }
    for item in files.into_iter().take(BATCH) {
        let outcome = match client.download(item).await {
            Ok(bytes) => import_json(db, venture_id, &item.pathname, &bytes),
            Err(e) => Err(e),
        };
        match outcome {
            Ok(done) => {
                match done {
                    leads::Imported::New => report.imported += 1,
                    leads::Imported::Duplicate => report.duplicates += 1,
                }
                safe.push(item.url.clone());
            }
            Err(e) => report.skipped.push(format!("{}: {e}", item.pathname)),
        }
    }
    if !safe.is_empty() {
        // What was imported is already saved; a failed clean-up is retried by the next sync.
        match client.delete(&safe).await {
            Ok(()) => report.deleted = safe.len(),
            Err(e) => report.skipped.push(format!("the copies on Vercel could not be removed yet: {e}")),
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_approved_ones_reach_the_page_and_deleted_ones_stay_deleted() {
        let db = Db::open_in_memory().unwrap();
        let v = venture::create(&db, "A", None).unwrap();
        assert!(add(&db, &v.id, "Ann", "", "Great", false).is_err());
        add(&db, &v.id, "Ann", "Plumber", "Great <b>", true).unwrap();
        let file = br#"{"name":"Bo","quote":"Nice","consent":true,"captured_at":"2026-03-01T10:00:00Z"}"#;
        assert_eq!(import_json(&db, &v.id, "testimonials/1.json", file).unwrap(), leads::Imported::New);
        assert!(import_json(&db, &v.id, "testimonials/2.json", br#"{"name":"C","quote":"x","captured_at":"2026-03-01T10:00:00Z"}"#).is_err());
        assert!(approved(&db, &v.id).unwrap().is_empty(), "everything starts as waiting");
        let all = list(&db, &v.id).unwrap();
        let ann = all.iter().find(|t| t.name == "Ann").unwrap().id;
        let bo = all.iter().find(|t| t.name == "Bo").unwrap().id;
        set_status(&db, ann, "approved").unwrap();
        assert!(set_status(&db, ann, "live").is_err());
        let html = crate::render::with_quotes("<section class=\"join\"".into(), &approved(&db, &v.id).unwrap());
        assert!(html.contains("Great &lt;b&gt;") && html.contains("Ann, Plumber") && !html.contains("Nice"));
        delete(&db, bo).unwrap();
        assert_eq!(import_json(&db, &v.id, "testimonials/1.json", file).unwrap(), leads::Imported::Duplicate);
        assert_eq!(list(&db, &v.id).unwrap().len(), 1);
    }
}

//! Leads: importing the JSON objects the landing page stored in Vercel Blob, listing them,
//! and exporting CSV. Only real, validated submissions are ever stored.
use crate::blob::{BlobClient, LEAD_PREFIX};
use regex::Regex;
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use startit_core::db::Db;
use startit_core::{Error, Result};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Lead {
    pub id: i64,
    pub venture_id: String,
    pub source: String,
    pub email: String,
    pub name: String,
    pub message: String,
    pub captured_at: i64,
    pub external_id: Option<String>,
    pub stage: String,
    pub tags: String,
    pub follow_up: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Imported {
    New,
    Duplicate,
}

// ---------- dates ----------

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// `2026-01-31T10:20:30.123Z` (or with a +hh:mm offset) to milliseconds since the Unix epoch.
pub(crate) fn valid_email(email: &str) -> bool {
    email.chars().count() <= 254
        && Regex::new(r"^[^\s@<>,;:?&]+@[^\s@<>,;:?&]+\.[^\s@<>,;:?&]+$").is_ok_and(|r| r.is_match(email))
}

pub fn parse_time(s: &str) -> Option<i64> {
    let re = Regex::new(r"^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:[Zz]|([+-])(\d{2}):(\d{2}))$").ok()?;
    let c = re.captures(s.trim())?;
    let n = |i: usize| c.get(i).and_then(|m| m.as_str().parse::<i64>().ok());
    let (y, mo, d, h, mi, se) = (n(1)?, n(2)?, n(3)?, n(4)?, n(5)?, n(6)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 60 || !(1970..=2200).contains(&y) {
        return None;
    }
    let frac = c.get(7).map(|m| format!("{:0<3}", &m.as_str()[..m.as_str().len().min(3)]).parse::<i64>().unwrap_or(0)).unwrap_or(0);
    let mut ms = (days_from_civil(y, mo, d) * 86_400 + h * 3600 + mi * 60 + se) * 1000 + frac;
    if let Some(sign) = c.get(8) {
        let off = (n(9)? * 3600 + n(10)? * 60) * 1000;
        ms += if sign.as_str() == "+" { -off } else { off };
    }
    Some(ms)
}

pub fn iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let (y, m, d) = civil_from_days(secs.div_euclid(86_400));
    let rem = secs.rem_euclid(86_400);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

// ---------- import ----------

pub(crate) fn text_field(v: &serde_json::Value, key: &str, max: usize, required: bool) -> Result<String> {
    match v.get(key) {
        Some(serde_json::Value::String(s)) => {
            let s = s.trim().to_string();
            if s.chars().count() > max {
                Err(Error::Invalid(format!("{key} is longer than {max} characters")))
            } else if s.chars().any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t') {
                Err(Error::Invalid(format!("{key} contains control characters")))
            } else {
                Ok(s)
            }
        }
        None | Some(serde_json::Value::Null) if !required => Ok(String::new()),
        _ => Err(Error::Invalid(format!("{key} is missing or not text"))),
    }
}

/// Validate and store one lead object. `external_id` is the blob pathname, so the same blob is never imported twice.
pub fn import_json(db: &Db, venture_id: &str, external_id: &str, bytes: &[u8]) -> Result<Imported> {
    if let Some(owner) = db
        .conn()
        .query_row("SELECT venture_id FROM leads WHERE external_id=?1", [external_id], |r| r.get::<_, String>(0))
        .optional()?
    {
        return if owner == venture_id {
            Ok(Imported::Duplicate)
        } else {
            Err(Error::Invalid(format!("{external_id} already belongs to another venture")))
        };
    }
    let handled: i64 = db.conn().query_row(
        "SELECT count(*) FROM handled_signups WHERE external_id=?1 AND venture_id=?2",
        params![external_id, venture_id],
        |r| r.get(0),
    )?;
    if handled > 0 {
        return Ok(Imported::Duplicate);
    }
    let v: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| Error::Invalid("not valid JSON".into()))?;
    if !v.is_object() {
        return Err(Error::Invalid("not a JSON object".into()));
    }
    let email = text_field(&v, "email", 254, true)?.to_lowercase();
    if !valid_email(&email) {
        return Err(Error::Invalid("email is not valid".into()));
    }
    let name = text_field(&v, "name", 200, false)?;
    let message = text_field(&v, "message", 2000, false)?;
    let captured = text_field(&v, "captured_at", 40, true)?;
    let captured_at = parse_time(&captured).ok_or_else(|| Error::Invalid("captured_at is not a valid time".into()))?;
    // The same person signing up again (or one added by hand) stays one entry.
    let known: Option<i64> = db
        .conn()
        .query_row(
            "SELECT id FROM leads WHERE venture_id=?1 AND email=?2 ORDER BY id LIMIT 1",
            params![venture_id, email],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(lead_id) = known {
        let mut guard = db.conn();
        let tx = guard.transaction()?;
        tx.execute(
            "INSERT INTO lead_events(lead_id,at,kind,text) VALUES(?1,?2,'note',?3)",
            params![lead_id, captured_at, format!("Signed up on your landing page. {message}").trim()],
        )?;
        tx.execute("INSERT INTO handled_signups(external_id,venture_id) VALUES(?1,?2)", params![external_id, venture_id])?;
        tx.commit()?;
        return Ok(Imported::Duplicate);
    }
    let raw = serde_json::json!({"email": email, "name": name, "message": message, "captured_at": captured});
    db.conn().execute(
        "INSERT INTO leads(venture_id,source,email,name,message,captured_at,external_id,raw)
         VALUES(?1,'landing',?2,?3,?4,?5,?6,?7)",
        params![venture_id, email, name, message, captured_at, external_id, raw.to_string()],
    )?;
    Ok(Imported::New)
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct SyncReport {
    pub listed: usize,
    pub imported: usize,
    pub duplicates: usize,
    /// One line per blob that was skipped, with the reason. These are never deleted.
    pub skipped: Vec<String>,
    pub deleted: usize,
}

/// Pull new leads from the Blob store. With `delete_after`, blobs that are safely stored here
/// (imported now or earlier) are removed from the store; skipped ones are left alone.
pub async fn sync(db: &Db, venture_id: &str, client: &BlobClient, delete_after: bool) -> Result<SyncReport> {
    let items = client.list(LEAD_PREFIX).await?;
    let mut report = SyncReport { listed: items.len(), ..Default::default() };
    let mut safe = Vec::new();
    for item in items.iter().filter(|i| i.pathname.ends_with(".json")) {
        let outcome = match client.download(item).await {
            Ok(bytes) => import_json(db, venture_id, &item.pathname, &bytes),
            Err(e) => Err(e),
        };
        match outcome {
            Ok(Imported::New) => {
                report.imported += 1;
                safe.push(item.url.clone());
            }
            Ok(Imported::Duplicate) => {
                report.duplicates += 1;
                safe.push(item.url.clone());
            }
            Err(e) => report.skipped.push(format!("{}: {e}", item.pathname)),
        }
    }
    if delete_after && !safe.is_empty() {
        client.delete(&safe).await?;
        report.deleted = safe.len();
    }
    Ok(report)
}

/// Import from several stores (the main one, then the optional backup one) and add the reports up.
/// A store that fails stops the run with its error only if it is the first; a failing backup
/// store is reported in `skipped` so the main store's leads are still kept.
pub async fn sync_stores(db: &Db, venture_id: &str, clients: &[&BlobClient], delete_after: bool) -> Result<SyncReport> {
    let mut total = SyncReport::default();
    for (i, client) in clients.iter().enumerate() {
        match sync(db, venture_id, client, delete_after).await {
            Ok(r) => {
                total.listed += r.listed;
                total.imported += r.imported;
                total.duplicates += r.duplicates;
                total.deleted += r.deleted;
                total.skipped.extend(r.skipped);
            }
            Err(e) if i == 0 => return Err(e),
            Err(e) => total.skipped.push(format!("backup store: {e}")),
        }
    }
    Ok(total)
}

// ---------- read ----------

/// Newest first.
pub fn list(db: &Db, venture_id: &str) -> Result<Vec<Lead>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT id,venture_id,source,email,name,message,captured_at,external_id,stage,tags,follow_up FROM leads
         WHERE venture_id=?1 ORDER BY captured_at DESC, id DESC",
    )?;
    let rows = stmt.query_map([venture_id], |r| {
        Ok(Lead {
            id: r.get(0)?,
            venture_id: r.get(1)?,
            source: r.get(2)?,
            email: r.get(3)?,
            name: r.get(4)?,
            message: r.get(5)?,
            captured_at: r.get(6)?,
            external_id: r.get(7)?,
            stage: r.get(8)?,
            tags: r.get(9)?,
            follow_up: r.get(10)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn count(db: &Db, venture_id: &str) -> Result<i64> {
    Ok(db.conn().query_row("SELECT count(*) FROM leads WHERE venture_id=?1", [venture_id], |r| r.get(0))?)
}

fn cell(s: &str) -> String {
    // Spreadsheet apps run text that starts with these as formulas.
    let s = if s.starts_with(['=', '+', '-', '@', '\t', '\r']) { format!("'{s}") } else { s.to_string() };
    if s.contains([',', '"', '\n', '\r']) { format!("\"{}\"", s.replace('"', "\"\"")) } else { s }
}

/// CSV with a UTF-8 byte order mark so Excel reads it correctly.
pub fn to_csv(leads: &[Lead]) -> String {
    let mut out = String::from("\u{feff}captured_at,email,name,message,source,stage,tags\r\n");
    for l in leads {
        out.push_str(&format!(
            "{},{},{},{},{},{},{}\r\n",
            iso(l.captured_at),
            cell(&l.email),
            cell(&l.name),
            cell(&l.message),
            cell(&l.source),
            cell(&l.stage),
            cell(&l.tags)
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::*;
    use crate::venture;

    #[test]
    fn dates_round_trip() {
        assert_eq!(parse_time("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_time("2026-03-01T10:20:30.5Z").map(iso).unwrap(), "2026-03-01T10:20:30Z");
        assert_eq!(parse_time("2026-03-01T12:00:00+02:00"), parse_time("2026-03-01T10:00:00Z"));
        assert_eq!(iso(parse_time("2024-02-29T23:59:59Z").unwrap()), "2024-02-29T23:59:59Z");
        assert!(parse_time("yesterday").is_none() && parse_time("2026-13-01T00:00:00Z").is_none());
    }

    fn lead(email: &str) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({"email": email, "name": "Ann", "message": "Hi, =there", "captured_at": "2026-03-01T10:00:00.000Z", "page": "/"})).unwrap()
    }

    #[test]
    fn imports_validate_and_dedupe() {
        let db = Db::open_in_memory().unwrap();
        let v = venture::create(&db, "A", None).unwrap();
        let other = venture::create(&db, "B", None).unwrap();
        assert_eq!(import_json(&db, &v.id, "leads/1.json", &lead("Ann@Example.com")).unwrap(), Imported::New);
        assert_eq!(import_json(&db, &v.id, "leads/1.json", &lead("ann@example.com")).unwrap(), Imported::Duplicate);
        assert!(import_json(&db, &other.id, "leads/1.json", &lead("x@y.co")).is_err());
        for bad in [
            &b"not json"[..],
            br#"[1]"#,
            br#"{"email":"nope","captured_at":"2026-03-01T10:00:00Z"}"#,
            br#"{"email":"a@b.co"}"#,
            br#"{"email":"a@b.co","captured_at":"2026-03-01T10:00:00Z","name":5}"#,
        ] {
            assert!(import_json(&db, &v.id, "leads/bad.json", bad).is_err(), "{}", String::from_utf8_lossy(bad));
        }
        let all = list(&db, &v.id).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!((all[0].email.as_str(), all[0].source.as_str()), ("ann@example.com", "landing"));
        assert_eq!(count(&db, &v.id).unwrap(), 1);
        assert_eq!(count(&db, &other.id).unwrap(), 0);
    }

    #[test]
    fn csv_quotes_and_neutralizes_formulas() {
        let db = Db::open_in_memory().unwrap();
        let v = venture::create(&db, "A", None).unwrap();
        import_json(&db, &v.id, "leads/1.json", &lead("ann@example.com")).unwrap();
        let mut l = list(&db, &v.id).unwrap();
        l[0].name = "=HYPERLINK(\"x\")".into();
        let csv = to_csv(&l);
        assert!(csv.starts_with("\u{feff}captured_at,email,name,message,source,stage,tags\r\n"));
        assert!(csv.contains("2026-03-01T10:00:00Z,ann@example.com,\"'=HYPERLINK(\"\"x\"\")\",\"Hi, =there\",landing,new,\r\n"), "{csv}");
    }

    #[tokio::test]
    async fn sync_imports_dedupes_skips_bad_and_deletes_only_safe_ones() {
        let db = Db::open_in_memory().unwrap();
        let v = venture::create(&db, "A", None).unwrap();
        import_json(&db, &v.id, "leads/old.json", &lead("old@example.com")).unwrap();
        let base = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let b = base.clone();
        let (url, log) = http_server(move |path, _| {
            let base = b.lock().unwrap().clone();
            let item = |n: &str| serde_json::json!({"url": format!("{base}/blob/{n}"), "pathname": format!("leads/{n}"), "size": 1, "uploadedAt": "x"});
            match path {
                p if p.starts_with("/?") => Some((200, "application/json", vec![], serde_json::to_vec(&serde_json::json!({"blobs":[item("old.json"), item("new.json"), item("bad.json"), item("note.txt")],"hasMore":false})).unwrap())),
                "/blob/old.json" => Some((200, "application/json", vec![], lead("old@example.com"))),
                "/blob/new.json" => Some((200, "application/json", vec![], lead("new@example.com"))),
                "/blob/bad.json" => Some((200, "application/json", vec![], b"{}".to_vec())),
                "/delete" => Some((200, "application/json", vec![], b"{}".to_vec())),
                _ => None,
            }
        })
        .await;
        *base.lock().unwrap() = url.clone();
        let client = BlobClient::new(&url, "vercel_blob_rw_abc_secret").unwrap();
        let report = sync(&db, &v.id, &client, true).await.unwrap();
        assert_eq!((report.listed, report.imported, report.duplicates, report.deleted), (4, 1, 1, 2));
        assert_eq!(report.skipped.len(), 1);
        assert!(report.skipped[0].starts_with("leads/bad.json"));
        let delete_body = log.lock().unwrap().iter().find(|l| l.starts_with("POST /delete")).cloned().unwrap();
        assert!(delete_body.contains("new.json") && delete_body.contains("old.json") && !delete_body.contains("bad.json"));
        // Running again imports nothing new.
        let again = sync(&db, &v.id, &client, false).await.unwrap();
        assert_eq!((again.imported, again.duplicates, again.deleted), (0, 2, 0));
        assert_eq!(count(&db, &v.id).unwrap(), 2);
    }

    #[tokio::test]
    async fn sync_stores_imports_from_both_stores_and_survives_a_failing_backup() {
        let db = Db::open_in_memory().unwrap();
        let v = venture::create(&db, "A", None).unwrap();
        async fn store(name: &'static str, email: &'static str) -> (String, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
            let base = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
            let b = base.clone();
            let (url, log) = http_server(move |path, _| {
                let base = b.lock().unwrap().clone();
                match path {
                    p if p.starts_with("/?") => Some((200, "application/json", vec![], serde_json::to_vec(&serde_json::json!({"blobs":[{"url": format!("{base}/blob/{name}"), "pathname": format!("leads/{name}"), "size": 1, "uploadedAt": "x"}],"hasMore":false})).unwrap())),
                    p if p == format!("/blob/{name}") => Some((200, "application/json", vec![], lead(email))),
                    _ => None,
                }
            })
            .await;
            *base.lock().unwrap() = url.clone();
            (url, log)
        }
        let (a, _) = store("a.json", "a@example.com").await;
        let (b, _) = store("b.json", "b@example.com").await;
        let main = BlobClient::new(&a, "vercel_blob_rw_one_secret").unwrap();
        let backup = BlobClient::new(&b, "vercel_blob_rw_two_secret").unwrap();
        let report = sync_stores(&db, &v.id, &[&main, &backup], false).await.unwrap();
        assert_eq!((report.listed, report.imported), (2, 2));
        assert_eq!(count(&db, &v.id).unwrap(), 2);

        // A backup store that cannot be reached is reported, not fatal; a failing main store is an error.
        let dead = BlobClient::new("http://127.0.0.1:1", "vercel_blob_rw_three_secret").unwrap();
        let again = sync_stores(&db, &v.id, &[&main, &dead], false).await.unwrap();
        assert_eq!((again.imported, again.duplicates), (0, 1));
        assert!(again.skipped.iter().any(|s| s.starts_with("backup store:")));
        assert!(sync_stores(&db, &v.id, &[&dead, &main], false).await.is_err());
    }
}

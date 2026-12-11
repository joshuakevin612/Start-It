//! Client for the Vercel Blob REST API, used to collect leads that the landing page's
//! function stored in a private Blob store under `leads/`.
//!
//! Endpoints (the same ones the official `@vercel/blob` SDK calls):
//!   GET  {base}?limit=&prefix=&cursor=   list blobs        -> {blobs:[{url,pathname,size,uploadedAt,etag}], cursor, hasMore}
//!   GET  {blob url}                      download a blob   (private stores: `Authorization: Bearer <token>`)
//!   POST {base}/delete  {"urls":[...]}   delete blobs
//! with `Authorization: Bearer <read-write token>`, `x-api-version` and `x-vercel-blob-store-id`.
//! The token comes from the OS keychain and never appears in an error message.
use reqwest::Url;
use serde::{Deserialize, Serialize};
use startit_core::db::Db;
use startit_core::{Error, Result};
use std::time::Duration;

pub const DEFAULT_API: &str = "https://vercel.com/api/blob";
pub const API_VERSION: &str = "13";
pub const LEAD_PREFIX: &str = "leads/";
const MAX_BLOB_BYTES: usize = 1024 * 1024;
const MAX_PAGES: usize = 100;

/// Keychain id for a venture's Blob store token.
pub fn token_key(venture_id: &str) -> String {
    format!("service:vercel-blob:{venture_id}")
}

/// The private store StartIt created for a venture's landing page (not a secret: ids and names only).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LeadStore {
    pub id: String,
    pub name: String,
    pub project_id: String,
}

fn store_setting(venture_id: &str) -> String {
    format!("landing.blob_store:{venture_id}")
}

pub fn saved_store(db: &Db, venture_id: &str) -> Result<Option<LeadStore>> {
    Ok(db.setting(&store_setting(venture_id))?.and_then(|s| serde_json::from_str(&s).ok()))
}

pub fn save_store(db: &Db, venture_id: &str, store: &LeadStore) -> Result<()> {
    db.set_setting(&store_setting(venture_id), &serde_json::to_string(store).unwrap_or_default())
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct BlobItem {
    pub url: String,
    pub pathname: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default, rename = "uploadedAt")]
    pub uploaded_at: String,
}

#[derive(Deserialize)]
struct ListPage {
    #[serde(default)]
    blobs: Vec<BlobItem>,
    cursor: Option<String>,
    #[serde(default, rename = "hasMore")]
    has_more: bool,
}

pub struct BlobClient {
    base: String,
    token: String,
    /// Set when `token` is a short-lived Vercel OIDC token, which does not name its store.
    store: Option<String>,
    http: reqwest::Client,
}

impl BlobClient {
    /// `base` is injectable so tests can use a local server; production uses [`DEFAULT_API`].
    pub fn new(base: &str, token: &str) -> Result<Self> {
        let token = token.trim().to_string();
        if token.is_empty() {
            return Err(Error::Invalid("no Blob token is saved for this venture".into()));
        }
        let url = Url::parse(base).map_err(|_| Error::Invalid("the Blob API address is not valid".into()))?;
        if url.scheme() != "https" && !matches!(url.host_str(), Some("127.0.0.1" | "localhost")) {
            return Err(Error::Invalid("the Blob API address must use https".into()));
        }
        let http = reqwest::Client::builder()
            // A redirect must never carry the token to another host.
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| Error::Service(e.to_string()))?;
        Ok(Self { base: base.trim_end_matches('/').to_string(), token, store: None, http })
    }

    /// A client that signs in with a store's OIDC token (as the `@vercel/blob` SDK does on Vercel)
    /// instead of a read-write token. `store_id` is `store_<id>` or the bare id.
    pub fn with_store(mut self, store_id: &str) -> Self {
        let id = store_id.trim().trim_start_matches("store_");
        self.store = Some(id.to_string()).filter(|s| !s.is_empty());
        self
    }

    fn store_id(&self) -> Option<&str> {
        if let Some(id) = &self.store {
            return Some(id);
        }
        // Tokens look like vercel_blob_rw_<storeId>_<secret>.
        self.token.strip_prefix("vercel_blob_rw_").and_then(|r| r.split('_').next()).filter(|s| !s.is_empty())
    }

    fn headers(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        let req = req
            .bearer_auth(&self.token)
            .header("x-api-version", API_VERSION);
        match self.store_id() {
            Some(id) => req.header("x-vercel-blob-store-id", id.to_ascii_lowercase()),
            None => req,
        }
    }

    fn scrub(&self, s: &str) -> String {
        s.replace(&self.token, "[token]")
    }

    fn network(&self, e: reqwest::Error) -> Error {
        Error::Service(self.scrub(&format!("could not reach Vercel Blob: {}", e.without_url())))
    }

    async fn failed(&self, what: &str, r: reqwest::Response) -> Error {
        let status = r.status().as_u16();
        let body = r.text().await.unwrap_or_default();
        let detail = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|v| v["error"]["message"].as_str().map(str::to_string))
            .unwrap_or_else(|| body.chars().take(200).collect());
        Error::Service(match status {
            401 | 403 => format!("Vercel rejected the Blob token while {what} (HTTP {status}). Check that it is the read-write token of this site's Blob store."),
            429 => format!("Vercel Blob is rate limiting requests while {what}; try again in a minute."),
            _ => self.scrub(&format!("Vercel Blob answered HTTP {status} while {what}: {detail}")),
        })
    }

    /// Ask for one blob to see whether Vercel accepts the token. Ok(true): accepted. Ok(false):
    /// Vercel could not be asked, so nothing is known. Err: Vercel refused the token.
    pub async fn check(&self) -> Result<bool> {
        let mut url = Url::parse(&self.base).map_err(|e| Error::Invalid(e.to_string()))?;
        url.query_pairs_mut().append_pair("limit", "1").append_pair("prefix", LEAD_PREFIX);
        match self.headers(self.http.get(url)).send().await {
            Ok(r) if r.status().is_success() => Ok(true),
            Ok(r) if matches!(r.status().as_u16(), 401 | 403) => Err(self.failed("checking the token", r).await),
            _ => Ok(false),
        }
    }

    /// Every blob under `prefix`, following pagination.
    pub async fn list(&self, prefix: &str) -> Result<Vec<BlobItem>> {
        let mut out = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let mut url = Url::parse(&self.base).map_err(|e| Error::Invalid(e.to_string()))?;
            {
                let mut q = url.query_pairs_mut();
                q.append_pair("limit", "1000").append_pair("prefix", prefix);
                if let Some(c) = &cursor {
                    q.append_pair("cursor", c);
                }
            }
            let r = self.headers(self.http.get(url)).send().await.map_err(|e| self.network(e))?;
            if !r.status().is_success() {
                return Err(self.failed("listing leads", r).await);
            }
            let page: ListPage = r
                .json()
                .await
                .map_err(|_| Error::Service("Vercel Blob returned a list that could not be read".into()))?;
            out.extend(page.blobs);
            match (page.has_more, page.cursor) {
                (true, Some(c)) => cursor = Some(c),
                _ => return Ok(out),
            }
        }
        Err(Error::Service("the Blob store has too many leads to list in one go".into()))
    }

    /// Download one blob (at most 1 MB). The token is only sent to Vercel's blob hosts,
    /// or to the API host itself, never to an address the listing merely mentions.
    pub async fn download(&self, item: &BlobItem) -> Result<Vec<u8>> {
        let url = Url::parse(&item.url).map_err(|_| Error::Service("a listed blob has no valid address".into()))?;
        let api = Url::parse(&self.base).map_err(|e| Error::Invalid(e.to_string()))?;
        let host = url.host_str().unwrap_or("");
        let trusted = host.ends_with(".blob.vercel-storage.com")
            || (url.host_str() == api.host_str() && url.port_or_known_default() == api.port_or_known_default());
        if !trusted || !(url.scheme() == "https" || api.scheme() == "http") {
            return Err(Error::Service(format!("refusing to send the Blob token to {host}")));
        }
        let mut r = self.headers(self.http.get(url)).send().await.map_err(|e| self.network(e))?;
        if !r.status().is_success() {
            return Err(self.failed("downloading a lead", r).await);
        }
        let mut body = Vec::new();
        while let Some(chunk) = r.chunk().await.map_err(|e| self.network(e))? {
            body.extend_from_slice(&chunk);
            if body.len() > MAX_BLOB_BYTES {
                return Err(Error::Service("a lead file is larger than 1 MB".into()));
            }
        }
        Ok(body)
    }

    /// Delete blobs by URL. Deleting something that is already gone is not an error.
    pub async fn delete(&self, urls: &[String]) -> Result<()> {
        for chunk in urls.chunks(100) {
            let r = self
                .headers(self.http.post(format!("{}/delete", self.base)))
                .json(&serde_json::json!({ "urls": chunk }))
                .send()
                .await
                .map_err(|e| self.network(e))?;
            if !r.status().is_success() {
                return Err(self.failed("deleting imported leads", r).await);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::*;

    const TOKEN: &str = "vercel_blob_rw_Store123_SECRETSECRET";

    fn list_json(base: &str, names: &[&str], more: Option<&str>) -> Vec<u8> {
        let blobs: Vec<_> = names
            .iter()
            .map(|n| serde_json::json!({"url": format!("{base}/blob/{n}"), "pathname": format!("leads/{n}"), "size": 10, "uploadedAt": "2026-01-01T00:00:00.000Z", "etag": "x"}))
            .collect();
        serde_json::to_vec(&serde_json::json!({"blobs": blobs, "cursor": more, "hasMore": more.is_some()})).unwrap()
    }

    #[tokio::test]
    async fn lists_with_pagination_downloads_and_deletes() {
        let base = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let b2 = base.clone();
        let (url, log) = http_server(move |path, raw| {
            let base = b2.lock().unwrap().clone();
            let lower = raw.to_ascii_lowercase();
            assert!(lower.contains(&format!("authorization: bearer {}", TOKEN.to_ascii_lowercase())), "{raw}");
            if path.starts_with("/?") && path.contains("cursor=c2") {
                Some((200, "application/json", vec![], list_json(&base, &["b.json"], None)))
            } else if path.starts_with("/?") {
                assert!(path.contains("prefix=leads%2F") && path.contains("limit=1000"), "{path}");
                Some((200, "application/json", vec![], list_json(&base, &["a.json"], Some("c2"))))
            } else if path == "/blob/a.json" {
                Some((200, "application/json", vec![], b"{\"email\":\"a@b.co\"}".to_vec()))
            } else if path == "/delete" {
                assert!(raw.contains("\"urls\""), "{raw}");
                Some((200, "application/json", vec![], b"{}".to_vec()))
            } else {
                None
            }
        })
        .await;
        *base.lock().unwrap() = url.clone();
        let client = BlobClient::new(&url, TOKEN).unwrap();
        let items = client.list(LEAD_PREFIX).await.unwrap();
        assert_eq!(items.iter().map(|i| i.pathname.as_str()).collect::<Vec<_>>(), vec!["leads/a.json", "leads/b.json"]);
        assert_eq!(client.download(&items[0]).await.unwrap(), b"{\"email\":\"a@b.co\"}");
        client.delete(&items.iter().map(|i| i.url.clone()).collect::<Vec<_>>()).await.unwrap();
        let seen = log.lock().unwrap().join("\n").to_ascii_lowercase();
        assert!(seen.contains("x-api-version: 13") && seen.contains("x-vercel-blob-store-id: store123"));
    }

    #[tokio::test]
    async fn errors_never_contain_the_token_and_untrusted_hosts_get_no_token() {
        let (url, _) = http_server(|path, _| {
            if path.starts_with("/?") {
                Some((403, "application/json", vec![], format!("{{\"error\":{{\"message\":\"bad {TOKEN}\"}}}}").into_bytes()))
            } else {
                Some((500, "application/json", vec![], format!("{{\"error\":{{\"message\":\"oops {TOKEN}\"}}}}").into_bytes()))
            }
        })
        .await;
        let client = BlobClient::new(&url, TOKEN).unwrap();
        let err = client.list(LEAD_PREFIX).await.unwrap_err().to_string();
        assert!(err.contains("rejected the Blob token") && !err.contains("SECRETSECRET"), "{err}");
        let err = client.delete(&["x".into()]).await.unwrap_err().to_string();
        assert!(!err.contains("SECRETSECRET") && err.contains("[token]"), "{err}");
        let evil = BlobItem { url: "https://evil.example/leads/a.json".into(), pathname: "leads/a.json".into(), size: 1, uploaded_at: String::new() };
        assert!(client.download(&evil).await.unwrap_err().to_string().contains("refusing"));
        assert!(BlobClient::new("http://example.com", TOKEN).is_err());
        assert!(BlobClient::new(DEFAULT_API, " ").is_err());
    }

    #[tokio::test]
    async fn an_oidc_token_names_its_store_in_the_header() {
        let (url, log) = http_server(|path, _| path.starts_with("/?").then(|| (200, "application/json", vec![], b"{\"blobs\":[]}".to_vec()))).await;
        let client = BlobClient::new(&url, "oidc.jwt.value").unwrap().with_store("store_AbC123");
        assert!(client.list(LEAD_PREFIX).await.unwrap().is_empty());
        let seen = log.lock().unwrap().join("\n").to_ascii_lowercase();
        assert!(seen.contains("x-vercel-blob-store-id: abc123") && seen.contains("authorization: bearer oidc.jwt.value"), "{seen}");
    }

    #[test]
    fn the_created_store_is_remembered_per_venture() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(saved_store(&db, "v1").unwrap(), None);
        let s = LeadStore { id: "store_1".into(), name: "site-leads".into(), project_id: "prj_1".into() };
        save_store(&db, "v1", &s).unwrap();
        assert_eq!(saved_store(&db, "v1").unwrap(), Some(s));
        assert_eq!(saved_store(&db, "v2").unwrap(), None);
    }

    #[tokio::test]
    async fn redirects_are_not_followed() {
        let (url, _) = http_server(|_, _| Some((302, "text/plain", vec![("Location".into(), "https://evil.example/".into())], vec![]))).await;
        let client = BlobClient::new(&url, TOKEN).unwrap();
        assert!(client.list(LEAD_PREFIX).await.is_err());
    }

    #[test]
    fn keychain_id() {
        assert_eq!(token_key("v1"), "service:vercel-blob:v1");
    }
}

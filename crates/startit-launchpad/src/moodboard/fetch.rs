//! Fetching pages and stylesheets in Rust: http/https only, bounded time, size and redirects.
use reqwest::Url;
use startit_core::{Error, Result};
use std::time::Duration;

pub const MAX_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_REDIRECTS: usize = 5;
pub const USER_AGENT: &str = "StartIt-Moodboard";

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Page,
    Style,
}

#[derive(Clone)]
pub struct Fetcher {
    client: reqwest::Client,
}

fn host(url: &Url) -> String {
    url.host_str().unwrap_or("the site").to_string()
}

impl Fetcher {
    pub fn new() -> Result<Self> {
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| Error::Service(e.to_string()))?;
        Ok(Self { client })
    }

    /// Fetch text, following up to five redirects. Returns the final URL and the body.
    pub async fn get(&self, url: &Url, kind: Kind) -> Result<(Url, String)> {
        let mut current = url.clone();
        for _ in 0..=MAX_REDIRECTS {
            if !matches!(current.scheme(), "http" | "https") {
                return Err(Error::Service(format!("{current} is not an http or https address")));
            }
            let mut response = self
                .client
                .get(current.clone())
                .send()
                .await
                .map_err(|e| Error::Service(format!("could not fetch {}: {}", host(&current), e.without_url())))?;
            let status = response.status();
            if status.is_redirection() {
                let next = response
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|l| current.join(l).ok())
                    .ok_or_else(|| Error::Service(format!("{} redirected without a usable address", host(&current))))?;
                current = next;
                continue;
            }
            if !status.is_success() {
                return Err(Error::Service(format!("{} answered HTTP {}", host(&current), status.as_u16())));
            }
            let ctype = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_ascii_lowercase();
            let ok = ctype.is_empty()
                || match kind {
                    Kind::Page => ctype.contains("html") || ctype.contains("xml") || ctype.starts_with("text/plain"),
                    Kind::Style => ctype.contains("css") || ctype.starts_with("text/plain"),
                };
            if !ok {
                return Err(Error::Service(format!("{current} is not a {} ({ctype})", if kind == Kind::Page { "web page" } else { "stylesheet" })));
            }
            if response.content_length().is_some_and(|l| l > MAX_BYTES as u64) {
                return Err(Error::Service(format!("{current} is larger than 2 MB")));
            }
            let mut body = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|e| Error::Service(format!("reading {} failed: {}", host(&current), e.without_url())))?
            {
                body.extend_from_slice(&chunk);
                if body.len() > MAX_BYTES {
                    return Err(Error::Service(format!("{current} is larger than 2 MB")));
                }
            }
            return Ok((current, String::from_utf8_lossy(&body).into_owned()));
        }
        Err(Error::Service(format!("{url} redirected more than {MAX_REDIRECTS} times")))
    }
}

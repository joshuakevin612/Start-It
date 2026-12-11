//! LinkedIn client for Shiplog. Posts API: `POST /rest/posts` with `Linkedin-Version` and
//! `X-Restli-Protocol-Version: 2.0.0`; the author is `urn:li:person:{sub}` from `GET /v2/userinfo`
//! (scopes openid, profile, w_member_social). The token stays in the OS keychain.
use serde::Serialize;
use serde_json::{json, Value};
use startit_core::{gatekeeper, secrets, Error, Result};
use std::time::Duration;

pub const API: &str = "https://api.linkedin.com";
/// API version header, YYYYMM, from Microsoft's Posts API reference.
pub const VERSION: &str = "202611";
pub const KEYCHAIN_ID: &str = "service:linkedin";
/// LinkedIn rejects longer commentary.
pub const COMMENTARY_LIMIT: usize = 3_000;
const NOT_CONNECTED: &str = "connect LinkedIn on the Shiplog page first";

pub struct LinkedIn {
    base: String,
    token: String,
    http: reqwest::Client,
}

#[derive(Debug, Clone, Serialize)]
pub struct Profile {
    pub sub: String,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Published {
    /// `urn:li:share:…` or `urn:li:ugcPost:…`, from the `x-restli-id` header.
    pub id: String,
    pub url: String,
}

/// Escape the characters LinkedIn's "little text format" treats as markup, so the post
/// reads exactly as written. A `#` that starts a hashtag is kept, so hashtags still work.
pub fn escape_commentary(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 8);
    let mut prev: Option<char> = None;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        let hashtag = c == '#' && prev.is_none_or(char::is_whitespace) && chars.peek().is_some_and(|n| n.is_alphanumeric());
        if "\\|{}@[]()<>#*_~".contains(c) && !hashtag {
            out.push('\\');
        }
        out.push(c);
        prev = Some(c);
    }
    out
}

impl LinkedIn {
    pub fn new(base: &str, token: &str) -> Result<LinkedIn> {
        let token = token.trim();
        if token.is_empty() || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err(Error::Invalid("that does not look like a LinkedIn access token".into()));
        }
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(60))
            // Never carry the token to a redirect target.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| Error::Service(e.without_url().to_string()))?;
        Ok(LinkedIn { base: base.trim_end_matches('/').to_string(), token: token.to_string(), http })
    }

    pub fn from_keychain() -> Result<LinkedIn> {
        let token = secrets::get(KEYCHAIN_ID)?.ok_or_else(|| Error::Invalid(NOT_CONNECTED.into()))?;
        LinkedIn::new(API, &token)
    }

    async fn send(&self, req: reqwest::RequestBuilder) -> Result<(reqwest::header::HeaderMap, String)> {
        let resp = req
            .bearer_auth(&self.token)
            .send()
            .await
            .map_err(|e| Error::Service(format!("could not reach LinkedIn: {}", e.without_url())))?;
        let status = resp.status();
        let headers = resp.headers().clone();
        let body = resp.text().await.unwrap_or_default();
        if status.is_success() {
            return Ok((headers, body));
        }
        let detail = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| v.get("message").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default();
        let detail: String = gatekeeper::redact(&detail.replace(&self.token, "[token]")).chars().take(300).collect();
        let hint = match status.as_u16() {
            401 => "The token was rejected or has expired; paste a new one.",
            403 => "The token lacks permission; it needs the openid, profile and w_member_social scopes.",
            429 => "LinkedIn rate limit reached; try again later.",
            300..=399 => "LinkedIn answered with a redirect, which was not followed.",
            _ => "",
        };
        Err(Error::Service(format!("LinkedIn returned HTTP {}. {detail} {hint}", status.as_u16()).trim().to_string()))
    }

    pub async fn profile(&self) -> Result<Profile> {
        let (_, body) = self.send(self.http.get(format!("{}/v2/userinfo", self.base))).await?;
        let v: Value = serde_json::from_str(&body).map_err(|_| Error::Service("LinkedIn sent a reply that is not JSON".into()))?;
        Ok(Profile {
            sub: v.get("sub").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string).ok_or_else(|| {
                Error::Service("LinkedIn did not say who this token belongs to; it needs the openid and profile scopes".into())
            })?,
            name: v.get("name").and_then(Value::as_str).map(str::to_string),
        })
    }

    /// Publish a text post as the token's member.
    pub async fn publish(&self, text: &str) -> Result<Published> {
        if text.trim().is_empty() {
            return Err(Error::Invalid("the post is empty".into()));
        }
        if text.chars().count() > COMMENTARY_LIMIT {
            return Err(Error::Invalid(format!("LinkedIn posts are limited to {COMMENTARY_LIMIT} characters")));
        }
        let author = format!("urn:li:person:{}", self.profile().await?.sub);
        let req = self
            .http
            .post(format!("{}/rest/posts", self.base))
            .header("Linkedin-Version", VERSION)
            .header("X-Restli-Protocol-Version", "2.0.0")
            .json(&json!({
                "author": author,
                "commentary": escape_commentary(text),
                "visibility": "PUBLIC",
                "distribution": { "feedDistribution": "MAIN_FEED", "targetEntities": [], "thirdPartyDistributionChannels": [] },
                "lifecycleState": "PUBLISHED",
                "isReshareDisabledByAuthor": false,
            }));
        let (headers, _) = self.send(req).await?;
        let id = headers
            .get("x-restli-id")
            .and_then(|v| v.to_str().ok())
            .filter(|v| !v.is_empty())
            .ok_or_else(|| Error::Service("LinkedIn accepted the post but did not return its id; check your LinkedIn feed before retrying".into()))?
            .to_string();
        Ok(Published { url: format!("https://www.linkedin.com/feed/update/{id}/"), id })
    }
}

// The token's keychain entry.

pub fn has_token() -> Result<bool> {
    Ok(secrets::get(KEYCHAIN_ID)?.is_some())
}

pub fn save_token(token: &str) -> Result<()> {
    secrets::set(KEYCHAIN_ID, token.trim())
}

pub fn delete_token() -> Result<()> {
    secrets::delete(KEYCHAIN_ID)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{serve, Resp};

    #[test]
    fn escapes_markup_but_keeps_hashtags() {
        assert_eq!(escape_commentary("plain text."), "plain text.");
        assert_eq!(escape_commentary("a_b *c* (d) [e] {f} <g> h|i ~j @k \\l"), "a\\_b \\*c\\* \\(d\\) \\[e\\] \\{f\\} \\<g\\> h\\|i \\~j \\@k \\\\l");
        assert_eq!(escape_commentary("Shipped #buildinpublic today"), "Shipped #buildinpublic today");
        assert_eq!(escape_commentary("#first line, C# and issue#5"), "#first line, C\\# and issue\\#5");
        assert_eq!(escape_commentary("# alone"), "\\# alone");
    }

    fn handler(r: &crate::testutil::Req) -> Resp {
        match (r.method.as_str(), r.path.as_str()) {
            ("GET", "/v2/userinfo") => Resp::json(200, r#"{"sub":"abc123","name":"Ada"}"#),
            ("POST", "/rest/posts") => Resp {
                status: 201,
                headers: vec![("x-restli-id".into(), "urn:li:share:777".into())],
                body: String::new(),
            },
            _ => Resp::json(404, "{}"),
        }
    }

    #[tokio::test]
    async fn publishes_with_the_documented_headers_and_body() {
        let (base, seen) = serve(handler).await;
        let li = LinkedIn::new(&base, "li_token_1").unwrap();
        let out = li.publish("Hello_world #ship").await.unwrap();
        assert_eq!(out.id, "urn:li:share:777");
        assert_eq!(out.url, "https://www.linkedin.com/feed/update/urn:li:share:777/");
        let seen = seen.lock().unwrap();
        assert_eq!(seen[0].headers["authorization"], "Bearer li_token_1");
        let post = &seen[1];
        assert_eq!(post.headers["linkedin-version"], VERSION);
        assert_eq!(post.headers["x-restli-protocol-version"], "2.0.0");
        let body: Value = serde_json::from_slice(&post.body).unwrap();
        assert_eq!(body["author"], "urn:li:person:abc123");
        assert_eq!(body["commentary"], "Hello\\_world #ship");
        assert_eq!((body["lifecycleState"].as_str(), body["visibility"].as_str()), (Some("PUBLISHED"), Some("PUBLIC")));
        assert_eq!(body["distribution"]["feedDistribution"], "MAIN_FEED");
    }

    #[tokio::test]
    async fn failures_are_readable_and_keep_the_token_out() {
        let (base, _) = serve(|_| Resp::json(401, r#"{"message":"Invalid access token li_token_1","status":401}"#)).await;
        let err = LinkedIn::new(&base, "li_token_1").unwrap().publish("hi").await.unwrap_err().to_string();
        assert!(err.contains("401") && err.contains("expired") && !err.contains("li_token_1"), "{err}");
        let (base, _) = serve(|r| if r.method == "GET" { Resp::json(200, r#"{"sub":"x"}"#) } else { Resp { status: 201, headers: vec![], body: String::new() } }).await;
        let err = LinkedIn::new(&base, "t").unwrap().publish("hi").await.unwrap_err().to_string();
        assert!(err.contains("did not return its id"), "{err}");
        let li = LinkedIn::new(&base, "t").unwrap();
        assert!(li.publish("  ").await.is_err());
        assert!(li.publish(&"x".repeat(COMMENTARY_LIMIT + 1)).await.is_err());
        assert!(LinkedIn::new(API, "a b").is_err());
    }

    #[tokio::test]
    async fn redirects_are_not_followed() {
        let (other, other_seen) = serve(|_| Resp::json(200, "{}")).await;
        let (base, _) = serve(move |_| Resp { status: 302, headers: vec![("location".into(), other.clone())], body: String::new() }).await;
        assert!(LinkedIn::new(&base, "t").unwrap().profile().await.is_err());
        assert!(other_seen.lock().unwrap().is_empty());
    }
}

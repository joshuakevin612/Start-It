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
const NOT_CONNECTED: &str = "add your LinkedIn token on the Keys page first";

pub struct LinkedIn {
    base: String,
    token: String,
    /// Optional second token, used once when LinkedIn refuses the first.
    backup: Option<String>,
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
        Ok(LinkedIn { base: base.trim_end_matches('/').to_string(), token: token.to_string(), backup: None, http })
    }

    pub fn from_keychain() -> Result<LinkedIn> {
        let token = secrets::get(KEYCHAIN_ID)?.ok_or_else(|| Error::Invalid(NOT_CONNECTED.into()))?;
        let backup = secrets::get(&secrets::backup_id(KEYCHAIN_ID))?;
        Ok(LinkedIn::new(API, &token)?.with_backup(backup.as_deref()))
    }

    /// Use `token` once if LinkedIn refuses (401/403) the main token. A refused request did nothing,
    /// so repeating it cannot post twice.
    pub fn with_backup(mut self, token: Option<&str>) -> LinkedIn {
        self.backup = token.map(str::trim).filter(|t| !t.is_empty() && !t.chars().any(char::is_whitespace)).map(str::to_string);
        self
    }

    async fn send(&self, req: reqwest::RequestBuilder) -> Result<(reqwest::header::HeaderMap, String)> {
        self.send_status(req).await.map_err(|(_, e)| e)
    }

    /// Like `send`, but a refusal also carries its HTTP status (None for network errors).
    async fn send_status(
        &self,
        req: reqwest::RequestBuilder,
    ) -> std::result::Result<(reqwest::header::HeaderMap, String), (Option<u16>, Error)> {
        let unreachable = |e: reqwest::Error| (None, Error::Service(format!("could not reach LinkedIn: {}", e.without_url())));
        let req = req.bearer_auth(&self.token);
        let spare = if self.backup.is_some() { req.try_clone() } else { None };
        let mut resp = req.send().await.map_err(unreachable)?;
        if matches!(resp.status().as_u16(), 401 | 403) {
            if let (Some(backup), Some(spare)) = (&self.backup, spare) {
                let mut again = spare.build().map_err(|e| (None, Error::Service(e.without_url().to_string())))?;
                let mut value = reqwest::header::HeaderValue::from_str(&format!("Bearer {backup}"))
                    .map_err(|_| (None, Error::Invalid("the backup token has characters that cannot be sent".into())))?;
                value.set_sensitive(true);
                again.headers_mut().insert(reqwest::header::AUTHORIZATION, value);
                resp = self.http.execute(again).await.map_err(unreachable)?;
            }
        }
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
        let detail = match &self.backup {
            Some(b) => detail.replace(b, "[token]"),
            None => detail,
        };
        let detail: String = gatekeeper::redact(&detail.replace(&self.token, "[token]")).chars().take(300).collect();
        let hint = match status.as_u16() {
            401 => "LinkedIn token expired or invalid (tokens last 60 days); create a new one in the LinkedIn Developer portal (OAuth token generator tool) and reconnect.",
            403 => "LinkedIn token lacks permission; create a new one with the openid, profile and w_member_social scopes (your app needs the Share on LinkedIn and Sign In with LinkedIn using OpenID Connect products).",
            400 | 422 => "LinkedIn rejected the post as invalid; shorten or simplify the text and try again.",
            426 => "LinkedIn no longer supports the API version this build uses; update StartIt.",
            429 => "LinkedIn rate limit reached (Share on LinkedIn allows 150 member requests per day); try again later.",
            300..=399 => "LinkedIn answered with a redirect, which was not followed.",
            _ => "",
        };
        Err((
            Some(status.as_u16()),
            Error::Service(format!("LinkedIn returned HTTP {}. {detail} {hint}", status.as_u16()).trim().to_string()),
        ))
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
        match self.send_status(req).await {
            Ok((headers, body)) => Self::published(&headers, &body),
            // Only 403/404 prove the request was refused, so no post exists and one retry cannot double-post.
            // Never fall back on 5xx, timeouts or 2xx.
            Err((Some(403 | 404), first)) => {
                // ugcPosts (Share on LinkedIn) takes plain text: little-text escaping does not apply.
                let req = self.http.post(format!("{}/v2/ugcPosts", self.base)).header("X-Restli-Protocol-Version", "2.0.0").json(&json!({
                    "author": author,
                    "lifecycleState": "PUBLISHED",
                    "specificContent": {
                        "com.linkedin.ugc.ShareContent": {
                            "shareCommentary": { "text": text },
                            "shareMediaCategory": "NONE"
                        }
                    },
                    "visibility": { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" }
                }));
                match self.send_status(req).await {
                    Ok((headers, body)) => Self::published(&headers, &body),
                    Err((_, second)) => {
                        Err(Error::Service(format!("{first} Fallback to the Share on LinkedIn endpoint also failed: {second}")))
                    }
                }
            }
            Err((_, e)) => Err(e),
        }
    }

    /// The post id is the `x-restli-id` header, or the body's `id` field.
    fn published(headers: &reqwest::header::HeaderMap, body: &str) -> Result<Published> {
        let id = headers
            .get("x-restli-id")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
            .or_else(|| serde_json::from_str::<Value>(body).ok()?.get("id")?.as_str().map(str::to_string))
            .filter(|v| !v.is_empty())
            .ok_or_else(|| {
                Error::Service("LinkedIn accepted the post but did not return its id; check your LinkedIn feed before retrying".into())
            })?;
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

pub fn has_backup() -> Result<bool> {
    Ok(secrets::get(&secrets::backup_id(KEYCHAIN_ID))?.is_some())
}

pub fn save_backup(token: &str) -> Result<()> {
    secrets::set(&secrets::backup_id(KEYCHAIN_ID), token.trim())
}

pub fn delete_backup() -> Result<()> {
    secrets::delete(&secrets::backup_id(KEYCHAIN_ID))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{serve, Resp};

    #[test]
    fn escapes_markup_but_keeps_hashtags() {
        assert_eq!(escape_commentary("plain text."), "plain text.");
        assert_eq!(
            escape_commentary("a_b *c* (d) [e] {f} <g> h|i ~j @k \\l"),
            "a\\_b \\*c\\* \\(d\\) \\[e\\] \\{f\\} \\<g\\> h\\|i \\~j \\@k \\\\l"
        );
        assert_eq!(escape_commentary("Shipped #buildinpublic today"), "Shipped #buildinpublic today");
        assert_eq!(escape_commentary("#first line, C# and issue#5"), "#first line, C\\# and issue\\#5");
        assert_eq!(escape_commentary("# alone"), "\\# alone");
    }

    fn handler(r: &crate::testutil::Req) -> Resp {
        match (r.method.as_str(), r.path.as_str()) {
            ("GET", "/v2/userinfo") => Resp::json(200, r#"{"sub":"abc123","name":"Ada"}"#),
            ("POST", "/rest/posts") => {
                Resp { status: 201, headers: vec![("x-restli-id".into(), "urn:li:share:777".into())], body: String::new() }
            }
            _ => Resp::json(404, "{}"),
        }
    }

    #[tokio::test]
    async fn publishes_with_the_documented_headers_and_body() {
        let (base, seen) = serve(handler).await;
        let li = LinkedIn::new(&base, "li_token_1").unwrap();
        let out = li.publish("Hello_world #ship (v2) *new*").await.unwrap();
        assert_eq!(out.id, "urn:li:share:777");
        assert_eq!(out.url, "https://www.linkedin.com/feed/update/urn:li:share:777/");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 2);
        let info = &seen[0];
        assert_eq!((info.method.as_str(), info.path.as_str()), ("GET", "/v2/userinfo"));
        assert_eq!(info.headers["authorization"], "Bearer li_token_1");
        let post = &seen[1];
        assert_eq!((post.method.as_str(), post.path.as_str()), ("POST", "/rest/posts"));
        assert_eq!(post.headers["authorization"], "Bearer li_token_1");
        assert_eq!(post.headers["linkedin-version"], "202611");
        assert_eq!(post.headers["x-restli-protocol-version"], "2.0.0");
        assert!(post.headers["content-type"].starts_with("application/json"));
        let body: Value = serde_json::from_slice(&post.body).unwrap();
        assert_eq!(
            body,
            json!({
                "author": "urn:li:person:abc123",
                "commentary": "Hello\\_world #ship \\(v2\\) \\*new\\*",
                "visibility": "PUBLIC",
                "distribution": { "feedDistribution": "MAIN_FEED", "targetEntities": [], "thirdPartyDistributionChannels": [] },
                "lifecycleState": "PUBLISHED",
                "isReshareDisabledByAuthor": false
            })
        );
    }

    #[tokio::test]
    async fn failures_are_readable_and_keep_the_token_out() {
        let (base, _) = serve(|_| Resp::json(401, r#"{"message":"Invalid access token li_token_1","status":401}"#)).await;
        let err = LinkedIn::new(&base, "li_token_1").unwrap().publish("hi").await.unwrap_err().to_string();
        assert!(err.contains("401") && err.contains("expired") && err.contains("new one") && !err.contains("li_token_1"), "{err}");
        for (status, word) in [(403, "w_member_social"), (422, "invalid"), (429, "rate limit")] {
            let (base, _) = serve(move |_| Resp::json(status, r#"{"message":"nope"}"#)).await;
            let err = LinkedIn::new(&base, "li_token_1").unwrap().profile().await.unwrap_err().to_string();
            assert!(err.contains(&status.to_string()) && err.contains(word) && !err.contains("li_token_1"), "{err}");
        }
        let (base, _) = serve(|r| {
            if r.method == "GET" {
                Resp::json(200, r#"{"sub":"x"}"#)
            } else {
                Resp { status: 201, headers: vec![], body: String::new() }
            }
        })
        .await;
        let err = LinkedIn::new(&base, "t").unwrap().publish("hi").await.unwrap_err().to_string();
        assert!(err.contains("did not return its id"), "{err}");
        let li = LinkedIn::new(&base, "t").unwrap();
        assert!(li.publish("  ").await.is_err());
        assert!(li.publish(&"x".repeat(COMMENTARY_LIMIT + 1)).await.is_err());
        assert!(LinkedIn::new(API, "a b").is_err());
    }

    #[tokio::test]
    async fn falls_back_to_ugc_posts_only_on_403_or_404() {
        for refused in [403u16, 404] {
            let (base, seen) = serve(move |r| match (r.method.as_str(), r.path.as_str()) {
                ("GET", "/v2/userinfo") => Resp::json(200, r#"{"sub":"abc123"}"#),
                ("POST", "/rest/posts") => Resp::json(refused, r#"{"message":"denied"}"#),
                ("POST", "/v2/ugcPosts") => {
                    Resp { status: 201, headers: vec![("x-restli-id".into(), "urn:li:share:888".into())], body: String::new() }
                }
                _ => Resp::json(500, "{}"),
            })
            .await;
            let out = LinkedIn::new(&base, "li_token_1").unwrap().publish("Hello_world #ship").await.unwrap();
            assert_eq!(out.id, "urn:li:share:888");
            let seen = seen.lock().unwrap();
            assert_eq!(seen.len(), 3);
            let ugc = &seen[2];
            assert_eq!((ugc.method.as_str(), ugc.path.as_str()), ("POST", "/v2/ugcPosts"));
            assert_eq!(ugc.headers["authorization"], "Bearer li_token_1");
            assert_eq!(ugc.headers["x-restli-protocol-version"], "2.0.0");
            assert!(ugc.headers["content-type"].starts_with("application/json"));
            let body: Value = serde_json::from_slice(&ugc.body).unwrap();
            assert_eq!(
                body,
                json!({
                    "author": "urn:li:person:abc123",
                    "lifecycleState": "PUBLISHED",
                    "specificContent": { "com.linkedin.ugc.ShareContent": { "shareCommentary": { "text": "Hello_world #ship" }, "shareMediaCategory": "NONE" } },
                    "visibility": { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" }
                })
            );
        }
        // The id may come in the body instead of the header.
        let (base, _) = serve(|r| match r.path.as_str() {
            "/v2/userinfo" => Resp::json(200, r#"{"sub":"x"}"#),
            "/rest/posts" => Resp::json(403, "{}"),
            _ => Resp::json(201, r#"{"id":"urn:li:share:9"}"#),
        })
        .await;
        assert_eq!(LinkedIn::new(&base, "t").unwrap().publish("hi").await.unwrap().id, "urn:li:share:9");
        // Both refused: both errors are reported.
        let (base, _) = serve(|r| if r.path == "/v2/userinfo" { Resp::json(200, r#"{"sub":"x"}"#) } else { Resp::json(403, "{}") }).await;
        let err = LinkedIn::new(&base, "li_token_1").unwrap().publish("hi").await.unwrap_err().to_string();
        assert!(err.contains("w_member_social") && err.contains("Fallback") && !err.contains("li_token_1"), "{err}");
        // A 500 may have created the post: never retried.
        let (base, seen) =
            serve(|r| if r.path == "/v2/userinfo" { Resp::json(200, r#"{"sub":"x"}"#) } else { Resp::json(500, "{}") }).await;
        assert!(LinkedIn::new(&base, "t").unwrap().publish("hi").await.is_err());
        assert!(seen.lock().unwrap().iter().all(|r| r.path != "/v2/ugcPosts"));
    }

    #[tokio::test]
    async fn a_refused_token_is_retried_once_with_the_backup_and_a_failure_is_not() {
        let (base, seen) = serve(|r| {
            let good = r.headers.get("authorization").is_some_and(|a| a == "Bearer backup_tok");
            match (good, r.method.as_str(), r.path.as_str()) {
                (true, "GET", "/v2/userinfo") => Resp::json(200, r#"{"sub":"abc123","name":"Ada"}"#),
                (true, "POST", "/rest/posts") => {
                    Resp { status: 201, headers: vec![("x-restli-id".into(), "urn:li:share:5".into())], body: String::new() }
                }
                _ => Resp::json(401, r#"{"message":"expired li_token_1"}"#),
            }
        })
        .await;
        let li = LinkedIn::new(&base, "li_token_1").unwrap().with_backup(Some("backup_tok"));
        assert_eq!(li.publish("hello").await.unwrap().id, "urn:li:share:5");
        {
            let seen = seen.lock().unwrap();
            // userinfo and the post were each refused once, then accepted with the backup token.
            assert_eq!(seen.len(), 4);
            assert_eq!(seen[0].headers["authorization"], "Bearer li_token_1");
            assert_eq!(seen[1].headers["authorization"], "Bearer backup_tok");
            assert_eq!(seen[3].headers["authorization"], "Bearer backup_tok");
        }

        // A server error may have created the post: no retry with the backup.
        let (base, seen) =
            serve(|r| if r.path == "/v2/userinfo" { Resp::json(200, r#"{"sub":"x"}"#) } else { Resp::json(500, "{}") }).await;
        assert!(LinkedIn::new(&base, "li_token_1").unwrap().with_backup(Some("backup_tok")).publish("hi").await.is_err());
        assert!(seen.lock().unwrap().iter().filter(|r| r.path == "/rest/posts").count() == 1);

        // Both refused: the message shows neither token.
        let (base, _) = serve(|_| Resp::json(401, r#"{"message":"bad li_token_1 backup_tok"}"#)).await;
        let err = LinkedIn::new(&base, "li_token_1").unwrap().with_backup(Some("backup_tok")).profile().await.unwrap_err().to_string();
        assert!(err.contains("401") && !err.contains("li_token_1") && !err.contains("backup_tok"), "{err}");
    }

    #[tokio::test]
    async fn redirects_are_not_followed() {
        let (other, other_seen) = serve(|_| Resp::json(200, "{}")).await;
        let (base, _) = serve(move |_| Resp { status: 302, headers: vec![("location".into(), other.clone())], body: String::new() }).await;
        assert!(LinkedIn::new(&base, "t").unwrap().profile().await.is_err());
        assert!(other_seen.lock().unwrap().is_empty());
    }
}

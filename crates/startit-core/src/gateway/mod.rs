//! Provider-independent model gateway: BYOK, ordered fallback, latency/token/cost tracking.
mod adapters;
mod sse;

use crate::db::{now_ms, Db};
use crate::{Error, Result};
use futures_util::StreamExt;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const IDLE_TIMEOUT: Duration = Duration::from_secs(90);
/// Waits before asking a provider again when it says it is overloaded (HTTP 503 or 529).
const BUSY_DELAYS_MS: &[u64] = if cfg!(test) { &[10, 10] } else { &[3_000, 8_000] };

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Anthropic,
    Openai,
    Gemini,
    OpenaiCompatible,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Anthropic => "anthropic",
            Kind::Openai => "openai",
            Kind::Gemini => "gemini",
            Kind::OpenaiCompatible => "openai_compatible",
        }
    }

    fn parse(s: &str) -> Kind {
        match s {
            "anthropic" => Kind::Anthropic,
            "openai" => Kind::Openai,
            "gemini" => Kind::Gemini,
            _ => Kind::OpenaiCompatible,
        }
    }

    pub fn default_base_url(self) -> &'static str {
        match self {
            Kind::Anthropic => "https://api.anthropic.com",
            Kind::Openai => "https://api.openai.com/v1",
            Kind::Gemini => "https://generativelanguage.googleapis.com/v1beta",
            Kind::OpenaiCompatible => "http://localhost:11434/v1",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Provider {
    pub id: String,
    pub kind: Kind,
    pub label: String,
    #[serde(default)]
    pub base_url: String,
    pub model: String,
    /// Lower is tried first.
    pub priority: i64,
    pub enabled: bool,
    /// USD per million tokens, entered by the user. Without them no cost is shown.
    #[serde(default)]
    pub input_price: Option<f64>,
    #[serde(default)]
    pub output_price: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    /// "user" or "assistant"
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone)]
pub struct ChatRequest {
    /// What this is for, in plain words ("Write your website"). Shown in the list of AI requests.
    pub purpose: &'static str,
    pub system: String,
    pub messages: Vec<Message>,
    pub max_tokens: u32,
    /// Let the provider search the live web while answering (not every provider can).
    pub web_search: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    /// A provider failed before producing output; the next one is being tried.
    Fallback { from: String, reason: String },
    Start { provider: String, model: String },
    Delta { text: String },
    Done { input_tokens: Option<u64>, output_tokens: Option<u64>, truncated: bool },
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Usage {
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct Outcome {
    pub text: String,
    pub model: String,
}

struct Failure {
    message: String,
    /// Safe to try the next provider.
    retryable: bool,
    /// The HTTP status when the provider answered with one.
    status: Option<u16>,
}

pub fn save_provider(db: &Db, p: &Provider) -> Result<()> {
    if p.id.is_empty() {
        return Err(Error::Invalid("provider needs an id".into()));
    }
    if p.model.trim().is_empty() || p.label.trim().is_empty() {
        return Err(Error::Invalid("provider needs a name and a model id".into()));
    }
    let base = if p.base_url.trim().is_empty() {
        p.kind.default_base_url().to_string()
    } else {
        p.base_url.trim().trim_end_matches('/').to_string()
    };
    let url = reqwest::Url::parse(&base)
        .map_err(|_| Error::Invalid("base URL is not a valid address".into()))?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(url.scheme() == "https" || (url.scheme() == "http" && local)) {
        return Err(Error::Invalid(
            "base URL must use https (http is allowed only for localhost)".into(),
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(Error::Invalid("base URL must not contain a user name or password".into()));
    }
    db.conn().execute(
        "INSERT INTO providers(id,kind,label,base_url,model,priority,enabled,input_price,output_price)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
         ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,label=excluded.label,
           base_url=excluded.base_url,model=excluded.model,priority=excluded.priority,
           enabled=excluded.enabled,input_price=excluded.input_price,output_price=excluded.output_price",
        params![
            p.id,
            p.kind.as_str(),
            p.label.trim(),
            base,
            p.model.trim(),
            p.priority,
            p.enabled,
            p.input_price,
            p.output_price
        ],
    )?;
    Ok(())
}

pub fn providers(db: &Db) -> Result<Vec<Provider>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT id,kind,label,base_url,model,priority,enabled,input_price,output_price
         FROM providers ORDER BY priority, label",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Provider {
            id: r.get(0)?,
            kind: Kind::parse(&r.get::<_, String>(1)?),
            label: r.get(2)?,
            base_url: r.get(3)?,
            model: r.get(4)?,
            priority: r.get(5)?,
            enabled: r.get(6)?,
            input_price: r.get(7)?,
            output_price: r.get(8)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn delete_provider(db: &Db, id: &str) -> Result<()> {
    db.conn().execute("DELETE FROM providers WHERE id=?1", [id])?;
    Ok(())
}

#[derive(Debug, Serialize)]
pub struct Call {
    pub id: i64,
    pub at: i64,
    pub purpose: String,
    /// The name of the AI account that answered; empty when it was removed since.
    pub provider: String,
    pub model: String,
    pub latency_ms: i64,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub cost_estimate: Option<f64>,
    pub error: Option<String>,
}

pub fn recent_calls(db: &Db, limit: u32) -> Result<Vec<Call>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT c.id,c.at,c.purpose,coalesce(p.label,''),c.model,c.latency_ms,c.input_tokens,c.output_tokens,c.cost_estimate,c.error
         FROM model_calls c LEFT JOIN providers p ON p.id=c.provider_id ORDER BY c.id DESC LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit], |r| {
        Ok(Call {
            id: r.get(0)?,
            at: r.get(1)?,
            purpose: r.get(2)?,
            provider: r.get(3)?,
            model: r.get(4)?,
            latency_ms: r.get(5)?,
            input_tokens: r.get(6)?,
            output_tokens: r.get(7)?,
            cost_estimate: r.get(8)?,
            error: r.get(9)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn cost(p: &Provider, u: &Usage) -> Option<f64> {
    Some(
        (u.input_tokens? as f64 * p.input_price? + u.output_tokens? as f64 * p.output_price?)
            / 1_000_000.0,
    )
}

fn log_call(db: &Db, p: &Provider, purpose: &str, started: Instant, usage: &Usage, error: Option<&str>) -> Result<()> {
    db.conn().execute(
        "INSERT INTO model_calls(at,provider_id,model,latency_ms,input_tokens,output_tokens,cost_estimate,error,purpose)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![
            now_ms(),
            p.id,
            p.model,
            started.elapsed().as_millis() as i64,
            usage.input_tokens.map(|v| v as i64),
            usage.output_tokens.map(|v| v as i64),
            cost(p, usage),
            error,
            purpose
        ],
    )?;
    Ok(())
}

/// Try each candidate in order. `key_for` reads the keychain; keys never leave this call.
pub async fn chat(
    db: &Db,
    candidates: &[Provider],
    key_for: impl Fn(&str) -> Result<Option<String>>,
    req: &ChatRequest,
    cancel: &CancellationToken,
    emit: &(dyn Fn(Event) + Send + Sync),
) -> Result<Outcome> {
    let client = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        // Never carry an API key to a redirect target.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| Error::Model(e.to_string()))?;
    let mut failures = Vec::new();
    'providers: for p in candidates.iter().filter(|p| p.enabled) {
        // The optional backup key is tried once, only after the main key was refused.
        let mut key_id = p.id.clone();
        let mut on_backup = false;
        let mut busy_waits = BUSY_DELAYS_MS.iter();
        loop {
            let started = Instant::now();
            let mut text = String::new();
            let mut usage = Usage::default();
            let result = tokio::select! {
                r = attempt(&client, p, &key_id, &key_for, req, emit, &mut text, &mut usage) => r,
                _ = cancel.cancelled() => Err(Failure { message: "stopped by you".into(), retryable: false, status: None }),
            };
            match result {
                Ok(truncated) => {
                    log_call(db, p, req.purpose, started, &usage, None)?;
                    emit(Event::Done {
                        input_tokens: usage.input_tokens,
                        output_tokens: usage.output_tokens,
                        truncated,
                    });
                    return Ok(Outcome { text, model: p.model.clone() });
                }
                Err(f) => {
                    log_call(db, p, req.purpose, started, &usage, Some(&f.message))?;
                    let refused = matches!(f.status, Some(401 | 403 | 429));
                    if refused && !on_backup && text.is_empty() {
                        let backup = crate::secrets::backup_id(&p.id);
                        if key_for(&backup).ok().flatten().is_some() {
                            on_backup = true;
                            key_id = backup;
                            emit(Event::Fallback { from: p.label.clone(), reason: "trying the backup key".into() });
                            continue;
                        }
                    }
                    // An overloaded service usually recovers within seconds: wait and ask again.
                    if matches!(f.status, Some(503 | 529)) && text.is_empty() {
                        if let Some(&ms) = busy_waits.next() {
                            emit(Event::Fallback {
                                from: p.label.clone(),
                                reason: format!("the service is busy; trying again in {} s", ms.div_ceil(1000)),
                            });
                            tokio::select! {
                                _ = tokio::time::sleep(Duration::from_millis(ms)) => continue,
                                _ = cancel.cancelled() => return Err(Error::Model("stopped by you".into())),
                            }
                        }
                    }
                    let line = format!("{}: {}", p.label, f.message);
                    // Once text has reached the user, never silently re-run on another model.
                    if !f.retryable || !text.is_empty() {
                        return Err(Error::Model(line));
                    }
                    emit(Event::Fallback { from: p.label.clone(), reason: f.message });
                    failures.push(line);
                    continue 'providers;
                }
            }
        }
    }
    Err(Error::Model(if failures.is_empty() {
        "no model provider is enabled; add one on the Keys page".into()
    } else {
        format!("every provider failed. {}", failures.join(" | "))
    }))
}

/// What a quick key check found out.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyCheck {
    /// The provider accepted the key.
    Accepted,
    /// The provider could not be asked (offline, or it has no such check); the key was not judged.
    Unchecked,
}

/// Ask the provider to list its models, which costs nothing, to see whether it accepts `key`.
/// Only a clear refusal (401/403) is an error; the key is sent to the provider's own address only.
pub async fn check_key(p: &Provider, key: &str) -> Result<KeyCheck> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| Error::Model(e.to_string()))?;
    match adapters::check_request(&client, p, key).send().await {
        Ok(r) if r.status().is_success() => Ok(KeyCheck::Accepted),
        Ok(r) if matches!(r.status().as_u16(), 401 | 403) => Err(Error::Invalid(format!(
            "{} did not accept that key (HTTP {}). Check that you copied all of it, with no spaces.",
            p.label,
            r.status().as_u16()
        ))),
        _ => Ok(KeyCheck::Unchecked),
    }
}

/// The models this provider offers to this key that can write text, for a pick list.
pub async fn list_models(p: &Provider, key: Option<&str>) -> Result<Vec<String>> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| Error::Model(e.to_string()))?;
    let response = adapters::models_request(&client, p, key)
        .send()
        .await
        .map_err(|e| Error::Model(format!("could not reach {}: {}", p.label, e.without_url())))?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        let mut detail: String = adapters::error_message(&body).chars().take(200).collect();
        if let Some(k) = key.filter(|k| !k.is_empty()) {
            detail = detail.replace(k, "[key]");
        }
        return Err(Error::Model(format!("{} would not list its models (HTTP {}). {detail}", p.label, status.as_u16())));
    }
    Ok(adapters::parse_models(p.kind, &body))
}

/// A whole reply from the user's enabled providers (with fallback), for features that
/// need the finished text rather than a stream. Keys come from the OS keychain.
pub async fn complete(db: &Db, req: &ChatRequest, cancel: &CancellationToken) -> Result<Outcome> {
    let candidates = providers(db)?;
    chat(db, &candidates, crate::secrets::get, req, cancel, &|_| {}).await
}

/// The first JSON object or array in a model reply, whether bare or in a ```json fence.
/// Models often wrap structured answers in prose; this finds the value and parses it.
pub fn extract_json(text: &str) -> Result<serde_json::Value> {
    let fenced = text.split("```").enumerate().filter(|(i, _)| i % 2 == 1).map(|(_, block)| {
        block.trim_start_matches(|c: char| c.is_ascii_alphabetic()).trim()
    });
    for candidate in fenced.chain(std::iter::once(text.trim())) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(candidate) {
            if v.is_object() || v.is_array() {
                return Ok(v);
            }
        }
    }
    // Fall back to the first balanced {...} or [...] that parses.
    for (start, open) in text.char_indices().filter(|(_, c)| *c == '{' || *c == '[') {
        let mut stream = serde_json::Deserializer::from_str(&text[start..]).into_iter::<serde_json::Value>();
        if let Some(Ok(v)) = stream.next() {
            if (open == '{' && v.is_object()) || (open == '[' && v.is_array()) {
                return Ok(v);
            }
        }
    }
    Err(Error::Model("the model did not reply with the structured data that was asked for".into()))
}

/// One provider, one try. Ok(true) means the reply hit the token limit.
#[allow(clippy::too_many_arguments)]
async fn attempt<K>(
    client: &reqwest::Client,
    p: &Provider,
    key_id: &str,
    key_for: &K,
    req: &ChatRequest,
    emit: &(dyn Fn(Event) + Send + Sync),
    text: &mut String,
    usage: &mut Usage,
) -> std::result::Result<bool, Failure>
where
    K: Fn(&str) -> Result<Option<String>>,
{
    let retry = |message: String| Failure { message, retryable: true, status: None };
    let key = key_for(key_id).map_err(|e| retry(e.to_string()))?;
    if key.is_none() && p.kind != Kind::OpenaiCompatible {
        return Err(retry("no API key saved; add one on the Keys page".into()));
    }
    if req.web_search && !adapters::can_search(p) {
        return Err(retry("this provider or model cannot search the web".into()));
    }
    let request = adapters::request(client, p, key.as_deref(), req);
    let response = tokio::time::timeout(IDLE_TIMEOUT, request.send())
        .await
        .map_err(|_| retry("timed out".into()))?
        .map_err(|e| retry(format!("connection failed: {}", e.without_url())))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        let mut detail: String = adapters::error_message(&body).chars().take(300).collect();
        if let Some(k) = key.as_deref().filter(|k| !k.is_empty()) {
            detail = detail.replace(k, "[key]");
        }
        let retryable =
            matches!(status.as_u16(), 401 | 403 | 404 | 408 | 429) || status.is_server_error();
        return Err(Failure { message: format!("HTTP {} {detail}", status.as_u16()), retryable, status: Some(status.as_u16()) });
    }

    let mut stream = response.bytes_stream();
    let mut parser = sse::Parser::default();
    let mut started = false;
    let mut finished = false;
    let mut truncated = false;
    loop {
        let chunk = tokio::time::timeout(IDLE_TIMEOUT, stream.next())
            .await
            .map_err(|_| retry("stream stalled".into()))?;
        let Some(chunk) = chunk else { break };
        let chunk = chunk.map_err(|e| retry(format!("stream failed: {}", e.without_url())))?;
        for data in parser.push(&chunk) {
            for piece in adapters::parse(p.kind, &data) {
                match piece {
                    adapters::Piece::Text(t) => {
                        if !started {
                            started = true;
                            emit(Event::Start { provider: p.label.clone(), model: p.model.clone() });
                        }
                        text.push_str(&t);
                        emit(Event::Delta { text: t });
                    }
                    adapters::Piece::Usage(u) => {
                        usage.input_tokens = u.input_tokens.or(usage.input_tokens);
                        usage.output_tokens = u.output_tokens.or(usage.output_tokens);
                    }
                    adapters::Piece::Stop { truncated: t } => {
                        finished = true;
                        truncated |= t;
                    }
                    adapters::Piece::Error(m) => return Err(retry(m)),
                }
            }
        }
    }
    if !finished {
        return Err(retry("stream ended before the reply was complete".into()));
    }
    if text.is_empty() {
        return Err(retry("empty reply".into()));
    }
    Ok(truncated)
}

#[cfg(test)]
mod tests;

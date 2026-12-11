//! Wire formats: Anthropic Messages, Gemini, and OpenAI Chat Completions (also used
//! by any OpenAI-compatible server).
use super::{ChatRequest, Kind, Provider, Usage};
use serde_json::{json, Value};

#[derive(Debug, PartialEq)]
pub enum Piece {
    Text(String),
    Usage(Usage),
    Stop { truncated: bool },
    Error(String),
}

pub fn request(
    client: &reqwest::Client,
    p: &Provider,
    key: Option<&str>,
    req: &ChatRequest,
) -> reqwest::RequestBuilder {
    let base = p.base_url.trim_end_matches('/');
    let key = key.unwrap_or("");
    match p.kind {
        Kind::Anthropic => client
            .post(format!("{base}/v1/messages"))
            .header("x-api-key", key)
            .header("anthropic-version", "2023-06-01")
            .json(&json!({
                "model": p.model, "max_tokens": req.max_tokens, "system": req.system,
                "messages": req.messages, "stream": true,
            })),
        Kind::Gemini => {
            let contents: Vec<Value> = req
                .messages
                .iter()
                .map(|m| {
                    let role = if m.role == "assistant" { "model" } else { "user" };
                    json!({ "role": role, "parts": [{ "text": m.content }] })
                })
                .collect();
            // Key goes in a header, never in the URL, so it cannot show up in errors or logs.
            client
                .post(format!("{base}/models/{}:streamGenerateContent?alt=sse", p.model))
                .header("x-goog-api-key", key)
                .json(&json!({
                    "systemInstruction": { "parts": [{ "text": req.system }] },
                    "contents": contents,
                    "generationConfig": { "maxOutputTokens": req.max_tokens },
                }))
        }
        Kind::Openai | Kind::OpenaiCompatible => {
            let mut messages = vec![json!({ "role": "system", "content": req.system })];
            messages.extend(req.messages.iter().map(|m| json!(m)));
            let mut body = json!({
                "model": p.model, "messages": messages, "stream": true,
                "stream_options": { "include_usage": true },
            });
            // OpenAI renamed this field; compatible servers still expect the old name.
            let field = if p.kind == Kind::Openai { "max_completion_tokens" } else { "max_tokens" };
            body[field] = json!(req.max_tokens);
            let builder = client.post(format!("{base}/chat/completions")).json(&body);
            if key.is_empty() {
                builder
            } else {
                builder.bearer_auth(key)
            }
        }
    }
}

pub fn error_message(body: &str) -> String {
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| {
            v.pointer("/error/message")
                .or_else(|| v.pointer("/0/error/message"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| body.trim().to_string())
}

pub fn parse(kind: Kind, data: &str) -> Vec<Piece> {
    let mut out = Vec::new();
    if data == "[DONE]" {
        return out;
    }
    let Ok(v) = serde_json::from_str::<Value>(data) else { return out };
    if let Some(msg) = v.pointer("/error/message").and_then(Value::as_str) {
        out.push(Piece::Error(msg.to_string()));
        return out;
    }
    let num = |path: &str| v.pointer(path).and_then(Value::as_u64);
    let text = |path: &str| v.pointer(path).and_then(Value::as_str);
    match kind {
        Kind::Anthropic => match text("/type") {
            Some("message_start") => out.push(Piece::Usage(Usage {
                input_tokens: num("/message/usage/input_tokens"),
                output_tokens: None,
            })),
            Some("content_block_delta") => {
                if let Some(t) = text("/delta/text") {
                    out.push(Piece::Text(t.to_string()));
                }
            }
            Some("message_delta") => {
                out.push(Piece::Usage(Usage {
                    input_tokens: None,
                    output_tokens: num("/usage/output_tokens"),
                }));
                if let Some(reason) = text("/delta/stop_reason") {
                    out.push(Piece::Stop { truncated: reason == "max_tokens" });
                }
            }
            _ => {}
        },
        Kind::Gemini => {
            if let Some(parts) = v.pointer("/candidates/0/content/parts").and_then(Value::as_array) {
                for part in parts {
                    if part.get("thought").and_then(Value::as_bool) == Some(true) {
                        continue;
                    }
                    if let Some(t) = part.get("text").and_then(Value::as_str) {
                        out.push(Piece::Text(t.to_string()));
                    }
                }
            }
            if v.get("usageMetadata").is_some() {
                out.push(Piece::Usage(Usage {
                    input_tokens: num("/usageMetadata/promptTokenCount"),
                    output_tokens: num("/usageMetadata/candidatesTokenCount"),
                }));
            }
            match text("/candidates/0/finishReason") {
                Some("STOP") => out.push(Piece::Stop { truncated: false }),
                Some("MAX_TOKENS") => out.push(Piece::Stop { truncated: true }),
                Some(other) => out.push(Piece::Error(format!("reply blocked: {other}"))),
                None => {}
            }
        }
        Kind::Openai | Kind::OpenaiCompatible => {
            if let Some(t) = text("/choices/0/delta/content").filter(|t| !t.is_empty()) {
                out.push(Piece::Text(t.to_string()));
            }
            if let Some(reason) = text("/choices/0/finish_reason") {
                out.push(Piece::Stop { truncated: reason == "length" });
            }
            if v.pointer("/usage/prompt_tokens").is_some() {
                out.push(Piece::Usage(Usage {
                    input_tokens: num("/usage/prompt_tokens"),
                    output_tokens: num("/usage/completion_tokens"),
                }));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_each_wire_format() {
        let a = parse(
            Kind::Anthropic,
            r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}"#,
        );
        assert_eq!(a, [Piece::Text("hi".into())]);
        let o = parse(
            Kind::Openai,
            r#"{"choices":[{"delta":{"content":"hi"},"finish_reason":"length"}]}"#,
        );
        assert_eq!(o, [Piece::Text("hi".into()), Piece::Stop { truncated: true }]);
        let g = parse(
            Kind::Gemini,
            r#"{"candidates":[{"content":{"parts":[{"text":"hi"}]},"finishReason":"STOP"}]}"#,
        );
        assert_eq!(g, [Piece::Text("hi".into()), Piece::Stop { truncated: false }]);
    }
}

//! Fallback behaviour against real local HTTP servers.
use super::*;
use std::sync::Mutex;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// Serve one canned HTTP response and return the base URL.
async fn server(status: &str, body: &str) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let reply = format!(
        "HTTP/1.1 {status}\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    tokio::spawn(async move {
        let (mut sock, _) = listener.accept().await.unwrap();
        let mut buf = vec![0u8; 65536];
        let _ = sock.read(&mut buf).await;
        let _ = sock.write_all(reply.as_bytes()).await;
        let _ = sock.shutdown().await;
    });
    url
}

fn provider(id: &str, url: String, priority: i64) -> Provider {
    Provider {
        id: id.into(),
        kind: Kind::OpenaiCompatible,
        label: id.into(),
        base_url: url,
        model: "m".into(),
        priority,
        enabled: true,
        input_price: Some(1.0),
        output_price: Some(2.0),
    }
}

const GOOD: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"hello\"}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":1}}\n\ndata: [DONE]\n\n";
const CUT: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"half\"}}]}\n\n";

async fn run(list: &[Provider]) -> (Result<Outcome>, Vec<Event>, Db) {
    run_with(list, |_| Ok(None)).await
}

async fn run_with(
    list: &[Provider],
    keys: impl Fn(&str) -> Result<Option<String>>,
) -> (Result<Outcome>, Vec<Event>, Db) {
    let db = Db::open_in_memory().unwrap();
    let events = Mutex::new(Vec::new());
    let req = ChatRequest {
        purpose: "Say hello",
        system: "s".into(),
        messages: vec![Message { role: "user".into(), content: "hi".into() }],
        max_tokens: 10,
        web_search: false,
    };
    let result = chat(&db, list, keys, &req, &CancellationToken::new(), &|e| {
        events.lock().unwrap().push(e)
    })
    .await;
    (result, events.into_inner().unwrap(), db)
}

#[tokio::test]
async fn falls_back_on_rate_limit() {
    let list = [
        provider("a", server("429 Too Many Requests", "{\"error\":{\"message\":\"slow down\"}}").await, 1),
        provider("b", server("200 OK", GOOD).await, 2),
    ];
    let (result, events, db) = run(&list).await;
    assert_eq!(result.unwrap().text, "hello");
    assert!(matches!(&events[0], Event::Fallback { from, reason } if from == "a" && reason.contains("slow down")));
    let calls: i64 = db
        .conn()
        .query_row("SELECT count(*) FROM model_calls", [], |r| r.get(0))
        .unwrap();
    assert_eq!(calls, 2);
    let cost: f64 = db
        .conn()
        .query_row("SELECT cost_estimate FROM model_calls WHERE error IS NULL", [], |r| r.get(0))
        .unwrap();
    assert!((cost - 0.000005).abs() < 1e-12);
}

#[tokio::test]
async fn bad_request_does_not_fall_back() {
    let list = [
        provider("a", server("400 Bad Request", "{\"error\":{\"message\":\"bad\"}}").await, 1),
        provider("b", server("200 OK", GOOD).await, 2),
    ];
    let (result, events, _) = run(&list).await;
    assert!(result.unwrap_err().to_string().contains("HTTP 400"));
    assert!(events.is_empty());
}

#[tokio::test]
async fn mid_stream_failure_is_reported_not_retried() {
    let list = [
        provider("a", server("200 OK", CUT).await, 1),
        provider("b", server("200 OK", GOOD).await, 2),
    ];
    let (result, events, _) = run(&list).await;
    assert!(result.unwrap_err().to_string().contains("before the reply was complete"));
    assert!(!events.iter().any(|e| matches!(e, Event::Fallback { .. })));
}

#[test]
fn rejects_plain_http_to_remote_hosts() {
    let db = Db::open_in_memory().unwrap();
    assert!(save_provider(&db, &provider("a", "http://example.com/v1".into(), 1)).is_err());
    assert!(save_provider(&db, &provider("a", "http://localhost.evil.com".into(), 1)).is_err());
    assert!(save_provider(&db, &provider("a", "http://localhost:1@evil.example/v1".into(), 1)).is_err());
    assert!(save_provider(&db, &provider("a", "https://u:p@example.com/v1".into(), 1)).is_err());
    assert!(save_provider(&db, &provider("a", "http://[::1]:8080/v1".into(), 1)).is_ok());
    assert!(save_provider(&db, &provider("a", "http://localhost:1234/v1".into(), 1)).is_ok());
}

#[test]
fn extracts_json_from_model_replies() {
    assert_eq!(extract_json("{\"a\":1}").unwrap()["a"], 1);
    assert_eq!(extract_json("Here you go:\n```json\n{\"a\":2}\n```\nThanks").unwrap()["a"], 2);
    assert_eq!(extract_json("Sure! {\"a\": {\"b\": [3]}} hope that helps").unwrap()["a"]["b"][0], 3);
    assert!(extract_json("[1, 2]").unwrap().is_array());
    assert!(extract_json("no data here {oops").is_err());
}

/// A server that answers every request: `good_key` gets `ok`, anything else gets `refusal`.
/// Returns the base URL and the Authorization headers it saw, in order.
async fn key_server(good_key: &'static str, ok: &'static str, refusal: &'static str) -> (String, std::sync::Arc<Mutex<Vec<String>>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let seen = std::sync::Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { return };
            let mut buf = vec![0u8; 65536];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            let head = String::from_utf8_lossy(&buf[..n]).to_lowercase();
            let auth = head.lines().find(|l| l.starts_with("authorization:")).unwrap_or("").to_string();
            let good = auth.contains(good_key);
            log.lock().unwrap().push(auth);
            let (status, body) = if good { ("200 OK", ok) } else { ("401 Unauthorized", refusal) };
            let reply = format!(
                "HTTP/1.1 {status}\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = sock.write_all(reply.as_bytes()).await;
            let _ = sock.shutdown().await;
        }
    });
    (url, seen)
}

fn keys(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Result<Option<String>> {
    move |id| Ok(pairs.iter().find(|(k, _)| *k == id).map(|(_, v)| v.to_string()))
}

const REFUSED: &str = "{\"error\":{\"message\":\"bad key\"}}";

#[tokio::test]
async fn a_refused_key_is_retried_once_with_the_backup_key() {
    let (url, seen) = key_server("backupkey", GOOD, REFUSED).await;
    let list = [provider("a", url, 1)];
    let (result, events, _) = run_with(&list, keys(&[("a", "mainkey"), ("a:backup", "backupkey")])).await;
    assert_eq!(result.unwrap().text, "hello");
    assert!(matches!(&events[0], Event::Fallback { from, reason } if from == "a" && reason.contains("backup key")));
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert!(seen[0].contains("mainkey") && seen[1].contains("backupkey"));
}

#[tokio::test]
async fn the_backup_key_is_not_tried_after_text_arrived() {
    let (url, seen) = key_server("mainkey", CUT, REFUSED).await;
    let list = [provider("a", url, 1)];
    let (result, events, _) = run_with(&list, keys(&[("a", "mainkey"), ("a:backup", "backupkey")])).await;
    assert!(result.unwrap_err().to_string().contains("before the reply was complete"));
    assert!(events.iter().all(|e| !matches!(e, Event::Fallback { .. })));
    assert_eq!(seen.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn without_a_backup_key_the_next_provider_is_used_and_a_bad_backup_is_tried_only_once() {
    let (url, seen) = key_server("nothing", GOOD, REFUSED).await;
    let list = [provider("a", url.clone(), 1), provider("b", server("200 OK", GOOD).await, 2)];
    let (result, events, _) = run_with(&list, keys(&[("a", "mainkey")])).await;
    assert_eq!(result.unwrap().text, "hello");
    assert!(matches!(&events[0], Event::Fallback { from, reason } if from == "a" && reason.contains("bad key")));
    assert_eq!(seen.lock().unwrap().len(), 1);

    // A backup that is refused too is not retried again; the next provider takes over.
    let list = [provider("a", url, 1), provider("b", server("200 OK", GOOD).await, 2)];
    let (result, events, _) = run_with(&list, keys(&[("a", "mainkey"), ("a:backup", "alsobad")])).await;
    assert_eq!(result.unwrap().text, "hello");
    assert!(matches!(&events[0], Event::Fallback { reason, .. } if reason.contains("backup key")));
    assert!(matches!(&events[1], Event::Fallback { reason, .. } if reason.contains("bad key")));
    assert_eq!(seen.lock().unwrap().len(), 3);
}

/// Serve the given responses to successive connections, then count further calls.
async fn sequence(replies: Vec<(&'static str, &'static str)>) -> (String, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counter = calls.clone();
    tokio::spawn(async move {
        loop {
            let (mut sock, _) = listener.accept().await.unwrap();
            let n = counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let (status, body) = replies.get(n).copied().unwrap_or(("503 Service Unavailable", "{}"));
            let reply = format!(
                "HTTP/1.1 {status}\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            let mut buf = vec![0u8; 65536];
            let _ = sock.read(&mut buf).await;
            let _ = sock.write_all(reply.as_bytes()).await;
            let _ = sock.shutdown().await;
        }
    });
    (url, calls)
}

const BUSY: (&str, &str) = ("503 Service Unavailable", "{\"error\":{\"message\":\"high demand\"}}");

#[tokio::test]
async fn busy_provider_is_asked_again_before_giving_up() {
    let (url, calls) = sequence(vec![BUSY, BUSY, ("200 OK", GOOD)]).await;
    let (result, events, _db) = run(&[provider("a", url, 0)]).await;
    assert_eq!(result.unwrap().text, "hello");
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 3);
    assert_eq!(events.iter().filter(|e| matches!(e, Event::Fallback { reason, .. } if reason.contains("busy"))).count(), 2);
}

#[tokio::test]
async fn a_provider_that_stays_busy_falls_back_to_the_next() {
    let (busy, calls) = sequence(vec![]).await;
    let good = server("200 OK", GOOD).await;
    let (result, _events, _db) = run(&[provider("a", busy, 0), provider("b", good, 1)]).await;
    assert_eq!(result.unwrap().text, "hello");
    // One first try plus two waits, then the next provider.
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 3);
}

#[test]
fn model_lists_keep_only_text_models() {
    let gemini = r#"{"models":[
        {"name":"models/gemini-3.8-flash","supportedGenerationMethods":["generateContent","countTokens"]},
        {"name":"models/text-embedding-9","supportedGenerationMethods":["embedContent"]},
        {"name":"models/gemini-3.5-pro","supportedGenerationMethods":["generateContent"]}]}"#;
    assert_eq!(adapters::parse_models(Kind::Gemini, gemini), vec!["gemini-3.5-pro", "gemini-3.8-flash"]);
    let openai = r#"{"data":[{"id":"gpt-6.2-sol"},{"id":"text-embedding-4"},{"id":"gpt-6-tts"}]}"#;
    assert_eq!(adapters::parse_models(Kind::Openai, openai), vec!["gpt-6.2-sol"]);
    assert!(adapters::parse_models(Kind::Anthropic, "not json").is_empty());
}

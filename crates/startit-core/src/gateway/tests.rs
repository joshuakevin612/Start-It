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
    let db = Db::open_in_memory().unwrap();
    let events = Mutex::new(Vec::new());
    let req = ChatRequest {
        system: "s".into(),
        messages: vec![Message { role: "user".into(), content: "hi".into() }],
        max_tokens: 10,
    };
    let result = chat(&db, list, |_| Ok(None), &req, &CancellationToken::new(), &|e| {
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

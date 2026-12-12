//! Test helpers: a local OpenAI-compatible SSE model server and plain HTTP servers.
pub use startit_core::db::Db;

use startit_core::gateway::{self, Kind, Provider};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub struct Mock {
    pub url: String,
    seen: Arc<Mutex<Vec<String>>>,
}

impl Mock {
    /// Raw request bodies received so far.
    pub fn requests(&self) -> Vec<String> {
        self.seen.lock().unwrap().clone()
    }
}

/// Read one HTTP request; returns (head, body).
pub async fn read_request(sock: &mut tokio::net::TcpStream) -> (String, String) {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let n = sock.read(&mut chunk).await.unwrap_or(0);
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..end]).to_string();
            let len = head
                .lines()
                .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)))
                .unwrap_or(0);
            while buf.len() < end + 4 + len {
                let n = sock.read(&mut chunk).await.unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
            }
            let body = String::from_utf8_lossy(&buf[(end + 4).min(buf.len())..]).to_string();
            return (head, body);
        }
    }
    (String::new(), String::new())
}

/// A model server. `reply` gets the raw request body and returns the reply text,
/// or None to answer with HTTP 400 (not retried by the gateway).
pub async fn mock_model(reply: impl Fn(&str) -> Option<String> + Send + Sync + 'static) -> Mock {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let reply = Arc::new(reply);
    let log = seen.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { return };
            let reply = reply.clone();
            let log = log.clone();
            tokio::spawn(async move {
                let (_, body) = read_request(&mut sock).await;
                log.lock().unwrap().push(body.clone());
                let response = match reply(&body) {
                    Some(text) => {
                        let sse = format!(
                            "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
                            serde_json::json!({"choices":[{"delta":{"content": text}}]}),
                            serde_json::json!({"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1}}),
                        );
                        format!(
                            "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{sse}",
                            sse.len()
                        )
                    }
                    None => {
                        let b = r#"{"error":{"message":"rejected by test"}}"#;
                        format!("HTTP/1.1 400 Bad Request\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{b}", b.len())
                    }
                };
                let _ = sock.write_all(response.as_bytes()).await;
                let _ = sock.shutdown().await;
            });
        }
    });
    Mock { url, seen }
}

/// Save a provider that points at the mock. Ids are unique so tests never share keychain entries.
pub fn add_provider(db: &Db, url: &str) {
    add_provider_model(db, url, "mock-model");
}

/// Like `add_provider`, with a model name the gateway treats as able to search the web.
pub fn add_search_provider(db: &Db, url: &str) {
    add_provider_model(db, url, "mock-search");
}

fn add_provider_model(db: &Db, url: &str, model: &str) {
    static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    gateway::save_provider(
        db,
        &Provider {
            id: format!("launchpad-test-{}-{n}", std::process::id()),
            kind: Kind::OpenaiCompatible,
            label: "mock".into(),
            base_url: url.into(),
            model: model.into(),
            priority: 1,
            enabled: true,
            input_price: None,
            output_price: None,
        },
    )
    .unwrap();
}

/// A tiny HTTP server: `route(path)` returns (status, content-type, extra headers, body) or None for 404.
pub type Route = (u16, &'static str, Vec<(String, String)>, Vec<u8>);

pub async fn http_server(route: impl Fn(&str, &str) -> Option<Route> + Send + Sync + 'static) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let log = Arc::new(Mutex::new(Vec::new()));
    let route = Arc::new(route);
    let seen = log.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { return };
            let route = route.clone();
            let seen = seen.clone();
            tokio::spawn(async move {
                let (head, body) = read_request(&mut sock).await;
                let mut first = head.lines().next().unwrap_or("").split_whitespace();
                let (method, path) = (first.next().unwrap_or("").to_string(), first.next().unwrap_or("").to_string());
                seen.lock().unwrap().push(format!("{method} {path}\n{head}\n\n{body}"));
                let (status, ctype, headers, payload) = route(&path, &format!("{method}\n{head}\n\n{body}"))
                    .unwrap_or((404, "text/plain", vec![], b"not found".to_vec()));
                let mut out = format!("HTTP/1.1 {status} X\r\ncontent-type: {ctype}\r\ncontent-length: {}\r\nconnection: close\r\n", payload.len());
                for (k, v) in headers {
                    out.push_str(&format!("{k}: {v}\r\n"));
                }
                out.push_str("\r\n");
                let _ = sock.write_all(out.as_bytes()).await;
                let _ = sock.write_all(&payload).await;
                let _ = sock.shutdown().await;
            });
        }
    });
    (url, log)
}

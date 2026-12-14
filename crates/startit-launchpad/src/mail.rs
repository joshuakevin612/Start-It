//! Sends one email, from the owner's Gmail, to one person in their list. Only ever on the
//! owner's click (the UI confirms first); there is no bulk send and no agent command for it.
use crate::leads;
use crate::llm::clean;
use lettre::message::{header::ContentType, Mailbox};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use startit_core::db::{now_ms, Db};
use startit_core::{secrets, Error, Result};
use std::time::Duration;

pub const KEYCHAIN_ID: &str = "service:gmail";
/// Far below Gmail's own limit; keeps a mistake from turning into a flood.
pub const DAILY_LIMIT: i64 = 100;

#[derive(Serialize, Deserialize, Clone)]
pub struct Account {
    pub address: String,
    password: String,
}

impl Account {
    /// Google shows an app password as four groups of four letters; the spaces are not part of it.
    pub fn new(address: &str, password: &str) -> Result<Account> {
        let address = address.trim().to_lowercase();
        let password: String = password.chars().filter(|c| !c.is_whitespace()).collect();
        if !leads::valid_email(&address) {
            return Err(Error::Invalid("that does not look like an email address".into()));
        }
        if password.len() != 16 || !password.chars().all(|c| c.is_ascii_alphabetic()) {
            return Err(Error::Invalid(
                "a Google app password is 16 letters. Your normal Gmail password will not work here.".into(),
            ));
        }
        Ok(Account { address, password })
    }
}

pub fn save(account: &Account) -> Result<()> {
    let json = serde_json::to_string(account).map_err(|e| Error::Invalid(e.to_string()))?;
    secrets::set(KEYCHAIN_ID, &json)
}

pub fn load() -> Result<Option<Account>> {
    Ok(secrets::get(KEYCHAIN_ID)?.and_then(|json| serde_json::from_str(&json).ok()))
}

pub fn delete() -> Result<()> {
    secrets::delete(KEYCHAIN_ID)
}

/// Where to connect. `local` is a plain-text test server on this computer.
pub enum Server {
    Gmail,
    Local(u16),
}

impl Server {
    /// Development builds only: `STARTIT_SMTP_PORT` points sending at a test server.
    pub fn current() -> Server {
        match std::env::var("STARTIT_SMTP_PORT").ok().and_then(|p| p.parse().ok()) {
            Some(port) if cfg!(debug_assertions) => Server::Local(port),
            _ => Server::Gmail,
        }
    }

    fn transport(&self, account: &Account) -> Result<AsyncSmtpTransport<Tokio1Executor>> {
        let builder = match self {
            Server::Gmail => AsyncSmtpTransport::<Tokio1Executor>::relay("smtp.gmail.com")
                .map_err(|e| Error::Invalid(e.to_string()))?
                .credentials(Credentials::new(account.address.clone(), account.password.clone())),
            Server::Local(port) => AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous("127.0.0.1").port(*port),
        };
        Ok(builder.timeout(Some(Duration::from_secs(30))).build())
    }
}

fn failed(e: lettre::transport::smtp::Error) -> Error {
    let text = e.to_string();
    Error::Invalid(if text.contains("535") || text.contains("534") {
        "Gmail did not accept the address and app password. Check both on the Keys page.".into()
    } else {
        format!("could not reach Gmail: {text}")
    })
}

/// Signs in without sending anything.
pub async fn check(server: &Server, account: &Account) -> Result<()> {
    match server.transport(account)?.test_connection().await {
        Ok(true) => Ok(()),
        Ok(false) => Err(Error::Invalid("could not reach Gmail".into())),
        Err(e) => Err(failed(e)),
    }
}

fn sent_today(db: &Db) -> Result<i64> {
    Ok(db.conn().query_row(
        "SELECT count(*) FROM lead_events WHERE kind='sent' AND at>?1",
        [now_ms() - 24 * 60 * 60 * 1000],
        |r| r.get(0),
    )?)
}

/// Sends the owner's text to this person, records it, and moves a new person to "contacted".
pub async fn send(db: &Db, server: &Server, account: &Account, lead_id: i64, subject: &str, body: &str) -> Result<()> {
    let subject = clean(&subject.replace(['\r', '\n'], " "), 150);
    let body = clean(body, 4000);
    if subject.is_empty() || body.is_empty() {
        return Err(Error::Invalid("write a subject and a message first".into()));
    }
    let (email, stage): (String, String) = db
        .conn()
        .query_row("SELECT email,stage FROM leads WHERE id=?1", [lead_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| Error::Invalid("that person is no longer in your list".into()))?;
    if stage == "not_interested" {
        return Err(Error::Invalid("this person is marked not interested, so StartIt will not email them".into()));
    }
    if sent_today(db)? >= DAILY_LIMIT {
        return Err(Error::Invalid(format!("{DAILY_LIMIT} emails were sent in the last day. Try again tomorrow.")));
    }
    let mailbox = |a: &str| a.parse::<Mailbox>().map_err(|_| Error::Invalid(format!("{a} is not a usable email address")));
    let message = Message::builder()
        .from(mailbox(&account.address)?)
        .to(mailbox(&email)?)
        .subject(subject.clone())
        .header(ContentType::TEXT_PLAIN)
        .body(body.clone())
        .map_err(|e| Error::Invalid(e.to_string()))?;
    server.transport(account)?.send(message).await.map_err(failed)?;
    db.conn().execute(
        "INSERT INTO lead_events(lead_id,at,kind,text) VALUES(?1,?2,'sent',?3)",
        params![lead_id, now_ms(), format!("Subject: {subject}\n\n{body}")],
    )?;
    if stage == "new" {
        crate::crm::set_stage(db, lead_id, "contacted")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{crm, venture};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    /// Accepts one message and hands back everything the client said.
    async fn server() -> (u16, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let (read, mut write) = socket.into_split();
            let mut lines = BufReader::new(read).lines();
            let (mut seen, mut data) = (String::new(), false);
            write.write_all(b"220 test\r\n").await.unwrap();
            while let Ok(Some(line)) = lines.next_line().await {
                seen.push_str(&line);
                seen.push('\n');
                let reply: &[u8] = if data {
                    if line != "." {
                        continue;
                    }
                    data = false;
                    b"250 ok\r\n"
                } else if line == "DATA" {
                    data = true;
                    b"354 go\r\n"
                } else if line == "QUIT" {
                    break;
                } else {
                    b"250 ok\r\n"
                };
                write.write_all(reply).await.unwrap();
            }
            seen
        });
        (port, task)
    }

    #[test]
    fn app_passwords_are_checked() {
        assert_eq!(Account::new(" Me@Gmail.com ", "abcd efgh ijkl mnop").unwrap().password, "abcdefghijklmnop");
        assert!(Account::new("me@gmail.com", "hunter2").is_err());
        assert!(Account::new("nope", "abcdefghijklmnop").is_err());
    }

    #[tokio::test]
    async fn sends_records_and_respects_not_interested() {
        let db = Db::open_in_memory().unwrap();
        let v = venture::create(&db, "A", None).unwrap();
        let id = crm::add(&db, &v.id, "ann@example.com", "Ann", "").unwrap();
        let account = Account::new("me@gmail.com", "abcdefghijklmnop").unwrap();
        let (port, task) = server().await;
        let server = Server::Local(port);
        assert!(send(&db, &server, &account, id, "Hi", "  ").await.is_err());
        send(&db, &server, &account, id, "Hello\r\nBcc: x@evil.example", "Are you free?").await.unwrap();
        let seen = task.await.unwrap();
        assert!(seen.contains("RCPT TO:<ann@example.com>") && seen.contains("Are you free?"), "{seen}");
        assert!(!seen.contains("RCPT TO:<x@evil.example>"));
        assert!(!seen.lines().any(|l| l.starts_with("Bcc:")));
        assert_eq!(crm::events(&db, id).unwrap().iter().filter(|e| e.kind == "sent").count(), 1);
        assert_eq!(leads::list(&db, &v.id).unwrap()[0].stage, "contacted");
        crm::set_stage(&db, id, "not_interested").unwrap();
        assert!(send(&db, &server, &account, id, "Hi", "again").await.is_err());
    }
}

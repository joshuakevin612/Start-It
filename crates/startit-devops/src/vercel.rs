//! Vercel REST API client and deployment cache. Endpoints follow https://vercel.com/docs/rest-api:
//! `POST /v2/files`, `POST /v13/deployments`, `GET /v13/deployments/{id}`, `GET /v7/deployments`,
//! `GET /v3/deployments/{id}/events`, `GET /v10/projects`, `POST /v10/projects/{id}/env`, `GET /v2/user`.
//!
//! Private Blob stores (lead capture) use the endpoints the official Vercel CLI calls for
//! `vercel blob create-store --access private --yes` (vercel/vercel, packages/cli/src/commands/blob/store-add.ts
//! and util/integration-resource/connect-resource-to-project.ts):
//! `GET /v1/storage/stores`, `POST /v1/storage/stores/blob`, `POST /v1/storage/stores/{id}/connections`,
//! plus `GET /v9/projects/{idOrName}` (docs), `GET /v10/projects/{id}/env` and
//! `GET /v1/projects/{id}/env/{envId}` (docs: decrypted value) and `GET /v3/env/pull/{projectId}/{target}`
//! (what `vercel env pull` calls; it carries the short-lived `VERCEL_OIDC_TOKEN`).
//! The token stays in the OS keychain and is only ever sent as a bearer header.
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use startit_core::db::{now_ms, Db};
use startit_core::{gatekeeper, secrets, Error, Result};
use std::collections::BTreeSet;
use std::time::Duration;

pub const API: &str = "https://api.vercel.com";
pub const KEYCHAIN_ID: &str = "service:vercel";
const NOT_CONNECTED: &str = "add your Vercel token on the Keys page first";

pub struct DeployFile {
    pub path: String,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Deployment {
    pub id: String,
    pub url: Option<String>,
    pub state: String,
    pub target: Option<String>,
    pub created_at: i64,
    pub project_id: String,
    pub project_name: String,
    pub aliases: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Account {
    pub username: String,
    pub name: Option<String>,
    pub email: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub framework: Option<String>,
    pub updated_at: i64,
    pub production_urls: Vec<String>,
}

/// A Blob store as listed by Vercel.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BlobStore {
    pub id: String,
    pub name: String,
    /// "private" or "public" when Vercel says so.
    pub access: Option<String>,
    /// Ids of the projects the store is connected to.
    pub project_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LogLine {
    pub at: i64,
    pub kind: String,
    pub text: String,
}

pub struct Vercel {
    base: String,
    token: String,
    /// Optional second token, used once when Vercel refuses the first.
    backup: Option<String>,
    team: Option<String>,
    http: reqwest::Client,
}

fn https(host: &str) -> String {
    if host.contains("://") {
        host.to_string()
    } else {
        format!("https://{host}")
    }
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

/// A deployment from any of the endpoints, which name the same fields slightly differently.
pub fn parse_deployment(v: &Value) -> Result<Deployment> {
    let id = text(v, "id").or_else(|| text(v, "uid")).ok_or_else(|| Error::Service("Vercel sent a deployment without an id".into()))?;
    let aliases =
        v.get("alias").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(https).collect()).unwrap_or_default();
    Ok(Deployment {
        id,
        url: text(v, "url").map(|u| https(&u)),
        state: text(v, "readyState").or_else(|| text(v, "state")).or_else(|| text(v, "status")).unwrap_or_else(|| "UNKNOWN".into()),
        target: text(v, "target"),
        created_at: v.get("createdAt").or_else(|| v.get("created")).and_then(Value::as_i64).unwrap_or(0),
        project_id: text(v, "projectId").unwrap_or_default(),
        project_name: text(v, "name").unwrap_or_default(),
        aliases,
    })
}

pub fn is_final(state: &str) -> bool {
    !matches!(state, "QUEUED" | "INITIALIZING" | "BUILDING")
}

fn digest(data: &[u8]) -> String {
    Sha1::digest(data).iter().map(|b| format!("{b:02x}")).collect()
}

fn check_path(path: &str) -> Result<()> {
    let bad = path.is_empty() || path.starts_with('/') || path.contains('\\') || path.split('/').any(|p| p == ".." || p.is_empty());
    if bad {
        return Err(Error::Invalid(format!("\"{path}\" is not a valid deployment file path")));
    }
    Ok(())
}

impl Vercel {
    pub fn new(base: &str, token: &str, team: Option<&str>) -> Result<Vercel> {
        let token = token.trim();
        if token.is_empty() || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err(Error::Invalid("that does not look like a Vercel token".into()));
        }
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(120))
            // Never carry the token to a redirect target.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| Error::Service(e.without_url().to_string()))?;
        Ok(Vercel {
            base: base.trim_end_matches('/').to_string(),
            token: token.to_string(),
            backup: None,
            team: team.map(str::trim).filter(|t| !t.is_empty()).map(str::to_string),
            http,
        })
    }

    pub fn from_keychain(db: &Db) -> Result<Vercel> {
        let token = secrets::get(KEYCHAIN_ID)?.ok_or_else(|| Error::Invalid(NOT_CONNECTED.into()))?;
        let backup = secrets::get(&secrets::backup_id(KEYCHAIN_ID))?;
        Ok(Vercel::new(API, &token, db.setting("vercel.team")?.as_deref())?.with_backup(backup.as_deref()))
    }

    /// Use `token` once if Vercel refuses (401/403) the main token. A refused request did nothing,
    /// so repeating it cannot deploy twice.
    pub fn with_backup(mut self, token: Option<&str>) -> Vercel {
        self.backup = token.map(str::trim).filter(|t| !t.is_empty() && !t.chars().any(char::is_whitespace)).map(str::to_string);
        self
    }

    fn request(&self, method: reqwest::Method, path: &str, query: &[(&str, &str)]) -> reqwest::RequestBuilder {
        let mut q: Vec<(&str, &str)> = query.to_vec();
        if let Some(team) = &self.team {
            q.push(("teamId", team));
        }
        self.http.request(method, format!("{}{path}", self.base)).query(&q).bearer_auth(&self.token)
    }

    /// Send, and turn failures into readable errors that never contain the token.
    async fn send(&self, req: reqwest::RequestBuilder) -> Result<(reqwest::header::HeaderMap, String)> {
        let spare = if self.backup.is_some() { req.try_clone() } else { None };
        let mut resp = req.send().await.map_err(|e| Error::Service(format!("could not reach Vercel: {}", e.without_url())))?;
        if matches!(resp.status().as_u16(), 401 | 403) {
            if let (Some(backup), Some(spare)) = (&self.backup, spare) {
                let mut again = spare.build().map_err(|e| Error::Service(e.without_url().to_string()))?;
                let mut value = reqwest::header::HeaderValue::from_str(&format!("Bearer {backup}"))
                    .map_err(|_| Error::Invalid("the backup token has characters that cannot be sent".into()))?;
                value.set_sensitive(true);
                again.headers_mut().insert(reqwest::header::AUTHORIZATION, value);
                resp =
                    self.http.execute(again).await.map_err(|e| Error::Service(format!("could not reach Vercel: {}", e.without_url())))?;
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
            .and_then(|v| v.pointer("/error/message").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default();
        let detail = match &self.backup {
            Some(b) => detail.replace(b, "[token]"),
            None => detail,
        };
        let detail: String = gatekeeper::redact(&detail.replace(&self.token, "[token]")).chars().take(300).collect();
        Err(Error::Service(
            match status.as_u16() {
                401 | 403 => format!("Vercel rejected the token (HTTP {}). {detail}", status.as_u16()),
                300..=399 => "Vercel answered with a redirect, which was not followed".to_string(),
                code => format!("Vercel returned HTTP {code}. {detail}"),
            }
            .trim()
            .to_string(),
        ))
    }

    async fn json(&self, req: reqwest::RequestBuilder) -> Result<Value> {
        let (_, body) = self.send(req).await?;
        serde_json::from_str(&body).map_err(|_| Error::Service("Vercel sent a reply that is not JSON".into()))
    }

    pub async fn user(&self) -> Result<Account> {
        let v = self.json(self.request(reqwest::Method::GET, "/v2/user", &[])).await?;
        let u = v.get("user").unwrap_or(&v);
        Ok(Account {
            username: text(u, "username").ok_or_else(|| Error::Service("Vercel did not say who this token belongs to".into()))?,
            name: text(u, "name"),
            email: text(u, "email"),
        })
    }

    pub async fn projects(&self) -> Result<Vec<Project>> {
        let v = self.json(self.request(reqwest::Method::GET, "/v10/projects", &[("limit", "100")])).await?;
        let list = v.get("projects").or(Some(&v)).and_then(Value::as_array).cloned().unwrap_or_default();
        Ok(list.iter().filter_map(project).collect())
    }

    pub async fn deployments(&self, project_id: &str, limit: u32) -> Result<Vec<Deployment>> {
        let limit = limit.to_string();
        let v = self.json(self.request(reqwest::Method::GET, "/v7/deployments", &[("projectId", project_id), ("limit", &limit)])).await?;
        v.get("deployments").and_then(Value::as_array).map(|a| a.iter().map(parse_deployment).collect()).unwrap_or_else(|| Ok(Vec::new()))
    }

    pub async fn deployment(&self, id: &str) -> Result<Deployment> {
        check_id(id)?;
        parse_deployment(&self.json(self.request(reqwest::Method::GET, &format!("/v13/deployments/{id}"), &[])).await?)
    }

    /// Build output, secrets redacted.
    pub async fn events(&self, id: &str) -> Result<Vec<LogLine>> {
        check_id(id)?;
        let v = self
            .json(self.request(reqwest::Method::GET, &format!("/v3/deployments/{id}/events"), &[("builds", "1"), ("limit", "400")]))
            .await?;
        Ok(v.as_array().map(|a| a.iter().filter_map(log_line).collect()).unwrap_or_default())
    }

    /// Build the same deployment again. `production` is passed as the target; a preview keeps its own.
    pub async fn redeploy(&self, id: &str, name: &str, production: bool) -> Result<Deployment> {
        check_id(id)?;
        let mut body = json!({ "name": name, "deploymentId": id });
        if production {
            body["target"] = json!("production");
        }
        let req = self
            .request(reqwest::Method::POST, "/v13/deployments", &[("forceNew", "1"), ("skipAutoDetectionConfirmation", "1")])
            .json(&body);
        parse_deployment(&self.json(req).await?)
    }

    /// Upload each file by its SHA-1 digest, then create the deployment from the list.
    pub async fn deploy_files(&self, name: &str, files: &[DeployFile], production: bool) -> Result<Deployment> {
        if name.trim().is_empty() {
            return Err(Error::Invalid("a deployment needs a project name".into()));
        }
        if files.is_empty() {
            return Err(Error::Invalid("there are no files to deploy".into()));
        }
        let mut listed = Vec::new();
        let mut uploaded = BTreeSet::new();
        for f in files {
            check_path(&f.path)?;
            let sha = digest(&f.data);
            if uploaded.insert(sha.clone()) {
                let req = self
                    .request(reqwest::Method::POST, "/v2/files", &[])
                    .header("x-vercel-digest", &sha)
                    .header("content-type", "application/octet-stream")
                    .body(f.data.clone());
                self.send(req).await?;
            }
            listed.push(json!({ "file": f.path, "sha": sha, "size": f.data.len() }));
        }
        let mut body = json!({
            "name": name,
            "files": listed,
            "projectSettings": { "framework": null },
        });
        if production {
            body["target"] = json!("production");
        }
        let req = self.request(reqwest::Method::POST, "/v13/deployments", &[("skipAutoDetectionConfirmation", "1")]).json(&body);
        parse_deployment(&self.json(req).await?)
    }

    /// The id (`prj_...`) of a project given its name.
    pub async fn project_id(&self, name: &str) -> Result<String> {
        check_id(name)?;
        let v = self.json(self.request(reqwest::Method::GET, &format!("/v9/projects/{name}"), &[])).await?;
        text(&v, "id").ok_or_else(|| Error::Service("Vercel did not return the project's id".into()))
    }

    /// Blob stores of the account (or team), as the CLI lists them.
    pub async fn blob_stores(&self) -> Result<Vec<BlobStore>> {
        let v = self.json(self.request(reqwest::Method::GET, "/v1/storage/stores", &[])).await?;
        let list = v.get("stores").and_then(Value::as_array).cloned().unwrap_or_default();
        Ok(list
            .iter()
            .filter(|s| s.get("type").and_then(Value::as_str).is_none_or(|t| t == "blob"))
            .filter_map(|s| {
                Some(BlobStore {
                    id: text(s, "id")?,
                    name: text(s, "name")?,
                    access: text(s, "access"),
                    project_ids: s
                        .get("projectsMetadata")
                        .and_then(Value::as_array)
                        .map(|a| a.iter().filter_map(|p| text(p, "projectId")).collect())
                        .unwrap_or_default(),
                })
            })
            .collect())
    }

    /// Create a PRIVATE Blob store. Access cannot be changed afterwards. Returns the store id.
    /// The region defaults to `iad1`, which is what the Vercel CLI sends.
    pub async fn create_private_blob_store(&self, name: &str, region: Option<&str>) -> Result<String> {
        let name = name.trim();
        if name.len() < 5 || name.len() > 70 || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Err(Error::Invalid("a Blob store name needs 5 to 70 letters, numbers or dashes".into()));
        }
        let region = region.map(str::trim).filter(|r| !r.is_empty()).unwrap_or("iad1");
        let req = self
            .request(reqwest::Method::POST, "/v1/storage/stores/blob", &[])
            .json(&json!({ "name": name, "region": region, "access": "private" }));
        let v = self.json(req).await?;
        v.pointer("/store/id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .ok_or_else(|| Error::Service("Vercel created the store but did not return its id".into()))
    }

    /// Connect a store to a project. Vercel then adds `BLOB_STORE_ID` and `VERCEL_OIDC_TOKEN` to the
    /// project's variables for the given environments, which is how the site's function reaches the store.
    pub async fn connect_blob_store(&self, store_id: &str, project_id: &str, environments: &[&str]) -> Result<()> {
        check_id(store_id)?;
        check_id(project_id)?;
        let req = self
            .request(reqwest::Method::POST, &format!("/v1/storage/stores/{store_id}/connections"), &[])
            .json(&json!({ "envVarEnvironments": environments, "projectId": project_id, "type": "integration" }));
        self.send(req).await.map(|_| ())
    }

    /// The decrypted value of one project variable, or None when the project has no variable with that name.
    pub async fn env_value(&self, project: &str, key: &str) -> Result<Option<String>> {
        check_id(project)?;
        let list = self.json(self.request(reqwest::Method::GET, &format!("/v10/projects/{project}/env"), &[])).await?;
        let Some(env_id) = list
            .get("envs")
            .and_then(Value::as_array)
            .and_then(|a| a.iter().find(|e| text(e, "key").as_deref() == Some(key)))
            .and_then(|e| text(e, "id"))
        else {
            return Ok(None);
        };
        check_id(&env_id)?;
        let one = self.json(self.request(reqwest::Method::GET, &format!("/v1/projects/{project}/env/{env_id}"), &[])).await?;
        Ok(text(&one, "value"))
    }

    /// The variables of one environment, as `vercel env pull` downloads them. The result holds secrets:
    /// read single values from it and never log it.
    pub async fn pull_env(&self, project_id: &str, target: &str) -> Result<std::collections::HashMap<String, String>> {
        check_id(project_id)?;
        check_id(target)?;
        let v = self.json(self.request(reqwest::Method::GET, &format!("/v3/env/pull/{project_id}/{target}"), &[])).await?;
        Ok(v.get("env")
            .and_then(Value::as_object)
            .map(|o| o.iter().filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string()))).collect())
            .unwrap_or_default())
    }

    /// Set an encrypted variable for production and preview, replacing any existing value.
    pub async fn set_env(&self, project: &str, key: &str, value: &str) -> Result<()> {
        check_id(project)?;
        if key.trim().is_empty() {
            return Err(Error::Invalid("an environment variable needs a name".into()));
        }
        let req = self
            .request(reqwest::Method::POST, &format!("/v10/projects/{project}/env"), &[("upsert", "true")])
            .json(&json!({ "key": key, "value": value, "type": "encrypted", "target": ["production", "preview"] }));
        let v = self.json(req).await?;
        match v.get("failed").and_then(Value::as_array).and_then(|f| f.first()) {
            Some(first) => {
                let why = first.pointer("/error/message").and_then(Value::as_str).unwrap_or("no reason given");
                Err(Error::Service(format!("Vercel could not set {key}: {}", why.replace(value, "[value]"))))
            }
            None => Ok(()),
        }
    }
}

/// Ids and names go into URL paths.
fn check_id(id: &str) -> Result<()> {
    let ok = !id.is_empty() && id.len() <= 128 && id.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    ok.then_some(()).ok_or_else(|| Error::Invalid("not a valid Vercel id".into()))
}

fn project(v: &Value) -> Option<Project> {
    let mut urls: Vec<String> = v
        .pointer("/targets/production/alias")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(https).collect())
        .unwrap_or_default();
    if urls.is_empty() {
        urls = v
            .get("alias")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter(|x| x.get("environment").and_then(Value::as_str) == Some("production"))
                    .filter_map(|x| text(x, "domain"))
                    .map(|d| https(&d))
                    .collect()
            })
            .unwrap_or_default();
    }
    Some(Project {
        id: text(v, "id")?,
        name: text(v, "name")?,
        framework: text(v, "framework"),
        updated_at: v.get("updatedAt").and_then(Value::as_i64).unwrap_or(0),
        production_urls: urls,
    })
}

fn log_line(e: &Value) -> Option<LogLine> {
    let text = e.pointer("/payload/text").and_then(Value::as_str).or_else(|| e.get("text").and_then(Value::as_str))?;
    Some(LogLine {
        at: e.get("created").or_else(|| e.pointer("/payload/date")).and_then(Value::as_i64).unwrap_or(0),
        kind: e.get("type").and_then(Value::as_str).unwrap_or("").to_string(),
        text: gatekeeper::redact(text),
    })
}

// Token and link settings.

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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LinkedProject {
    pub id: String,
    pub name: String,
}

pub fn link_project(db: &Db, workspace_id: &str, project: &LinkedProject) -> Result<()> {
    db.set_setting(&format!("vercel.project:{workspace_id}"), &serde_json::to_string(project).unwrap_or_default())
}

pub fn linked_project(db: &Db, workspace_id: &str) -> Result<Option<LinkedProject>> {
    Ok(db.setting(&format!("vercel.project:{workspace_id}"))?.and_then(|s| serde_json::from_str(&s).ok()))
}

// Deployment cache.

pub fn record_deployment(db: &Db, d: &Deployment, source: &str, workspace_id: Option<&str>, venture_id: Option<&str>) -> Result<()> {
    db.conn().execute(
        "INSERT INTO deployments(id,project_id,project_name,url,state,target,created_at,source,workspace_id,venture_id,checked_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
         ON CONFLICT(id) DO UPDATE SET url=excluded.url, state=excluded.state, target=excluded.target,
           project_name=CASE WHEN excluded.project_name<>'' THEN excluded.project_name ELSE project_name END,
           project_id=CASE WHEN excluded.project_id<>'' THEN excluded.project_id ELSE project_id END,
           workspace_id=COALESCE(excluded.workspace_id, workspace_id),
           venture_id=COALESCE(excluded.venture_id, venture_id), checked_at=excluded.checked_at",
        params![d.id, d.project_id, d.project_name, d.url, d.state, d.target, d.created_at, source, workspace_id, venture_id, now_ms()],
    )?;
    Ok(())
}

/// Cached deployments, newest first.
pub fn cached(db: &Db, project_id: Option<&str>, limit: u32) -> Result<Vec<Deployment>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT id,url,state,target,created_at,project_id,project_name FROM deployments
         WHERE (?1 IS NULL OR project_id=?1) ORDER BY created_at DESC LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![project_id, limit], |r| {
        Ok(Deployment {
            id: r.get(0)?,
            url: r.get(1)?,
            state: r.get(2)?,
            target: r.get(3)?,
            created_at: r.get(4)?,
            project_id: r.get(5)?,
            project_name: r.get(6)?,
            aliases: Vec::new(),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Ids of cached deployments still building, ignoring ones so old that Vercel stopped reporting.
pub fn in_progress(db: &Db) -> Result<Vec<String>> {
    let conn = db.conn();
    let mut stmt = conn.prepare("SELECT id FROM deployments WHERE state IN ('QUEUED','INITIALIZING','BUILDING') AND created_at>=?1")?;
    let rows = stmt.query_map([now_ms() - 2 * crate::DAY_MS], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{serve, Resp};

    const DEPLOYMENT: &str = r#"{"id":"dpl_1","url":"site-abc.vercel.app","readyState":"QUEUED","target":"production","createdAt":1700000000000,"projectId":"prj_1","name":"site","alias":["site.vercel.app"]}"#;
    const TOKEN: &str = "tok_secret_value_123";

    fn client(base: &str, team: Option<&str>) -> Vercel {
        Vercel::new(base, TOKEN, team).unwrap()
    }

    #[tokio::test]
    async fn uploads_files_by_digest_then_creates_the_deployment() {
        let (base, seen) = serve(|r| match r.path.split('?').next().unwrap() {
            "/v2/files" => Resp::json(200, "{}"),
            "/v13/deployments" => Resp::json(200, DEPLOYMENT),
            _ => Resp::json(404, "{}"),
        })
        .await;
        let files = [
            DeployFile { path: "index.html".into(), data: b"<h1>hi</h1>".to_vec() },
            DeployFile { path: "copy/index.html".into(), data: b"<h1>hi</h1>".to_vec() },
            DeployFile { path: "a.txt".into(), data: b"abc".to_vec() },
        ];
        let d = client(&base, Some("team_9")).deploy_files("site", &files, true).await.unwrap();
        assert_eq!((d.id.as_str(), d.state.as_str(), d.project_name.as_str()), ("dpl_1", "QUEUED", "site"));
        assert_eq!(d.url.as_deref(), Some("https://site-abc.vercel.app"));
        assert_eq!(d.aliases, ["https://site.vercel.app"]);
        assert_eq!(d.target.as_deref(), Some("production"));

        let seen = seen.lock().unwrap();
        let uploads: Vec<_> = seen.iter().filter(|r| r.path.starts_with("/v2/files")).collect();
        assert_eq!(uploads.len(), 2, "identical content is uploaded once");
        assert_eq!(uploads[1].headers["x-vercel-digest"], "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(uploads[1].body, b"abc");
        let create = seen.iter().find(|r| r.path.starts_with("/v13/deployments")).unwrap();
        assert!(create.path.contains("teamId=team_9"));
        assert_eq!(create.headers["authorization"], format!("Bearer {TOKEN}"));
        let body: Value = serde_json::from_slice(&create.body).unwrap();
        assert_eq!(body["name"], "site");
        assert_eq!(body["target"], "production");
        assert!(body["projectSettings"]["framework"].is_null());
        assert_eq!(body["files"][2], json!({"file":"a.txt","sha":"a9993e364706816aba3e25717850c26c9cd0d89d","size":3}));
        assert_eq!(body["files"].as_array().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn previews_have_no_target_and_bad_input_is_refused() {
        let (base, seen) = serve(|_| Resp::json(200, DEPLOYMENT)).await;
        let v = client(&base, None);
        let one = [DeployFile { path: "a".into(), data: vec![1] }];
        v.deploy_files("site", &one, false).await.unwrap();
        let body: Value = serde_json::from_slice(&seen.lock().unwrap().last().unwrap().body).unwrap();
        assert!(body.get("target").is_none());
        for bad in ["../x", "/abs", "a//b", "", "a\\b"] {
            let f = [DeployFile { path: bad.into(), data: vec![] }];
            assert!(v.deploy_files("site", &f, false).await.is_err(), "{bad}");
        }
        assert!(v.deploy_files(" ", &one, false).await.is_err());
        assert!(v.deploy_files("site", &[], false).await.is_err());
    }

    #[tokio::test]
    async fn errors_are_readable_and_never_contain_the_token() {
        let (base, _) =
            serve(|_| Resp::json(403, &format!(r#"{{"error":{{"code":"forbidden","message":"Not authorized: {TOKEN}"}}}}"#))).await;
        let err = client(&base, None).user().await.unwrap_err().to_string();
        assert!(err.contains("rejected the token") && err.contains("403"), "{err}");
        assert!(!err.contains(TOKEN), "{err}");
        let err = client("http://127.0.0.1:1", None).user().await.unwrap_err().to_string();
        assert!(err.starts_with("could not reach Vercel") && !err.contains("127.0.0.1"), "{err}");
        assert!(Vercel::new(API, "has space", None).is_err());
        assert!(Vercel::new(API, "  ", None).is_err());
    }

    #[tokio::test]
    async fn a_refused_token_is_retried_once_with_the_backup_and_nothing_else_is_retried() {
        let user = r#"{"user":{"username":"ada"}}"#;
        let (base, seen) = serve(|r| {
            let auth = r.headers.get("authorization").cloned().unwrap_or_default();
            match (auth.as_str(), r.path.as_str()) {
                ("Bearer backup_tok", p) if p.starts_with("/v2/user") => Resp::json(200, user),
                ("Bearer backup_tok", p) if p.starts_with("/v13/deployments") => Resp::json(200, DEPLOYMENT),
                (_, "/v2/files") => Resp::json(200, "{}"),
                _ => Resp::json(401, r#"{"error":{"message":"invalid token"}}"#),
            }
        })
        .await;
        let v = client(&base, None).with_backup(Some("backup_tok"));
        assert_eq!(v.user().await.unwrap().username, "ada");
        {
            let seen = seen.lock().unwrap();
            assert_eq!(seen.len(), 2);
            assert_eq!(seen[0].headers["authorization"], format!("Bearer {TOKEN}"));
            assert_eq!(seen[1].headers["authorization"], "Bearer backup_tok");
        }
        // A request with a body is retried with the same body.
        let one = [DeployFile { path: "a".into(), data: vec![1, 2] }];
        let d = v.deploy_files("site", &one, true).await.unwrap();
        assert_eq!(d.id, "dpl_1");

        // Both refused: one retry only, and neither token shows in the message.
        let (base, seen) = serve(|_| Resp::json(403, r#"{"error":{"message":"no backup_tok no tok_secret_value_123"}}"#)).await;
        let err = client(&base, None).with_backup(Some("backup_tok")).user().await.unwrap_err().to_string();
        assert!(err.contains("rejected") && !err.contains("backup_tok") && !err.contains(TOKEN), "{err}");
        assert_eq!(seen.lock().unwrap().len(), 2);

        // Anything but a refusal is never retried: the first request may have worked.
        let (base, seen) = serve(|_| Resp::json(500, "{}")).await;
        assert!(client(&base, None).with_backup(Some("backup_tok")).user().await.is_err());
        assert_eq!(seen.lock().unwrap().len(), 1);

        // Without a backup there is no retry.
        let (base, seen) = serve(|_| Resp::json(401, "{}")).await;
        assert!(client(&base, None).user().await.is_err());
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn redirects_are_not_followed() {
        let (other, other_seen) = serve(|_| Resp::json(200, "{}")).await;
        let target = format!("{other}/steal");
        let (base, _) = serve(move |_| Resp { status: 302, headers: vec![("location".into(), target.clone())], body: String::new() }).await;
        let err = client(&base, None).user().await.unwrap_err().to_string();
        assert!(err.contains("redirect"), "{err}");
        assert!(other_seen.lock().unwrap().is_empty(), "the token must not follow a redirect");
    }

    #[tokio::test]
    async fn reads_user_projects_deployments_and_logs() {
        let (base, seen) = serve(|r| {
            let p = r.path.split('?').next().unwrap();
            match p {
                "/v2/user" => Resp::json(200, r#"{"user":{"username":"ada","email":"a@x.io","name":null}}"#),
                "/v10/projects" => Resp::json(200, r#"{"projects":[{"id":"prj_1","name":"site","framework":"vite","updatedAt":5,"targets":{"production":{"alias":["site.com"]}}},{"id":"prj_2","name":"api","alias":[{"domain":"a.vercel.app","environment":"preview"},{"domain":"api.com","environment":"production"}]}],"pagination":{}}"#),
                "/v7/deployments" => Resp::json(200, r#"{"deployments":[{"uid":"dpl_a","id":"dpl_a","url":"a.vercel.app","state":"READY","readyState":"READY","target":null,"created":9,"projectId":"prj_1","name":"site"}]}"#),
                "/v13/deployments/dpl_a" => Resp::json(200, r#"{"id":"dpl_a","url":"a.vercel.app","readyState":"BUILDING","createdAt":9,"projectId":"prj_1","name":"site","alias":[]}"#),
                "/v3/deployments/dpl_a/events" => Resp::json(200, r#"[{"type":"stdout","created":1,"payload":{"text":"Installing"}},{"type":"stderr","created":2,"text":"token ghp_abcdefghijklmnopqrstuvwxyz0123456789"},{"type":"deployment-state","created":3,"payload":{}}]"#),
                _ => Resp::json(404, "{}"),
            }
        })
        .await;
        let v = client(&base, None);
        assert_eq!(v.user().await.unwrap().username, "ada");
        let projects = v.projects().await.unwrap();
        assert_eq!(projects[0].production_urls, ["https://site.com"]);
        assert_eq!(projects[1].production_urls, ["https://api.com"]);
        let list = v.deployments("prj_1", 5).await.unwrap();
        assert_eq!((list[0].id.as_str(), list[0].state.as_str(), list[0].target.clone()), ("dpl_a", "READY", None));
        assert_eq!(v.deployment("dpl_a").await.unwrap().state, "BUILDING");
        let logs = v.events("dpl_a").await.unwrap();
        assert_eq!(logs.len(), 2);
        assert_eq!(logs[0], LogLine { at: 1, kind: "stdout".into(), text: "Installing".into() });
        assert!(!logs[1].text.contains("ghp_abcdefghijklmnop"));
        assert!(v.deployment("../etc").await.is_err());
        assert!(seen.lock().unwrap().iter().any(|r| r.path.contains("projectId=prj_1") && r.path.contains("limit=5")));
    }

    #[tokio::test]
    async fn redeploy_and_env_requests_match_the_documented_shape() {
        let (base, seen) = serve(|r| {
            if r.path.starts_with("/v10/projects/prj_1/env") {
                let failed = if r.text().contains("BAD") { r#"[{"error":{"message":"invalid key"}}]"# } else { "[]" };
                Resp::json(201, &format!(r#"{{"created":{{}},"failed":{failed}}}"#))
            } else {
                Resp::json(200, DEPLOYMENT)
            }
        })
        .await;
        let v = client(&base, None);
        v.redeploy("dpl_old", "site", true).await.unwrap();
        v.redeploy("dpl_old", "site", false).await.unwrap();
        v.set_env("prj_1", "API_URL", "https://x.test").await.unwrap();
        let err = v.set_env("prj_1", "BAD", "hunter2hunter2").await.unwrap_err().to_string();
        assert!(err.contains("invalid key") && !err.contains("hunter2"), "{err}");

        let seen = seen.lock().unwrap();
        let re: Value = serde_json::from_slice(&seen[0].body).unwrap();
        assert_eq!((re["deploymentId"].as_str(), re["target"].as_str()), (Some("dpl_old"), Some("production")));
        assert!(seen[0].path.contains("forceNew=1"));
        let re2: Value = serde_json::from_slice(&seen[1].body).unwrap();
        assert!(re2.get("target").is_none());
        let env: Value = serde_json::from_slice(&seen[2].body).unwrap();
        assert!(seen[2].path.contains("upsert=true"));
        assert_eq!(env, json!({"key":"API_URL","value":"https://x.test","type":"encrypted","target":["production","preview"]}));
    }

    #[tokio::test]
    async fn blob_store_requests_match_the_cli_shape() {
        let (base, seen) = serve(|r| match r.path.split('?').next().unwrap() {
            "/v1/storage/stores/blob" => Resp::json(200, r#"{"store":{"id":"store_abc123","region":"iad1"}}"#),
            "/v1/storage/stores/store_abc123/connections" => Resp::json(201, "{}"),
            "/v1/storage/stores" => Resp::json(200, r#"{"stores":[{"id":"store_abc123","name":"site-leads","access":"private","type":"blob","projectsMetadata":[{"projectId":"prj_1","name":"site"}]},{"id":"store_x","name":"other","type":"redis"},{"id":"store_y","name":"pub"}]}"#),
            "/v9/projects/site" => Resp::json(200, r#"{"id":"prj_1","name":"site"}"#),
            _ => Resp::json(404, "{}"),
        })
        .await;
        let v = client(&base, Some("team_9"));
        assert_eq!(v.project_id("site").await.unwrap(), "prj_1");
        assert_eq!(v.create_private_blob_store("site-leads", None).await.unwrap(), "store_abc123");
        v.connect_blob_store("store_abc123", "prj_1", &["production", "preview", "development"]).await.unwrap();
        let stores = v.blob_stores().await.unwrap();
        assert_eq!(stores.len(), 2, "other kinds of store are not Blob stores");
        assert_eq!((stores[0].access.as_deref(), stores[0].project_ids.clone()), (Some("private"), vec!["prj_1".to_string()]));
        assert_eq!(stores[1].access, None);

        {
            let seen = seen.lock().unwrap();
            let create = seen.iter().find(|r| r.path.starts_with("/v1/storage/stores/blob")).unwrap();
            assert!(create.path.contains("teamId=team_9"));
            let body: Value = serde_json::from_slice(&create.body).unwrap();
            assert_eq!(body, json!({"name":"site-leads","region":"iad1","access":"private"}));
            let connect = seen.iter().find(|r| r.path.contains("/connections")).unwrap();
            let body: Value = serde_json::from_slice(&connect.body).unwrap();
            assert_eq!(body, json!({"envVarEnvironments":["production","preview","development"],"projectId":"prj_1","type":"integration"}));
        }
        for bad in ["abc", "has space", "a/b/c/d", &"x".repeat(80)] {
            assert!(v.create_private_blob_store(bad, None).await.is_err(), "{bad}");
        }
        assert!(v.connect_blob_store("../x", "prj_1", &["production"]).await.is_err());
    }

    #[tokio::test]
    async fn blob_store_errors_never_contain_the_token() {
        let (base, _) = serve(|_| Resp::json(403, &format!(r#"{{"error":{{"message":"no access for {TOKEN}"}}}}"#))).await;
        let err = client(&base, None).create_private_blob_store("site-leads", None).await.unwrap_err().to_string();
        assert!(err.contains("403") && !err.contains(TOKEN), "{err}");
    }

    #[tokio::test]
    async fn reads_a_project_variable_and_pulled_environment() {
        let (base, seen) = serve(|r| match r.path.split('?').next().unwrap() {
            "/v10/projects/prj_1/env" => {
                Resp::json(200, r#"{"envs":[{"id":"env_a","key":"BLOB_STORE_ID"},{"id":"env_b","key":"BLOB_READ_WRITE_TOKEN"}]}"#)
            }
            "/v1/projects/prj_1/env/env_b" => {
                Resp::json(200, r#"{"id":"env_b","key":"BLOB_READ_WRITE_TOKEN","value":"vercel_blob_rw_x_y"}"#)
            }
            "/v3/env/pull/prj_1/development" => {
                Resp::json(200, r#"{"env":{"BLOB_STORE_ID":"store_abc","VERCEL_OIDC_TOKEN":"oidc.tok","N":5}}"#)
            }
            _ => Resp::json(404, "{}"),
        })
        .await;
        let v = client(&base, None);
        assert_eq!(v.env_value("prj_1", "BLOB_READ_WRITE_TOKEN").await.unwrap().as_deref(), Some("vercel_blob_rw_x_y"));
        assert_eq!(v.env_value("prj_1", "MISSING").await.unwrap(), None);
        let env = v.pull_env("prj_1", "development").await.unwrap();
        assert_eq!(env["VERCEL_OIDC_TOKEN"], "oidc.tok");
        assert_eq!(env.len(), 2, "only text values are kept");
        assert!(v.pull_env("prj_1", "../x").await.is_err());
        assert!(seen.lock().unwrap().iter().all(|r| r.headers["authorization"] == format!("Bearer {TOKEN}")));
    }

    #[test]
    fn deployment_cache_tracks_state_changes() {
        let db = Db::open_in_memory().unwrap();
        let mut d = Deployment {
            id: "dpl_1".into(),
            url: Some("https://a.vercel.app".into()),
            state: "BUILDING".into(),
            target: None,
            created_at: now_ms(),
            project_id: "prj_1".into(),
            project_name: "site".into(),
            aliases: vec![],
        };
        record_deployment(&db, &d, "shiplog", Some("w1"), None).unwrap();
        assert_eq!(in_progress(&db).unwrap(), ["dpl_1"]);
        d.state = "READY".into();
        d.project_name = String::new();
        record_deployment(&db, &d, "poll", None, Some("v1")).unwrap();
        assert!(in_progress(&db).unwrap().is_empty());
        let c = cached(&db, Some("prj_1"), 10).unwrap();
        assert_eq!((c[0].state.as_str(), c[0].project_name.as_str()), ("READY", "site"));
        let (source, ws, venture): (String, Option<String>, Option<String>) = db
            .conn()
            .query_row("SELECT source,workspace_id,venture_id FROM deployments", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap();
        assert_eq!((source.as_str(), ws.as_deref(), venture.as_deref()), ("shiplog", Some("w1"), Some("v1")));
        assert!(cached(&db, Some("other"), 10).unwrap().is_empty());
        assert!(is_final("READY") && is_final("ERROR") && !is_final("BUILDING"));
    }

    #[test]
    fn project_link_round_trip() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(linked_project(&db, "w").unwrap(), None);
        let p = LinkedProject { id: "prj_1".into(), name: "site".into() };
        link_project(&db, "w", &p).unwrap();
        assert_eq!(linked_project(&db, "w").unwrap(), Some(p));
    }
}

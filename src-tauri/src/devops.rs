//! Phase 3 IPC: Kanban, Dashboard, Shiplog, Vercel deployments, test runs and reviews.
//! Thin: validate, call startit-devops, write the audit record.
use crate::App;
use serde::Serialize;
use startit_core::gate::Actor;
use startit_core::{audit, db::now_ms, gatekeeper, git, squad, Error, Result};
use startit_devops::kanban::{self, Board, CardEdit, NewCard};
use startit_devops::linkedin::{self, LinkedIn};
use startit_devops::review::{self, Review, Scope};
use startit_devops::shiplog::{self, Candidate, Post};
use startit_devops::testing::{self, TestRun};
use startit_devops::vercel::{self, Account, Deployment, LinkedProject, LogLine, Project, Vercel};
use startit_devops::dashboard::{self, Dashboard};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use tokio_util::sync::CancellationToken;

type S<'a> = State<'a, App>;
type D<'a> = State<'a, Devops>;

struct Run {
    stop: Arc<AtomicBool>,
    started: i64,
    trigger: String,
}

/// What is running right now, so Emergency stop can end it.
#[derive(Default)]
pub struct Devops {
    runs: Mutex<HashMap<String, Run>>,
    /// Model requests (reviews, post drafts) by request id.
    requests: Mutex<HashMap<String, CancellationToken>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn root(app: &App, workspace_id: &str) -> Result<PathBuf> {
    Ok(PathBuf::from(app.db.workspace(workspace_id)?.root))
}

fn logged<T>(app: &App, action: &str, target: &str, result: Result<T>) -> Result<T> {
    audit::logged(&app.db, &Actor::User, action, target, result)
}

/// Called once at startup: register state and start the background thread.
pub fn setup(app: &AppHandle) -> std::result::Result<(), Box<dyn std::error::Error>> {
    app.manage(Devops::default());
    let state = app.state::<App>();
    shiplog::recover_interrupted(&state.db)?;
    let handle = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(5));
        auto_tests(&handle);
        poll_deployments(&handle);
        publish_due(&handle);
    });
    Ok(())
}

/// Part of the emergency stop: end test runs, cancel model requests, hold scheduled posts.
pub fn stop_all(app: &AppHandle) -> String {
    let (state, dev) = (app.state::<App>(), app.state::<Devops>());
    let runs = lock(&dev.runs);
    runs.values().for_each(|r| r.stop.store(true, Ordering::SeqCst));
    let requests = lock(&dev.requests);
    requests.values().for_each(CancellationToken::cancel);
    let held = shiplog::unschedule_all(&state.db).unwrap_or(0);
    let mut out = String::new();
    for (n, what) in [(runs.len(), "test run(s) stopped"), (requests.len(), "review/post request(s) cancelled"), (held, "scheduled post(s) held")] {
        if n > 0 {
            out.push_str(&format!(", {n} {what}"));
        }
    }
    out
}

// Kanban

#[tauri::command(async)]
pub fn board_state(app: S, workspace_id: String) -> Result<Board> {
    kanban::board(&app.db, &workspace_id, &root(&app, &workspace_id)?)
}

#[tauri::command(async)]
pub fn board_create(app: S, workspace_id: String, card: NewCard) -> Result<i64> {
    let root = root(&app, &workspace_id)?;
    let title: String = gatekeeper::redact(&card.title).chars().take(80).collect();
    let id = logged(&app, "kanban.create", &title, kanban::create(&app.db, &workspace_id, &root, card))?;
    audit::record(&app.db, &Actor::User, "kanban.created", &format!("#{id}"), "ok")?;
    Ok(id)
}

#[tauri::command(async)]
pub fn board_edit(app: S, workspace_id: String, id: i64, change: CardEdit) -> Result<()> {
    logged(&app, "kanban.edit", &format!("#{id}"), kanban::edit(&app.db, &workspace_id, id, change))
}

#[tauri::command(async)]
pub fn board_move(app: S, workspace_id: String, id: i64, to: String) -> Result<()> {
    logged(&app, "kanban.move", &format!("#{id} to {to}"), kanban::move_card(&app.db, &workspace_id, id, &to))
}

// Dashboard

#[tauri::command(async)]
pub fn dashboard_state(app: S, workspace_id: String, tz_minutes: i64) -> Result<Dashboard> {
    dashboard::collect(&app.db, &workspace_id, &root(&app, &workspace_id)?, tz_minutes)
}

// Tests

#[derive(Serialize)]
pub struct RunningTest {
    started_at: i64,
    trigger: String,
}

#[derive(Serialize)]
pub struct TestsState {
    verify_command: String,
    auto: bool,
    is_repo: bool,
    running: Option<RunningTest>,
    history: Vec<TestRun>,
}

#[tauri::command(async)]
pub fn tests_state(app: S, dev: D, workspace_id: String) -> Result<TestsState> {
    let running = lock(&dev.runs)
        .get(&workspace_id)
        .map(|r| RunningTest { started_at: r.started, trigger: r.trigger.clone() });
    Ok(TestsState {
        verify_command: squad::verify_command(&app.db, &workspace_id)?.unwrap_or_default(),
        auto: testing::auto_enabled(&app.db, &workspace_id)?,
        is_repo: git::head(&root(&app, &workspace_id)?).unwrap_or(None).is_some(),
        running,
        history: testing::history(&app.db, &workspace_id, 50)?,
    })
}

struct Finished<'a>(&'a AppHandle, String);

impl Drop for Finished<'_> {
    fn drop(&mut self) {
        lock(&self.0.state::<Devops>().runs).remove(&self.1);
    }
}

/// Start the verify command on a background thread. One run per workspace at a time.
fn start_test(handle: &AppHandle, workspace_id: &str, trigger: &str) -> Result<()> {
    let (app, dev) = (handle.state::<App>(), handle.state::<Devops>());
    let root = root(&app, workspace_id)?;
    if squad::verify_command(&app.db, workspace_id)?.is_none() {
        return Err(Error::Invalid("set a test command first".into()));
    }
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut runs = lock(&dev.runs);
        if runs.contains_key(workspace_id) {
            return Err(Error::Invalid("tests are already running for this folder".into()));
        }
        runs.insert(workspace_id.to_string(), Run { stop: stop.clone(), started: now_ms(), trigger: trigger.to_string() });
    }
    let (handle, workspace_id, trigger) = (handle.clone(), workspace_id.to_string(), trigger.to_string());
    std::thread::spawn(move || {
        let _done = Finished(&handle, workspace_id.clone());
        let app = handle.state::<App>();
        let result = testing::run(&app.db, &workspace_id, &root, &trigger, &stop);
        let outcome = match &result {
            Ok(r) if r.passed => format!("passed ({trigger})"),
            Ok(r) => format!("failed ({trigger}, exit {})", r.exit_code.map_or("none".into(), |c| c.to_string())),
            Err(e) => format!("could not run: {e}"),
        };
        let _ = audit::record(&app.db, &Actor::User, "tests.run", &workspace_id, &outcome);
    });
    Ok(())
}

#[tauri::command(async)]
pub fn tests_run(handle: AppHandle, workspace_id: String) -> Result<()> {
    start_test(&handle, &workspace_id, "manual")
}

#[tauri::command(async)]
pub fn tests_stop(app: S, dev: D, workspace_id: String) -> Result<()> {
    if let Some(run) = lock(&dev.runs).get(&workspace_id) {
        run.stop.store(true, Ordering::SeqCst);
    }
    audit::record(&app.db, &Actor::User, "tests.stop", &workspace_id, "ok")
}

#[tauri::command(async)]
pub fn tests_set_command(app: S, workspace_id: String, command: String) -> Result<()> {
    root(&app, &workspace_id)?;
    logged(&app, "verify.command", &gatekeeper::redact(&command), squad::set_verify_command(&app.db, &workspace_id, &command))
}

#[tauri::command(async)]
pub fn tests_set_auto(app: S, workspace_id: String, on: bool) -> Result<()> {
    let root = root(&app, &workspace_id)?;
    let action = if on { "tests.auto_on" } else { "tests.auto_off" };
    logged(&app, action, &workspace_id, testing::set_auto(&app.db, &workspace_id, &root, on))
}

/// Run the tests for a commit that just appeared, in workspaces that asked for it.
fn auto_tests(handle: &AppHandle) {
    let app = handle.state::<App>();
    for workspace_id in testing::auto_workspaces(&app.db).unwrap_or_default() {
        let Ok(root) = root(&app, &workspace_id) else { continue };
        if matches!(testing::new_head(&app.db, &workspace_id, &root), Ok(Some(_))) {
            let _ = start_test(handle, &workspace_id, "commit");
        }
    }
}

// Reviews

/// Register a cancellable request; the token is removed when the guard drops.
struct Request<'a> {
    dev: &'a Devops,
    id: String,
    token: CancellationToken,
}

impl<'a> Request<'a> {
    fn new(dev: &'a Devops, id: String) -> Request<'a> {
        let token = CancellationToken::new();
        lock(&dev.requests).insert(id.clone(), token.clone());
        Request { dev, id, token }
    }
}

impl Drop for Request<'_> {
    fn drop(&mut self) {
        lock(&self.dev.requests).remove(&self.id);
    }
}

#[tauri::command]
pub async fn review_run(app: S<'_>, dev: D<'_>, workspace_id: String, scope: Scope, request_id: String) -> Result<Review> {
    let root = root(&app, &workspace_id)?;
    let request = Request::new(&dev, request_id);
    let result = review::run(&app.db, &workspace_id, &root, scope, &request.token).await;
    logged(&app, "review.run", scope.as_str(), result)
}

#[tauri::command(async)]
pub fn request_cancel(dev: D, request_id: String) {
    if let Some(token) = lock(&dev.requests).get(&request_id) {
        token.cancel();
    }
}

#[tauri::command(async)]
pub fn review_list(app: S, workspace_id: String) -> Result<Vec<Review>> {
    review::list(&app.db, &workspace_id, 30)
}

#[tauri::command(async)]
pub fn review_to_task(app: S, workspace_id: String, review_id: i64, index: usize) -> Result<i64> {
    let root = root(&app, &workspace_id)?;
    let card = review::finding_task(&review::get(&app.db, &workspace_id, review_id)?, index)?;
    let created = kanban::create(&app.db, &workspace_id, &root, card);
    logged(&app, "review.to_task", &format!("review #{review_id} finding {index}"), created)
}

// Vercel

#[derive(Serialize)]
pub struct VercelState {
    connected: bool,
    team: String,
    linked: Option<LinkedProject>,
}

#[tauri::command(async)]
pub fn vercel_state(app: S, workspace_id: String) -> Result<VercelState> {
    Ok(VercelState {
        connected: vercel::has_token()?,
        team: app.db.setting("vercel.team")?.unwrap_or_default(),
        linked: vercel::linked_project(&app.db, &workspace_id)?,
    })
}

/// Checks the token with Vercel before saving it. It is never sent back to the page.
#[tauri::command]
pub async fn vercel_connect(app: S<'_>, token: String, team: String) -> Result<Account> {
    let client = Vercel::new(vercel::API, &token, Some(&team))?;
    let account = logged(&app, "vercel.connect", "token check", client.user().await)?;
    vercel::save_token(&token)?;
    app.db.set_setting("vercel.team", team.trim())?;
    crate::keys::mark_checked(&app.db, vercel::KEYCHAIN_ID)?;
    audit::record(&app.db, &Actor::User, "vercel.token_saved", &account.username, "ok")?;
    audit::record(&app.db, &Actor::User, "key.save", "Vercel", "ok")?;
    Ok(account)
}

#[tauri::command(async)]
pub fn vercel_disconnect(app: S) -> Result<()> {
    let removed = vercel::delete_token().and_then(|_| vercel::delete_backup());
    audit::record(&app.db, &Actor::User, "key.remove", "Vercel", if removed.is_ok() { "ok" } else { "failed" })?;
    logged(&app, "vercel.disconnect", "token", removed)
}

#[tauri::command(async)]
pub fn vercel_set_team(app: S, team: String) -> Result<()> {
    logged(&app, "vercel.team", team.trim(), app.db.set_setting("vercel.team", team.trim()))
}

#[derive(Serialize)]
pub struct VercelOverview {
    account: Account,
    projects: Vec<Project>,
}

#[tauri::command]
pub async fn vercel_overview(app: S<'_>) -> Result<VercelOverview> {
    let client = Vercel::from_keychain(&app.db)?;
    Ok(VercelOverview { account: client.user().await?, projects: client.projects().await? })
}

#[tauri::command(async)]
pub fn vercel_link(app: S, workspace_id: String, project: LinkedProject) -> Result<()> {
    root(&app, &workspace_id)?;
    logged(&app, "vercel.link", &project.name, vercel::link_project(&app.db, &workspace_id, &project))
}

/// Live list from Vercel, remembered in the local cache.
#[tauri::command]
pub async fn vercel_deployments(app: S<'_>, workspace_id: String, project_id: String) -> Result<Vec<Deployment>> {
    let list = Vercel::from_keychain(&app.db)?.deployments(&project_id, 20).await?;
    let linked = vercel::linked_project(&app.db, &workspace_id)?.map(|l| l.id);
    for d in &list {
        let ws = (linked.as_deref() == Some(d.project_id.as_str())).then_some(workspace_id.as_str());
        vercel::record_deployment(&app.db, d, "vercel", ws, None)?;
    }
    Ok(list)
}

#[tauri::command]
pub async fn vercel_deployment(app: S<'_>, id: String) -> Result<Deployment> {
    let d = Vercel::from_keychain(&app.db)?.deployment(&id).await?;
    vercel::record_deployment(&app.db, &d, "vercel", None, None)?;
    Ok(d)
}

#[tauri::command]
pub async fn vercel_logs(app: S<'_>, id: String) -> Result<Vec<LogLine>> {
    Vercel::from_keychain(&app.db)?.events(&id).await
}

/// Builds an existing deployment again. The page asks the user to confirm first.
#[tauri::command]
pub async fn vercel_redeploy(app: S<'_>, workspace_id: String, id: String, project_name: String, production: bool) -> Result<Deployment> {
    let target = if production { "production" } else { "preview" };
    let result = async {
        let d = Vercel::from_keychain(&app.db)?.redeploy(&id, &project_name, production).await?;
        vercel::record_deployment(&app.db, &d, "redeploy", Some(&workspace_id), None)?;
        Ok(d)
    }
    .await;
    logged(&app, "vercel.deploy", &format!("{project_name} ({target}) from {id}"), result)
}

#[tauri::command(async)]
pub fn vercel_cache(app: S, project_id: Option<String>) -> Result<Vec<Deployment>> {
    vercel::cached(&app.db, project_id.as_deref(), 50)
}

/// Keep builds that are still running up to date, even while the Deploy page is closed.
fn poll_deployments(handle: &AppHandle) {
    let app = handle.state::<App>();
    let ids = vercel::in_progress(&app.db).unwrap_or_default();
    if ids.is_empty() {
        return;
    }
    let Ok(client) = Vercel::from_keychain(&app.db) else { return };
    for id in ids {
        if let Ok(d) = tauri::async_runtime::block_on(client.deployment(&id)) {
            let _ = vercel::record_deployment(&app.db, &d, "poll", None, None);
        }
    }
}

// Shiplog

#[derive(Serialize)]
pub struct ShiplogState {
    posts: Vec<Post>,
    candidates: Vec<Candidate>,
    linkedin_connected: bool,
    is_repo: bool,
}

#[tauri::command(async)]
pub fn shiplog_state(app: S, workspace_id: String) -> Result<ShiplogState> {
    let root = root(&app, &workspace_id)?;
    let is_repo = git::head(&root).unwrap_or(None).is_some();
    Ok(ShiplogState {
        posts: shiplog::list(&app.db, &workspace_id)?,
        candidates: if is_repo { shiplog::candidates(&app.db, &workspace_id, &root, 60)? } else { vec![] },
        linkedin_connected: linkedin::has_token()?,
        is_repo,
    })
}

#[tauri::command]
pub async fn shiplog_generate(app: S<'_>, dev: D<'_>, workspace_id: String, hashes: Vec<String>, request_id: String) -> Result<Post> {
    let root = root(&app, &workspace_id)?;
    let request = Request::new(&dev, request_id);
    let result = shiplog::generate(&app.db, &workspace_id, &root, &hashes, &request.token).await;
    logged(&app, "shiplog.generate", &format!("{} commit(s)", hashes.len()), result)
}

#[tauri::command(async)]
pub fn shiplog_edit(app: S, workspace_id: String, id: i64, body: String) -> Result<()> {
    logged(&app, "shiplog.edit", &format!("post #{id}"), shiplog::edit(&app.db, &workspace_id, id, &body))
}

#[tauri::command(async)]
pub fn shiplog_approve(app: S, workspace_id: String, id: i64) -> Result<()> {
    logged(&app, "shiplog.approve", &format!("post #{id}"), shiplog::approve(&app.db, &workspace_id, id))
}

#[tauri::command(async)]
pub fn shiplog_reject(app: S, workspace_id: String, id: i64) -> Result<()> {
    logged(&app, "shiplog.reject", &format!("post #{id}"), shiplog::reject(&app.db, &workspace_id, id))
}

#[tauri::command(async)]
pub fn shiplog_schedule(app: S, workspace_id: String, id: i64, at: Option<i64>) -> Result<()> {
    logged(&app, "shiplog.schedule", &format!("post #{id} at {}", at.map_or("never".into(), |t| t.to_string())), shiplog::schedule(&app.db, &workspace_id, id, at))
}

#[tauri::command(async)]
pub fn shiplog_delete(app: S, workspace_id: String, id: i64) -> Result<()> {
    logged(&app, "shiplog.delete", &format!("post #{id}"), shiplog::delete(&app.db, &workspace_id, id))
}

#[tauri::command(async)]
pub fn shiplog_mark_posted(app: S, workspace_id: String, id: i64, url: String) -> Result<()> {
    logged(&app, "shiplog.mark_posted", &format!("post #{id}"), shiplog::mark_posted(&app.db, &workspace_id, id, &url))
}

/// Publishes an approved post. The page asks the user to confirm first.
#[tauri::command]
pub async fn shiplog_publish(app: S<'_>, workspace_id: String, id: i64) -> Result<Post> {
    let result = publish_post(&app, &workspace_id, id).await;
    logged(&app, "shiplog.publish", &format!("post #{id}"), result)
}

async fn publish_post(app: &App, workspace_id: &str, id: i64) -> Result<Post> {
    // Checked before the keychain, so a draft is refused with the right reason.
    if shiplog::get(&app.db, workspace_id, id)?.status != "approved" {
        return Err(Error::Denied("only an approved post can be published".into()));
    }
    shiplog::publish(&app.db, workspace_id, id, &LinkedIn::from_keychain()?).await
}

#[tauri::command]
pub async fn linkedin_connect(app: S<'_>, token: String) -> Result<String> {
    let client = LinkedIn::new(linkedin::API, &token)?;
    let profile = logged(&app, "linkedin.connect", "token check", client.profile().await)?;
    linkedin::save_token(&token)?;
    crate::keys::mark_checked(&app.db, linkedin::KEYCHAIN_ID)?;
    audit::record(&app.db, &Actor::User, "linkedin.token_saved", "member", "ok")?;
    audit::record(&app.db, &Actor::User, "key.save", "LinkedIn", "ok")?;
    Ok(profile.name.unwrap_or_else(|| "LinkedIn member".into()))
}

#[tauri::command(async)]
pub fn linkedin_disconnect(app: S) -> Result<()> {
    let removed = linkedin::delete_token().and_then(|_| linkedin::delete_backup());
    audit::record(&app.db, &Actor::User, "key.remove", "LinkedIn", if removed.is_ok() { "ok" } else { "failed" })?;
    logged(&app, "linkedin.disconnect", "token", removed)
}

/// Approved posts that were scheduled for now or earlier, while the app is open.
fn publish_due(handle: &AppHandle) {
    let app = handle.state::<App>();
    for (workspace_id, id) in shiplog::due(&app.db, now_ms()).unwrap_or_default() {
        let result = match LinkedIn::from_keychain() {
            Ok(client) => tauri::async_runtime::block_on(shiplog::publish(&app.db, &workspace_id, id, &client)).map(drop),
            Err(e) => {
                let _ = shiplog::fail_scheduled(&app.db, &workspace_id, id, &e.to_string());
                Err(e)
            }
        };
        let _ = audit::logged(&app.db, &Actor::User, "shiplog.publish", &format!("post #{id} (scheduled)"), result);
    }
}

//! Phase 4 IPC: ventures, Spark Session, War Room, Cofounder, Moodboard, landing pages, leads.
//! Thin: validate, call startit-launchpad, write the audit record.
//! Model calls and fetches run here in Rust; the webview never sees a key or calls a provider.
use crate::App;
use serde::Serialize;
use startit_core::gate::Actor;
use startit_core::gateway::{self, Event};
use startit_core::{audit, secrets, Error, Result};
use startit_launchpad::landing::{self, Content, LandingPage, Revision};
use startit_launchpad::moodboard::{self, Analysis, Profile};
use startit_launchpad::spark::{self, Answered, TopicStatus, Turn};
use startit_launchpad::venture::{self, Brief, BriefVersion, FieldChange, StaleItem, Venture};
use startit_launchpad::war_room::{self, Progress, Report};
use startit_launchpad::{cofounder, leads};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tokio_util::sync::CancellationToken;

type S<'a> = State<'a, App>;
type L<'a> = State<'a, Launchpad>;

/// Cancellation tokens of every running Launchpad request, by the id the UI chose.
#[derive(Default)]
pub struct Launchpad {
    jobs: Mutex<HashMap<String, CancellationToken>>,
}

/// Registers a request for its lifetime so it can be cancelled by id or by the emergency stop.
struct Job<'a> {
    lp: &'a Launchpad,
    id: String,
    token: CancellationToken,
}

impl<'a> Job<'a> {
    fn start(lp: &'a Launchpad, id: String) -> Self {
        let token = CancellationToken::new();
        lp.jobs.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), token.clone());
        Job { lp, id, token }
    }
}

impl Drop for Job<'_> {
    fn drop(&mut self) {
        self.lp.jobs.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.id);
    }
}

/// Called once at startup: register state with `app.manage(...)` and start background work.
pub fn setup(app: &AppHandle) -> std::result::Result<(), Box<dyn std::error::Error>> {
    app.manage(Launchpad::default());
    Ok(())
}

/// Part of the emergency stop: cancel everything this area is running.
/// Returns text appended to the stop summary, starting with ", " (empty if nothing ran).
pub fn stop_all(app: &AppHandle) -> String {
    let Some(lp) = app.try_state::<Launchpad>() else { return String::new() };
    let tokens: Vec<CancellationToken> =
        lp.jobs.lock().unwrap_or_else(|e| e.into_inner()).values().cloned().collect();
    tokens.iter().for_each(CancellationToken::cancel);
    if tokens.is_empty() { String::new() } else { format!(", {} Launchpad request(s) cancelled", tokens.len()) }
}

fn log<T>(app: &App, action: &str, target: &str, result: Result<T>) -> Result<T> {
    audit::logged(&app.db, &Actor::User, action, target, result)
}

#[tauri::command(async)]
pub fn launchpad_cancel(lp: L, request_id: String) {
    if let Some(token) = lp.jobs.lock().unwrap_or_else(|e| e.into_inner()).get(&request_id) {
        token.cancel();
    }
}

// ---------- ventures and the brief ----------

#[tauri::command(async)]
pub fn venture_list(app: S) -> Result<Vec<Venture>> {
    venture::list(&app.db)
}

#[tauri::command(async)]
pub fn venture_create(app: S, name: String, workspace_id: Option<String>) -> Result<Venture> {
    let result = venture::create(&app.db, &name, workspace_id.as_deref());
    let target = result.as_ref().map(|v| v.id.clone()).unwrap_or_default();
    log(&app, "venture.create", &target, result)
}

#[tauri::command(async)]
pub fn venture_rename(app: S, id: String, name: String) -> Result<()> {
    log(&app, "venture.rename", &id, venture::rename(&app.db, &id, &name))
}

#[tauri::command(async)]
pub fn venture_link_workspace(app: S, id: String, workspace_id: Option<String>) -> Result<()> {
    log(&app, "venture.link_workspace", &id, venture::link_workspace(&app.db, &id, workspace_id.as_deref()))
}

/// Destructive: the UI asks for confirmation first.
#[tauri::command(async)]
pub fn venture_delete(app: S, id: String) -> Result<()> {
    log(&app, "venture.delete", &id, venture::delete(&app.db, &id))
}

#[derive(Serialize)]
pub struct BriefState {
    latest: Option<BriefVersion>,
    topics: Vec<TopicStatus>,
    stale: Vec<StaleItem>,
}

#[tauri::command(async)]
pub fn brief_get(app: S, venture_id: String) -> Result<BriefState> {
    let latest = venture::latest(&app.db, &venture_id)?;
    let topics = spark::coverage(&latest.as_ref().map(|l| l.brief.clone()).unwrap_or_default());
    Ok(BriefState { stale: venture::stale_items(&app.db, &venture_id)?, latest, topics })
}

#[tauri::command(async)]
pub fn brief_history(app: S, venture_id: String) -> Result<Vec<BriefVersion>> {
    venture::history(&app.db, &venture_id)
}

#[tauri::command(async)]
pub fn brief_diff(app: S, venture_id: String, from: i64, to: i64) -> Result<Vec<FieldChange>> {
    venture::diff_versions(&app.db, &venture_id, from, to)
}

#[derive(Serialize)]
pub struct SavedBrief {
    version: BriefVersion,
    changed: bool,
}

#[tauri::command(async)]
pub fn brief_save(app: S, venture_id: String, brief: Brief) -> Result<SavedBrief> {
    let result = venture::save_brief(&app.db, &venture_id, &brief, "edited by you")
        .map(|(version, changed)| SavedBrief { version, changed });
    log(&app, "brief.edit", &venture_id, result)
}

// ---------- Spark Session ----------

#[tauri::command]
pub async fn spark_start(app: S<'_>, lp: L<'_>, venture_id: String, request_id: String, idea: String) -> Result<BriefVersion> {
    let job = Job::start(&lp, request_id);
    let result = spark::start(&app.db, &venture_id, &idea, &job.token).await;
    audit::logged(&app.db, &Actor::Assistant, "spark.start", &venture_id, result)
}

#[tauri::command(async)]
pub fn spark_turns(app: S, venture_id: String) -> Result<Vec<Turn>> {
    spark::turns(&app.db, &venture_id, 60)
}

#[tauri::command]
pub async fn spark_next(app: S<'_>, lp: L<'_>, venture_id: String, request_id: String) -> Result<Option<Turn>> {
    let job = Job::start(&lp, request_id);
    let result = spark::next_question(&app.db, &venture_id, &job.token).await;
    audit::logged(&app.db, &Actor::Assistant, "spark.question", &venture_id, result)
}

/// `decision` is "accept", "modify" or "reject". Calling this is the user's decision.
#[tauri::command]
pub async fn spark_answer(
    app: S<'_>,
    lp: L<'_>,
    turn_id: i64,
    decision: String,
    text: Option<String>,
    request_id: String,
) -> Result<Answered> {
    let job = Job::start(&lp, request_id);
    let result = spark::answer(&app.db, turn_id, &decision, text.as_deref(), &job.token).await;
    audit::logged(&app.db, &Actor::User, &format!("spark.{decision}"), &turn_id.to_string(), result)
}

// ---------- War Room ----------

#[tauri::command]
pub async fn war_room_run(
    app: S<'_>,
    lp: L<'_>,
    venture_id: String,
    request_id: String,
    on_event: Channel<Progress>,
) -> Result<Report> {
    let job = Job::start(&lp, request_id);
    let result = war_room::run(&app.db, &venture_id, &job.token, &|p| {
        let _ = on_event.send(p);
    })
    .await;
    audit::logged(&app.db, &Actor::Assistant, "warroom.run", &venture_id, result)
}

#[tauri::command(async)]
pub fn war_room_reports(app: S, venture_id: String) -> Result<Vec<Report>> {
    war_room::reports(&app.db, &venture_id)
}

// ---------- Cofounder ----------

#[tauri::command(async)]
pub fn cofounder_history(app: S, venture_id: String) -> Result<Vec<cofounder::Stored>> {
    cofounder::history(&app.db, &venture_id)
}

#[tauri::command(async)]
pub fn cofounder_clear(app: S, venture_id: String) -> Result<()> {
    log(&app, "cofounder.clear", &venture_id, cofounder::clear(&app.db, &venture_id))
}

#[tauri::command]
pub async fn cofounder_send(
    app: S<'_>,
    lp: L<'_>,
    venture_id: String,
    request_id: String,
    text: String,
    on_event: Channel<Event>,
) -> Result<()> {
    let request = cofounder::build_request(&app.db, &venture_id, &text)?;
    let job = Job::start(&lp, request_id);
    let providers = gateway::providers(&app.db)?;
    let result = gateway::chat(&app.db, &providers, secrets::get, &request, &job.token, &|event| {
        let _ = on_event.send(event);
    })
    .await;
    let outcome = audit::logged(&app.db, &Actor::Assistant, "cofounder.reply", &venture_id, result)?;
    // Stored only on success, so a failed turn can simply be sent again.
    cofounder::store_turn(&app.db, &venture_id, &text, &outcome.text, &outcome.model)
}

// ---------- Moodboard ----------

#[tauri::command]
pub async fn moodboard_analyze(app: S<'_>, lp: L<'_>, name: String, urls: Vec<String>, request_id: String) -> Result<Analysis> {
    let job = Job::start(&lp, request_id);
    let result = moodboard::analyze(&app.db, &name, &urls, &job.token).await;
    audit::logged(&app.db, &Actor::User, "moodboard.analyze", &urls.join(" "), result)
}

#[tauri::command(async)]
pub fn moodboard_profiles(app: S) -> Result<Vec<Profile>> {
    moodboard::list(&app.db)
}

#[tauri::command(async)]
pub fn moodboard_rename(app: S, id: i64, name: String) -> Result<()> {
    log(&app, "moodboard.rename", &id.to_string(), moodboard::rename(&app.db, id, &name))
}

#[tauri::command(async)]
pub fn moodboard_delete(app: S, id: i64) -> Result<()> {
    log(&app, "moodboard.delete", &id.to_string(), moodboard::delete(&app.db, id))
}

#[tauri::command]
pub async fn moodboard_refine(app: S<'_>, lp: L<'_>, id: i64, instruction: String, request_id: String) -> Result<Profile> {
    let job = Job::start(&lp, request_id);
    let result = moodboard::refine(&app.db, id, &instruction, &job.token).await;
    audit::logged(&app.db, &Actor::User, "moodboard.refine", &id.to_string(), result)
}

// ---------- Landing page ----------

#[tauri::command(async)]
pub fn landing_get(app: S, venture_id: String) -> Result<Option<LandingPage>> {
    landing::get(&app.db, &venture_id)
}

#[tauri::command]
pub async fn landing_generate(
    app: S<'_>,
    lp: L<'_>,
    venture_id: String,
    profile_id: Option<i64>,
    request_id: String,
) -> Result<LandingPage> {
    let job = Job::start(&lp, request_id);
    let result = landing::generate(&app.db, &venture_id, profile_id, &job.token).await;
    audit::logged(&app.db, &Actor::Assistant, "landing.generate", &venture_id, result)
}

#[tauri::command]
pub async fn landing_edit_ai(app: S<'_>, lp: L<'_>, page_id: i64, instruction: String, request_id: String) -> Result<LandingPage> {
    let job = Job::start(&lp, request_id);
    let result = landing::edit_with_instruction(&app.db, page_id, &instruction, &job.token).await;
    audit::logged(&app.db, &Actor::Assistant, "landing.edit", &page_id.to_string(), result)
}

#[tauri::command(async)]
pub fn landing_save(app: S, page_id: i64, content: Content) -> Result<LandingPage> {
    log(&app, "landing.save", &page_id.to_string(), landing::save_content(&app.db, page_id, content))
}

#[tauri::command(async)]
pub fn landing_set_design(app: S, page_id: i64, profile_id: Option<i64>) -> Result<LandingPage> {
    log(&app, "landing.design", &page_id.to_string(), landing::set_design(&app.db, page_id, profile_id))
}

#[tauri::command(async)]
pub fn landing_revisions(app: S, page_id: i64) -> Result<Vec<Revision>> {
    landing::revisions(&app.db, page_id)
}

#[tauri::command(async)]
pub fn landing_restore(app: S, page_id: i64, revision_id: i64) -> Result<LandingPage> {
    log(&app, "landing.restore", &page_id.to_string(), landing::restore(&app.db, page_id, revision_id))
}

/// The page as HTML for the sandboxed preview frame.
#[tauri::command(async)]
pub fn landing_preview(app: S, page_id: i64) -> Result<String> {
    let page = landing::get_by_id(&app.db, page_id)?;
    landing::preview_html(&app.db, &page)
}

#[derive(Serialize)]
pub struct SiteFile {
    path: String,
    bytes: usize,
}

/// What a deployment would contain.
#[tauri::command(async)]
pub fn landing_files(app: S, page_id: i64) -> Result<Vec<SiteFile>> {
    let page = landing::get_by_id(&app.db, page_id)?;
    Ok(landing::site_files(&app.db, &page)?
        .into_iter()
        .map(|(path, bytes)| SiteFile { path, bytes: bytes.len() })
        .collect())
}

// ---------- Leads ----------

#[tauri::command(async)]
pub fn leads_list(app: S, venture_id: String) -> Result<Vec<leads::Lead>> {
    leads::list(&app.db, &venture_id)
}

/// The save location is chosen in a native dialog here, so the webview cannot pick a path.
#[tauri::command]
pub async fn leads_export_csv(handle: AppHandle, app: S<'_>, venture_id: String) -> Result<Option<String>> {
    let all = leads::list(&app.db, &venture_id)?;
    if all.is_empty() {
        return Err(Error::Invalid("there are no leads to export yet".into()));
    }
    let name = venture::get(&app.db, &venture_id)?.name;
    let file = format!("{}-leads.csv", landing::slugify(&name));
    let Some(chosen) = handle.dialog().file().add_filter("CSV", &["csv"]).set_file_name(&file).blocking_save_file() else {
        return Ok(None);
    };
    let path = chosen.into_path().map_err(|e| Error::Invalid(e.to_string()))?;
    let written = std::fs::write(&path, leads::to_csv(&all)).map_err(Error::from).map(|_| path.to_string_lossy().into_owned());
    log(&app, "leads.export_csv", &venture_id, written).map(Some)
}

// ---------- Deploy and lead capture (Phase 3 Vercel client + Phase 4 Blob client) ----------

/// The Blob store token that the landing page's lead function writes with.
const BLOB_ENV: &str = "BLOB_READ_WRITE_TOKEN";
/// How long a deploy command waits for Vercel to finish building before handing back.
const DEPLOY_WAIT: std::time::Duration = std::time::Duration::from_secs(180);

#[tauri::command(async)]
pub fn blob_token_state(venture_id: String) -> Result<bool> {
    Ok(secrets::get(&startit_launchpad::blob::token_key(&venture_id))?.is_some())
}

/// There is deliberately no command that returns a saved token.
#[tauri::command(async)]
pub fn blob_token_save(app: S, venture_id: String, token: String) -> Result<()> {
    venture::get(&app.db, &venture_id)?;
    let token = token.trim();
    if token.is_empty() || token.chars().any(char::is_whitespace) {
        return Err(Error::Invalid("paste the Blob store's read-write token".into()));
    }
    let saved = secrets::set(&startit_launchpad::blob::token_key(&venture_id), token);
    log(&app, "blob.token_save", &venture_id, saved)
}

#[tauri::command(async)]
pub fn blob_token_delete(app: S, venture_id: String) -> Result<()> {
    let removed = secrets::delete(&startit_launchpad::blob::token_key(&venture_id));
    log(&app, "blob.token_delete", &venture_id, removed)
}

#[derive(Serialize)]
pub struct DeployResult {
    page: LandingPage,
    state: String,
    /// The address the site is served at once Vercel is done.
    url: Option<String>,
}

/// The production address: the project's own *.vercel.app alias when Vercel gave one.
fn live_url(d: &startit_devops::vercel::Deployment) -> Option<String> {
    let alias = |a: &String| if a.starts_with("http") { a.clone() } else { format!("https://{a}") };
    let own = format!("{}.vercel.app", d.project_name);
    d.aliases
        .iter()
        .find(|a| a.trim_start_matches("https://") == own)
        .or_else(|| d.aliases.first())
        .map(alias)
        .or_else(|| d.url.clone())
}

async fn wait_ready(
    vercel: &startit_devops::vercel::Vercel,
    mut d: startit_devops::vercel::Deployment,
    cancel: &CancellationToken,
) -> Result<startit_devops::vercel::Deployment> {
    let started = std::time::Instant::now();
    while !startit_devops::vercel::is_final(&d.state) && started.elapsed() < DEPLOY_WAIT {
        tokio::select! {
            _ = cancel.cancelled() => return Err(Error::Invalid("stopped waiting; the deployment continues on Vercel".into())),
            _ = tokio::time::sleep(std::time::Duration::from_secs(3)) => {}
        }
        d = vercel.deployment(&d.id).await?;
    }
    Ok(d)
}

async fn deploy_page(app: &App, venture_id: &str, cancel: &CancellationToken) -> Result<DeployResult> {
    use startit_devops::vercel::{self, DeployFile, Vercel};
    let page = landing::get(&app.db, venture_id)?
        .ok_or_else(|| Error::Invalid("generate a landing page first".into()))?;
    // Without the store token the lead form would fail for every visitor.
    let blob_token = secrets::get(&startit_launchpad::blob::token_key(venture_id))?
        .ok_or_else(|| Error::Invalid("save the Blob store token for lead capture first".into()))?;
    let client = Vercel::from_keychain(&app.db)?;
    let files: Vec<DeployFile> = landing::site_files(&app.db, &page)?
        .into_iter()
        .map(|(path, data)| DeployFile { path, data })
        .collect();
    let project = page.vercel_project.clone().unwrap_or_else(|| page.slug.clone());
    let mut d = if page.vercel_project.is_some() {
        client.set_env(&project, BLOB_ENV, &blob_token).await?;
        client.deploy_files(&project, &files, true).await?
    } else {
        // The first deployment creates the project; variables apply only to later deployments,
        // so set the token and deploy once more.
        let first = client.deploy_files(&project, &files, true).await?;
        vercel::record_deployment(&app.db, &first, "landing", None, Some(venture_id))?;
        client.set_env(&first.project_id, BLOB_ENV, &blob_token).await?;
        client.deploy_files(&first.project_name, &files, true).await?
    };
    vercel::record_deployment(&app.db, &d, "landing", None, Some(venture_id))?;
    d = wait_ready(&client, d, cancel).await?;
    vercel::record_deployment(&app.db, &d, "landing", None, Some(venture_id))?;
    let url = live_url(&d);
    if d.state == "READY" {
        if let Some(u) = &url {
            landing::record_deployment(&app.db, page.id, &d.project_name, u)?;
        }
    } else if d.state == "ERROR" || d.state == "CANCELED" {
        return Err(Error::Service(format!("Vercel reports the deployment as {}; see its build logs on the Deploy page", d.state)));
    }
    Ok(DeployResult { page: landing::get_by_id(&app.db, page.id)?, state: d.state, url })
}

/// Publishing the page is an external action: the UI confirms it with the user first.
#[tauri::command]
pub async fn landing_deploy(app: S<'_>, lp: L<'_>, venture_id: String, request_id: String) -> Result<DeployResult> {
    let job = Job::start(&lp, request_id);
    let result = deploy_page(&app, &venture_id, &job.token).await;
    log(&app, "landing.deploy", &venture_id, result)
}

#[tauri::command]
pub async fn leads_sync(app: S<'_>, venture_id: String, delete_after: bool) -> Result<leads::SyncReport> {
    use startit_launchpad::blob::{self, BlobClient};
    let token = secrets::get(&blob::token_key(&venture_id))?
        .ok_or_else(|| Error::Invalid("save the Blob store token on the Landing page first".into()))?;
    let result = async { leads::sync(&app.db, &venture_id, &BlobClient::new(blob::DEFAULT_API, &token)?, delete_after).await }.await;
    log(&app, "leads.sync", &venture_id, result)
}

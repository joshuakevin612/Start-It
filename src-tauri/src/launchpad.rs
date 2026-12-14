//! Phase 4 IPC: ventures, Spark Session, War Room, Cofounder, Moodboard, landing pages, leads.
//! Thin: validate, call startit-launchpad, write the audit record.
//! Model calls and fetches run here in Rust; the webview never sees a key or calls a provider.
use crate::App;
use serde::Serialize;
use startit_core::gate::Actor;
use startit_core::gateway::{self, Event};
use startit_core::{audit, secrets, Error, Result};
use startit_launchpad::blob;
use startit_launchpad::landing::{self, Content, LandingPage, Revision};
use startit_launchpad::moodboard::{self, Analysis, Profile};
use startit_launchpad::spark::{self, Answered, TopicStatus, Turn};
use startit_launchpad::venture::{self, Brief, BriefVersion, FieldChange, StaleItem, Venture};
use startit_launchpad::war_room::{self, Progress, Report};
use startit_launchpad::growth::{self, Analytics, Item};
use startit_launchpad::prospector::{self, Icp, Prospect};
use startit_launchpad::{cofounder, crm, leads, mail, testimonials};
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

// ---------- CRM ----------

#[tauri::command(async)]
pub fn crm_add(app: S, venture_id: String, email: String, name: String, note: String) -> Result<i64> {
    let result = crm::add(&app.db, &venture_id, &email, &name, &note);
    log(&app, "crm.add", &venture_id, result)
}

#[tauri::command(async)]
pub fn crm_set_stage(app: S, lead_id: i64, stage: String) -> Result<()> {
    log(&app, "crm.set_stage", &lead_id.to_string(), crm::set_stage(&app.db, lead_id, &stage))
}

#[tauri::command(async)]
pub fn crm_set_tags(app: S, lead_id: i64, tags: String) -> Result<()> {
    log(&app, "crm.set_tags", &lead_id.to_string(), crm::set_tags(&app.db, lead_id, &tags))
}

#[tauri::command(async)]
pub fn crm_set_follow_up(app: S, lead_id: i64, at: Option<i64>) -> Result<()> {
    log(&app, "crm.set_follow_up", &lead_id.to_string(), crm::set_follow_up(&app.db, lead_id, at))
}

#[tauri::command(async)]
pub fn crm_add_note(app: S, lead_id: i64, note: String) -> Result<()> {
    log(&app, "crm.add_note", &lead_id.to_string(), crm::add_note(&app.db, lead_id, &note))
}

#[tauri::command(async)]
pub fn crm_events(app: S, lead_id: i64) -> Result<Vec<crm::LeadEvent>> {
    crm::events(&app.db, lead_id)
}

/// External action: the UI shows who and what, and asks before calling this.
#[tauri::command]
pub async fn crm_send(app: S<'_>, lead_id: i64, subject: String, body: String) -> Result<()> {
    let account = mail::load()?.ok_or_else(|| Error::Invalid("connect your Gmail on the Keys page first".into()))?;
    let result = mail::send(&app.db, &mail::Server::current(), &account, lead_id, &subject, &body).await;
    log(&app, "crm.send", &lead_id.to_string(), result)
}

/// Destructive: the UI asks for confirmation first.
#[tauri::command(async)]
pub fn crm_delete(app: S, lead_id: i64) -> Result<()> {
    log(&app, "crm.delete", &lead_id.to_string(), crm::delete(&app.db, lead_id))
}

#[tauri::command]
pub async fn crm_draft(app: S<'_>, lp: L<'_>, lead_id: i64, reply: String, request_id: String) -> Result<crm::Draft> {
    let job = Job::start(&lp, request_id);
    let result = crm::draft(&app.db, lead_id, &reply, &job.token).await;
    log(&app, "crm.draft", &lead_id.to_string(), result)
}

// ---------- Prospector ----------

#[tauri::command(async)]
pub fn prospector_icp(app: S, venture_id: String) -> Result<Option<Icp>> {
    prospector::get_icp(&app.db, &venture_id)
}

#[tauri::command(async)]
pub fn prospector_save_icp(app: S, venture_id: String, icp: Icp) -> Result<Icp> {
    let result = prospector::save_icp(&app.db, &venture_id, icp);
    log(&app, "prospector.save_icp", &venture_id, result)
}

#[tauri::command]
pub async fn prospector_draft_icp(app: S<'_>, lp: L<'_>, venture_id: String, request_id: String) -> Result<Icp> {
    let job = Job::start(&lp, request_id);
    let result = prospector::draft_icp(&app.db, &venture_id, &job.token).await;
    log(&app, "prospector.draft_icp", &venture_id, result)
}

#[tauri::command]
pub async fn prospector_search(app: S<'_>, lp: L<'_>, venture_id: String, request_id: String) -> Result<Vec<Prospect>> {
    let job = Job::start(&lp, request_id);
    let result = prospector::search(&app.db, &venture_id, &job.token).await;
    log(&app, "prospector.search", &venture_id, result)
}

#[tauri::command(async)]
pub fn prospector_list(app: S, venture_id: String) -> Result<Vec<Prospect>> {
    prospector::list(&app.db, &venture_id)
}

#[tauri::command(async)]
pub fn prospector_dismiss(app: S, id: i64) -> Result<()> {
    log(&app, "prospector.dismiss", &id.to_string(), prospector::dismiss(&app.db, id))
}

#[tauri::command(async)]
pub fn prospector_restore(app: S, id: i64) -> Result<()> {
    log(&app, "prospector.restore", &id.to_string(), prospector::restore(&app.db, id))
}

#[tauri::command(async)]
pub fn prospector_add_to_people(app: S, id: i64) -> Result<i64> {
    log(&app, "prospector.add_to_people", &id.to_string(), prospector::add_to_people(&app.db, id))
}

// ---------- Raise Room, Signal, Nightshift, analytics ----------

#[tauri::command(async)]
pub fn growth_list(app: S, venture_id: String, prefix: String) -> Result<Vec<Item>> {
    growth::list(&app.db, &venture_id, &prefix)
}

#[tauri::command]
pub async fn growth_generate(app: S<'_>, lp: L<'_>, venture_id: String, kind: String, note: String, request_id: String) -> Result<Item> {
    let job = Job::start(&lp, request_id);
    let result = growth::generate(&app.db, &venture_id, &kind, &note, &job.token).await;
    log(&app, "growth.generate", &kind, result)
}

#[tauri::command]
pub async fn growth_discover(app: S<'_>, lp: L<'_>, venture_id: String, kind: String, request_id: String) -> Result<Vec<Item>> {
    let job = Job::start(&lp, request_id);
    let result = growth::discover(&app.db, &venture_id, &kind, &job.token).await;
    log(&app, "growth.discover", &kind, result)
}

#[tauri::command(async)]
pub fn growth_set_status(app: S, id: i64, status: String) -> Result<()> {
    log(&app, "growth.set_status", &format!("{id} {status}"), growth::set_status(&app.db, id, &status))
}

#[tauri::command(async)]
pub fn growth_edit(app: S, id: i64, title: String, body: String) -> Result<()> {
    log(&app, "growth.edit", &id.to_string(), growth::edit(&app.db, id, &title, &body))
}

#[tauri::command(async)]
pub fn growth_delete(app: S, id: i64) -> Result<()> {
    log(&app, "growth.delete", &id.to_string(), growth::delete(&app.db, id))
}

#[tauri::command(async)]
pub fn growth_agenda(app: S, venture_id: String) -> Result<Vec<String>> {
    growth::agenda(&app.db, &venture_id)
}

#[tauri::command(async)]
pub fn growth_waiting(app: S, venture_id: String) -> Result<Vec<growth::Waiting>> {
    growth::waiting(&app.db, &venture_id)
}

#[tauri::command(async)]
pub fn growth_analytics(app: S, venture_id: String) -> Result<Analytics> {
    growth::analytics(&app.db, &venture_id)
}

// ---------- Testimonials ----------

#[tauri::command(async)]
pub fn testimonials_list(app: S, venture_id: String) -> Result<Vec<testimonials::Testimonial>> {
    testimonials::list(&app.db, &venture_id)
}

#[tauri::command(async)]
pub fn testimonials_add(app: S, venture_id: String, name: String, role: String, quote: String, consent: bool) -> Result<()> {
    let result = testimonials::add(&app.db, &venture_id, &name, &role, &quote, consent);
    log(&app, "testimonials.add", &venture_id, result)
}

#[tauri::command(async)]
pub fn testimonials_set_status(app: S, id: i64, status: String) -> Result<()> {
    let result = testimonials::set_status(&app.db, id, &status);
    log(&app, "testimonials.set_status", &format!("{id} {status}"), result)
}

/// Destructive: the UI asks for confirmation first.
#[tauri::command(async)]
pub fn testimonials_delete(app: S, id: i64) -> Result<()> {
    log(&app, "testimonials.delete", &id.to_string(), testimonials::delete(&app.db, id))
}

#[tauri::command]
pub async fn testimonials_sync(app: S<'_>, venture_id: String) -> Result<leads::SyncReport> {
    let saved = secrets::get(&blob::token_key(&venture_id))?;
    let result = async {
        let client = blob_main_client(&app, &venture_id, saved.as_deref()).await?;
        testimonials::sync(&app.db, &venture_id, &client).await
    }
    .await;
    log(&app, "testimonials.sync", &venture_id, result)
}

// ---------- Deploy and lead capture (Phase 3 Vercel client + Phase 4 Blob client) ----------

/// The variable a hand-added read-write token is published under. Stores that StartIt connects
/// itself need no token: Vercel gives the site `BLOB_STORE_ID` and an OIDC token.
const BLOB_ENV: &str = "BLOB_READ_WRITE_TOKEN";
/// How long a deploy command waits for Vercel to finish building before handing back.
const DEPLOY_WAIT: std::time::Duration = std::time::Duration::from_secs(180);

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

/// The name of the private store StartIt creates for a site, for example "pipe-pay-leads".
fn lead_store_name(slug: &str) -> String {
    let clean: String = slug.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' }).collect();
    let clean = clean.trim_matches('-');
    let base: String = clean.chars().take(60).collect();
    format!("{}-leads", base.trim_end_matches('-'))
}

/// Records one external step in the audit log, whatever its outcome.
fn audit_step<T>(app: &App, action: &str, target: &str, result: Result<T>) -> Result<T> {
    audit::logged(&app.db, &Actor::User, action, target, result)
}

/// Makes sure the venture has a private Blob store that is connected to the Vercel project, creating
/// whatever is missing. Safe to run again after a failure: a store that already exists (found by its
/// name) is reused and a connection that already exists is left alone.
async fn ensure_lead_storage(
    app: &App,
    client: &startit_devops::vercel::Vercel,
    venture_id: &str,
    project_name: &str,
    slug: &str,
) -> Result<blob::LeadStore> {
    let project_id = audit_step(app, "vercel.project_lookup", project_name, client.project_id(project_name).await)?;
    let name = lead_store_name(slug);
    let stores = audit_step(app, "vercel.blob_list", &name, client.blob_stores().await)?;
    let saved = blob::saved_store(&app.db, venture_id)?;
    // Prefer the store this venture remembers, then one with the expected name.
    let found = stores
        .iter()
        .find(|s| saved.as_ref().is_some_and(|k| k.id == s.id))
        .or_else(|| stores.iter().find(|s| s.name == name));
    let (id, connected) = match found {
        Some(s) if s.access.as_deref().is_some_and(|a| a != "private") => {
            return Err(Error::Invalid(format!(
                "a public Blob store named \"{}\" already exists in your Vercel account. Delete it or rename it on Vercel, then publish again, so the sign-ups stay private",
                s.name
            )))
        }
        Some(s) => (s.id.clone(), s.project_ids.contains(&project_id)),
        None => (audit_step(app, "vercel.blob_create", &name, client.create_private_blob_store(&name, None).await)?, false),
    };
    // Remember the store at once so a failure below does not lose it.
    let store = blob::LeadStore { id: id.clone(), name: name.clone(), project_id: project_id.clone() };
    blob::save_store(&app.db, venture_id, &store)?;
    if !connected {
        audit_step(
            app,
            "vercel.blob_connect",
            &format!("{name} -> {project_name}"),
            client.connect_blob_store(&id, &project_id, &["production", "preview", "development"]).await,
        )?;
    }
    Ok(store)
}

async fn deploy_page(app: &App, venture_id: &str, cancel: &CancellationToken) -> Result<DeployResult> {
    use startit_devops::vercel::{self, DeployFile, Vercel};
    let page = landing::get(&app.db, venture_id)?
        .ok_or_else(|| Error::Invalid("generate a landing page first".into()))?;
    let client = Vercel::from_keychain(&app.db)?;
    let files: Vec<DeployFile> = landing::site_files(&app.db, &page)?
        .into_iter()
        .map(|(path, data)| DeployFile { path, data })
        .collect();
    let project = page.vercel_project.clone().unwrap_or_else(|| page.slug.clone());
    // A token the owner added by hand on the Keys page keeps working as before. Otherwise StartIt
    // creates and connects a private store itself.
    let manual_token = secrets::get(&blob::token_key(venture_id))?;
    let mut d = match manual_token {
        Some(token) => {
            if page.vercel_project.is_some() {
                client.set_env(&project, BLOB_ENV, &token).await?;
                client.deploy_files(&project, &files, true).await?
            } else {
                let first = client.deploy_files(&project, &files, true).await?;
                vercel::record_deployment(&app.db, &first, "landing", None, Some(venture_id))?;
                client.set_env(&first.project_id, BLOB_ENV, &token).await?;
                client.deploy_files(&first.project_name, &files, true).await?
            }
        }
        None => {
            // 1. The first deployment creates the project, which the store has to be connected to.
            let first = if page.vercel_project.is_none() {
                let first = audit_step(app, "vercel.deploy", &project, client.deploy_files(&project, &files, true).await)?;
                vercel::record_deployment(&app.db, &first, "landing", None, Some(venture_id))?;
                Some(first)
            } else {
                None
            };
            let project_name = first.as_ref().map(|f| f.project_name.clone()).filter(|n| !n.is_empty()).unwrap_or(project.clone());
            // 2-3. Create the private store (or find it again) and connect it to the project.
            let store = ensure_lead_storage(app, &client, venture_id, &project_name, &page.slug).await?;
            // Collecting leads: the connection adds a read-write token only if Vercel was asked to.
            // When it exists, keep it for importing leads; otherwise leads are imported with a
            // short-lived token fetched on demand (see leads_sync).
            if let Ok(Some(rw)) = client.env_value(&store.project_id, BLOB_ENV).await {
                secrets::set(&blob::token_key(venture_id), &rw)?;
            }
            // 4. Variables apply only to new deployments, so deploy (again) now that the store is connected.
            audit_step(app, "vercel.deploy", &project_name, client.deploy_files(&project_name, &files, true).await)?
        }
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

/// The credentials for reading leads. A saved read-write token wins; otherwise, for a store StartIt
/// created, Vercel is asked for a fresh short-lived token (the one `vercel env pull` downloads).
async fn blob_main_client(app: &App, venture_id: &str, saved: Option<&str>) -> Result<blob::BlobClient> {
    use startit_devops::vercel::Vercel;
    if let Some(token) = saved {
        return blob::BlobClient::new(blob::DEFAULT_API, token);
    }
    let store = blob::saved_store(&app.db, venture_id)?
        .ok_or_else(|| Error::Invalid("publish your landing page first: StartIt creates the sign-up storage when it publishes".into()))?;
    let env = audit_step(
        app,
        "vercel.env_pull",
        &store.name,
        Vercel::from_keychain(&app.db)?.pull_env(&store.project_id, "development").await,
    )?;
    let oidc = env.get("VERCEL_OIDC_TOKEN").filter(|t| !t.is_empty()).ok_or_else(|| {
        Error::Service("Vercel did not give StartIt access to the sign-up storage. Publish the page again, or add a Blob token under \"I already have a Blob token\" on the Keys page.".into())
    })?;
    Ok(blob::BlobClient::new(blob::DEFAULT_API, oidc)?.with_store(env.get("BLOB_STORE_ID").map(String::as_str).unwrap_or(&store.id)))
}

#[tauri::command]
pub async fn leads_sync(app: S<'_>, venture_id: String, delete_after: bool) -> Result<leads::SyncReport> {
    use startit_launchpad::blob::{self, BlobClient};
    let id = blob::token_key(&venture_id);
    let token = secrets::get(&id)?;
    // The backup token belongs to a different store, so it is only used to import leads from it too.
    let backup = secrets::get(&secrets::backup_id(&id))?;
    let result = async {
        let main = blob_main_client(&app, &venture_id, token.as_deref()).await?;
        let second = backup.as_deref().map(|t| BlobClient::new(blob::DEFAULT_API, t)).transpose()?;
        let clients: Vec<&BlobClient> = std::iter::once(&main).chain(second.as_ref()).collect();
        leads::sync_stores(&app.db, &venture_id, &clients, delete_after).await
    }
    .await;
    log(&app, "leads.sync", &venture_id, result)
}

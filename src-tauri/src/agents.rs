//! Phase 2 IPC and the background engine: Bays, Squad, Relay, approvals, schedules.
//! Every change writes an audit record.
use crate::App;
use serde::{Deserialize, Serialize};
use startit_core::bays::{self, AgentSpec, Role};
use startit_core::gate::Actor;
use startit_core::{approvals, audit, claims, db, gatekeeper, hooks, pty, relay, schedule, squad, Error, Result};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const USER: &str = "user";
const MAX_MAKERS: u8 = 4;

#[derive(Debug, Clone, Serialize)]
pub struct Bay {
    /// The terminal session id.
    id: String,
    name: String,
    role: Role,
    workspace_id: String,
    command: String,
    exit_code: Option<u32>,
    /// A prompt is still waiting for the CLI to be ready.
    waiting_prompt: bool,
}

struct Pending {
    session: String,
    prompt: String,
    ready_text: String,
    deadline: Instant,
    schedule_id: Option<i64>,
}

#[derive(Default)]
pub struct Agents {
    bays: Mutex<HashMap<String, (Bay, Option<i64>)>>,
    pending: Mutex<Vec<Pending>>,
    stop: Arc<AtomicBool>,
    verifying: AtomicBool,
    /// Held while anything is started, so emergency stop cannot miss a half-started agent.
    launch: Mutex<()>,
    /// Where agents and hooks find `startit-cli`.
    cli: PathBuf,
    db_path: PathBuf,
}

impl Agents {
    pub fn new(cli: PathBuf, db_path: PathBuf) -> Self {
        Self { cli, db_path, ..Default::default() }
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Copy `startit-cli` into a folder of its own, so adding it to PATH adds nothing else.
pub fn install_cli(data: &Path) -> PathBuf {
    let name = if cfg!(windows) { "startit-cli.exe" } else { "startit-cli" };
    let target = data.join("bin").join(name);
    let source = std::env::current_exe().ok().and_then(|e| Some(e.parent()?.join(name)));
    if let Some(source) = source.filter(|s| s.is_file()) {
        let _ = std::fs::create_dir_all(data.join("bin"));
        // Fails harmlessly if an agent is running the old copy right now.
        let _ = std::fs::copy(source, &target);
    }
    target
}

fn root(app: &App, workspace_id: &str) -> Result<PathBuf> {
    Ok(PathBuf::from(app.db.workspace(workspace_id)?.root))
}

fn record(app: &App, action: &str, target: &str) -> Result<()> {
    audit::record(&app.db, &Actor::User, action, target, "ok")
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 32
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        && ![USER, "assistant", relay::EVERYONE].contains(&name.to_ascii_lowercase().as_str())
}

fn free_name(app: &App, workspace_id: &str, base: &str) -> String {
    let bays = lock(&app.agents.bays);
    let taken = |n: &str| bays.values().any(|(b, _)| b.workspace_id == workspace_id && b.name == n && b.exit_code.is_none());
    (1..).map(|i| format!("{base}-{i}")).find(|n| !taken(n)).unwrap_or_else(|| base.to_string())
}

struct Launch<'a> {
    workspace_id: &'a str,
    name: String,
    role: Role,
    spec: &'a AgentSpec,
    prompt: Option<String>,
    schedule_id: Option<i64>,
    size: (u16, u16),
}

fn open_bay(handle: &AppHandle, app: &App, launch: Launch) -> Result<Bay> {
    let Launch { workspace_id, name, role, spec, prompt, schedule_id, size } = launch;
    if !valid_name(&name) {
        return Err(Error::Invalid("use a short name made of letters, numbers, - or _".into()));
    }
    if spec.command.trim().is_empty() {
        return Err(Error::Invalid("choose a command to run".into()));
    }
    if !app.agents.cli.is_file() {
        return Err(Error::Invalid("startit-cli is missing; run `cargo build -p startit-cli` and restart".into()));
    }
    let mut bays_now = lock(&app.agents.bays);
    if bays_now
        .values()
        .any(|(b, _)| b.workspace_id == workspace_id && b.name == name && b.exit_code.is_none())
    {
        return Err(Error::Invalid(format!("a helper called {name} is already running")));
    }
    let root = root(app, workspace_id)?;
    let prompt = prompt.map(|p| bays::single_line(&p)).filter(|p| !p.is_empty());
    let as_argument = spec.prompt_flag.is_some() && prompt.as_deref().is_some_and(bays::safe_as_argument);
    let line = bays::launch_line(spec, as_argument);
    let (shell, args) = pty::shell_command(&line);

    let mut path = vec![app.agents.cli.parent().unwrap_or(&root).to_path_buf()];
    path.extend(std::env::var_os("PATH").iter().flat_map(std::env::split_paths));
    let path = std::env::join_paths(path).map_err(|e| Error::Terminal(e.to_string()))?;
    let env = [
        ("PATH", path.to_string_lossy().into_owned()),
        ("STARTIT_DB", app.agents.db_path.to_string_lossy().into_owned()),
        ("STARTIT_WORKSPACE", workspace_id.to_string()),
        ("STARTIT_AGENT", name.clone()),
        ("STARTIT_ROLE", role.as_str().to_string()),
        (bays::PROMPT_VAR, prompt.clone().filter(|_| as_argument).unwrap_or_default()),
    ];

    let exit_handle = handle.clone();
    let on_exit: pty::OnExit = Box::new(move |id, code| {
        let app = exit_handle.state::<App>();
        let schedule_id = {
            let mut bays = lock(&app.agents.bays);
            let found = bays.get_mut(id).map(|(bay, s)| {
                bay.exit_code = Some(code);
                (bay.workspace_id.clone(), bay.name.clone(), *s)
            });
            found.and_then(|(workspace_id, name, s)| {
                // Under the lock, so a new Bay with this name cannot have claimed anything yet.
                let _ = claims::release(&app.db, &workspace_id, &name, &[]);
                s
            })
        };
        if let Some(s) = schedule_id {
            let _ = schedule::record_result(&app.db, s, &if code == 0 { "Finished".to_string() } else { format!("Stopped with a problem (code {code})") });
        }
        let _ = exit_handle.emit("pty://exited", (id, code));
    });
    let actor = Actor::Agent(name.clone());
    let session = audit::logged(
        &app.db,
        &Actor::User,
        "bay.open",
        &format!("{name} ({}): {}", role.as_str(), spec.command),
        app.pty.spawn(&shell, &args, &root, &actor.label(), &env, size, on_exit),
    )?;

    let bay = Bay {
        id: session.id.clone(),
        name,
        role,
        workspace_id: workspace_id.to_string(),
        command: spec.command.clone(),
        exit_code: None,
        waiting_prompt: false,
    };
    bays_now.insert(session.id.clone(), (bay.clone(), schedule_id));
    drop(bays_now);
    // A prompt that did not go on the command line is typed once the CLI is ready.
    if let (false, Some(prompt)) = (as_argument, prompt) {
        lock(&app.agents.pending).push(Pending {
            session: session.id,
            prompt,
            ready_text: spec.ready_text.clone(),
            deadline: Instant::now() + bays::READY_TIMEOUT,
            schedule_id,
        });
    }
    Ok(bay)
}

fn start_squad(
    handle: &AppHandle,
    app: &App,
    workspace_id: &str,
    spec: &AgentSpec,
    makers: u8,
    goal: &str,
    schedule_id: Option<i64>,
) -> Result<Vec<Bay>> {
    if goal.trim().is_empty() {
        return Err(Error::Invalid("describe what the team should do".into()));
    }
    let maker_names: Vec<String> = (1..=makers.clamp(1, MAX_MAKERS)).map(|i| format!("maker-{i}")).collect();
    let mut members = vec![("lead".to_string(), Role::Lead)];
    members.extend(maker_names.iter().map(|n| (n.clone(), Role::Maker)));
    members.push(("critic".to_string(), Role::Critic));
    {
        let bays = lock(&app.agents.bays);
        if bays.values().any(|(b, _)| b.workspace_id == workspace_id && b.exit_code.is_none() && b.role != Role::Solo) {
            return Err(Error::Invalid("a team is already running; close its helpers first".into()));
        }
    }
    let mut opened = Vec::new();
    for (name, role) in members {
        let prompt = bays::role_prompt(role, &name, &maker_names, goal);
        let launch = Launch { workspace_id, name, role, spec, prompt: Some(prompt), schedule_id, size: (100, 30) };
        opened.push(open_bay(handle, app, launch)?);
    }
    Ok(opened)
}

fn deliver_prompts(app: &App) {
    let mut ready = Vec::new();
    lock(&app.agents.pending).retain(|p| {
        let Some((output, idle)) = app.pty.activity(&p.session) else { return false };
        if bays::is_ready(&output, idle, &p.ready_text) {
            ready.push((p.session.clone(), bays::keystrokes(&p.prompt, &output), p.schedule_id));
            return false;
        }
        if Instant::now() < p.deadline {
            return true;
        }
        let _ = audit::record(&app.db, &Actor::User, "bay.prompt", &p.session, "failed: the helper did not start in time");
        if let Some(s) = p.schedule_id {
            let _ = schedule::record_result(&app.db, s, "Did not start in time, so nothing was sent to it");
        }
        false
    });
    for (session, bytes, schedule_id) in ready {
        let sent = app.pty.write(&session, &bytes).and_then(|()| {
            // Enter on its own, after the CLI has taken in the paste.
            std::thread::sleep(Duration::from_millis(150));
            app.pty.write(&session, b"\r")
        });
        let outcome = if sent.is_ok() { "Working on it" } else { "failed: its window was closed" };
        let _ = audit::record(&app.db, &Actor::User, "bay.prompt", &session, outcome);
        if let Some(s) = schedule_id {
            let _ = schedule::record_result(&app.db, s, outcome);
        }
    }
}

fn run_due_schedules(handle: &AppHandle, app: &App) {
    let _starting = lock(&app.agents.launch);
    for s in schedule::take_due(&app.db, db::now_ms()).unwrap_or_default() {
        let started = if s.squad {
            start_squad(handle, app, &s.workspace_id, &s.spec, 2, &s.prompt, Some(s.id)).map(drop)
        } else {
            let launch = Launch {
                workspace_id: &s.workspace_id,
                name: free_name(app, &s.workspace_id, "scheduled"),
                role: Role::Solo,
                spec: &s.spec,
                prompt: Some(s.prompt.clone()),
                schedule_id: Some(s.id),
                size: (100, 30),
            };
            open_bay(handle, app, launch).map(drop)
        };
        let result = match &started {
            Ok(()) if s.spec.prompt_flag.is_some() && bays::safe_as_argument(&s.prompt) => {
                "Started".to_string()
            }
            Ok(()) => "Starting up".to_string(),
            Err(e) => format!("failed: {e}"),
        };
        let _ = schedule::record_result(&app.db, s.id, &result);
    }
}

struct Verifying(AppHandle);

impl Drop for Verifying {
    fn drop(&mut self) {
        self.0.state::<App>().agents.verifying.store(false, Ordering::SeqCst);
    }
}

fn verify_in_background(handle: &AppHandle, app: &App) {
    let _starting = lock(&app.agents.launch);
    let waiting = squad::verifying_workspaces(&app.db).unwrap_or_default();
    let Some(workspace_id) = waiting.into_iter().next() else { return };
    if app.agents.verifying.swap(true, Ordering::SeqCst) {
        return;
    }
    app.agents.stop.store(false, Ordering::SeqCst);
    let handle = handle.clone();
    std::thread::spawn(move || {
        let _done = Verifying(handle.clone());
        let app = handle.state::<App>();
        let has_critic = lock(&app.agents.bays)
            .values()
            .any(|(b, _)| b.workspace_id == workspace_id && b.role == Role::Critic && b.exit_code.is_none());
        let result = root(&app, &workspace_id)
            .and_then(|root| squad::verify_next(&app.db, &workspace_id, &root, has_critic, &app.agents.stop));
        let (target, outcome) = match result {
            Ok(Some((id, passed))) => (format!("#{id}"), if passed { "passed" } else { "failed" }.to_string()),
            Ok(None) => (String::new(), String::new()),
            Err(e) => (workspace_id.clone(), format!("could not run: {e}")),
        };
        if !outcome.is_empty() {
            let _ = audit::record(&app.db, &Actor::User, "task.verify", &target, &outcome);
        }
    });
}

/// Delivers prompts, fires schedules and verifies submitted work while the app is open.
pub fn start_engine(handle: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(500));
        let app = handle.state::<App>();
        deliver_prompts(&app);
        run_due_schedules(&handle, &app);
        verify_in_background(&handle, &app);
    });
}

/// The human override for everything agents are doing.
pub fn stop_all(app: &App) -> Result<String> {
    app.agents.stop.store(true, Ordering::SeqCst);
    // Waits for a launch in progress, then holds off new ones until everything is dead.
    let _stopped = lock(&app.agents.launch);
    lock(&app.agents.pending).clear();
    squad::cancel_verifying(&app.db)?;
    let schedules = app.db.conn().execute("UPDATE schedules SET enabled=0 WHERE enabled=1", [])?;
    let approvals = app
        .db
        .conn()
        .execute("UPDATE approvals SET status='rejected' WHERE status IN ('pending','approved')", [])?;
    app.db.conn().execute("DELETE FROM claims", [])?;
    let terminals = app.pty.close_all();
    lock(&app.agents.bays).clear();
    Ok(format!("{terminals} terminal(s), {schedules} schedule(s) paused, {approvals} request(s) rejected"))
}

/// Called when the user closes a terminal: forget its Bay and free its files.
pub fn closed(app: &App, session: &str) -> Result<()> {
    lock(&app.agents.pending).retain(|p| p.session != session);
    let mut bays = lock(&app.agents.bays);
    // An exited Bay already gave up its claims; its name may be in use again.
    if let Some((bay, _)) = bays.remove(session).filter(|(b, _)| b.exit_code.is_none()) {
        claims::release(&app.db, &bay.workspace_id, &bay.name, &[])?;
    }
    Ok(())
}

#[derive(Serialize)]
pub struct AgentsState {
    bays: Vec<Bay>,
    tasks: Vec<squad::Task>,
    claims: Vec<claims::Claim>,
    messages: Vec<relay::Message>,
    approvals: Vec<approvals::Approval>,
    schedules: Vec<schedule::Schedule>,
    verify_command: String,
    hooks_installed: bool,
}

#[tauri::command(async)]
pub fn agents_state(app: State<App>, workspace_id: String) -> Result<AgentsState> {
    let mut list: Vec<Bay> = {
        let waiting: Vec<String> = lock(&app.agents.pending).iter().map(|p| p.session.clone()).collect();
        lock(&app.agents.bays)
            .values()
            .filter(|(b, _)| b.workspace_id == workspace_id)
            .map(|(b, _)| Bay { waiting_prompt: waiting.contains(&b.id), ..b.clone() })
            .collect()
    };
    list.sort_by(|a, b| a.id.cmp(&b.id));
    let db = &app.db;
    Ok(AgentsState {
        bays: list,
        tasks: squad::list(db, &workspace_id)?,
        claims: claims::list(db, &workspace_id)?,
        messages: relay::recent(db, &workspace_id, 200)?,
        approvals: approvals::list(db, &workspace_id)?,
        schedules: schedule::list(db, &workspace_id)?,
        verify_command: squad::verify_command(db, &workspace_id)?.unwrap_or_default(),
        hooks_installed: hooks::installed(&root(&app, &workspace_id)?),
    })
}

#[tauri::command(async)]
pub fn bay_open(
    handle: AppHandle,
    app: State<App>,
    workspace_id: String,
    name: String,
    spec: AgentSpec,
    prompt: Option<String>,
) -> Result<Bay> {
    let _starting = lock(&app.agents.launch);
    let name = if name.trim().is_empty() { free_name(&app, &workspace_id, "agent") } else { name.trim().to_string() };
    let launch = Launch {
        workspace_id: &workspace_id,
        name,
        role: Role::Solo,
        spec: &spec,
        prompt,
        schedule_id: None,
        size: (100, 30),
    };
    open_bay(&handle, &app, launch)
}

#[tauri::command(async)]
pub fn squad_start(
    handle: AppHandle,
    app: State<App>,
    workspace_id: String,
    spec: AgentSpec,
    makers: u8,
    goal: String,
) -> Result<Vec<Bay>> {
    let _starting = lock(&app.agents.launch);
    start_squad(&handle, &app, &workspace_id, &spec, makers, &goal, None)
}

#[derive(Deserialize)]
pub struct TaskInput {
    title: String,
    detail: String,
    assignee: String,
    paths: Vec<String>,
    depends_on: Vec<i64>,
}

#[tauri::command(async)]
pub fn task_add(app: State<App>, workspace_id: String, task: TaskInput) -> Result<()> {
    let root = root(&app, &workspace_id)?;
    let id = squad::add(
        &app.db,
        &workspace_id,
        &root,
        squad::NewTask {
            title: task.title,
            detail: task.detail,
            assignee: task.assignee,
            paths: task.paths,
            depends_on: task.depends_on,
        },
    )?;
    record(&app, "task.add", &format!("#{id}"))
}

#[tauri::command(async)]
pub fn task_delete(app: State<App>, workspace_id: String, id: i64) -> Result<()> {
    squad::delete(&app.db, &workspace_id, id)?;
    record(&app, "task.delete", &format!("#{id}"))
}

/// The user reviewing in place of the Critic. Tests have still had to pass first.
#[tauri::command(async)]
pub fn task_review(app: State<App>, workspace_id: String, id: i64, approve: bool, notes: String) -> Result<()> {
    squad::review(&app.db, &workspace_id, id, USER, approve, &notes)?;
    record(&app, if approve { "task.approve" } else { "task.reject" }, &format!("#{id}"))
}

#[tauri::command(async)]
pub fn verify_command_set(app: State<App>, workspace_id: String, command: String) -> Result<()> {
    squad::set_verify_command(&app.db, &workspace_id, &command)?;
    record(&app, "verify.command", &gatekeeper::redact(&command))
}

#[tauri::command(async)]
pub fn relay_post(app: State<App>, workspace_id: String, recipient: String, body: String) -> Result<()> {
    relay::send(&app.db, &workspace_id, USER, &recipient, &body)?;
    record(&app, "relay.send", &recipient)
}

#[tauri::command(async)]
pub fn claim_release(app: State<App>, workspace_id: String, owner: String) -> Result<()> {
    claims::release(&app.db, &workspace_id, &owner, &[])?;
    record(&app, "claim.release", &owner)
}

#[tauri::command(async)]
pub fn approval_decide(app: State<App>, id: i64, approve: bool) -> Result<()> {
    approvals::decide(&app.db, id, approve)?;
    let request = approvals::get(&app.db, id)?;
    record(
        &app,
        if approve { "approval.approve" } else { "approval.reject" },
        &format!("{}: {}", request.requester, request.action),
    )
}

#[tauri::command(async)]
pub fn schedule_add(app: State<App>, workspace_id: String, mut schedule: schedule::Schedule) -> Result<()> {
    root(&app, &workspace_id)?;
    schedule.workspace_id = workspace_id;
    schedule::add(&app.db, &schedule)?;
    record(&app, "schedule.add", &schedule.title)
}

#[tauri::command(async)]
pub fn schedule_delete(app: State<App>, id: i64) -> Result<()> {
    schedule::delete(&app.db, id)?;
    record(&app, "schedule.delete", &id.to_string())
}

#[tauri::command(async)]
pub fn schedule_enable(app: State<App>, id: i64, enabled: bool) -> Result<()> {
    schedule::set_enabled(&app.db, id, enabled)?;
    record(&app, if enabled { "schedule.resume" } else { "schedule.pause" }, &id.to_string())
}

#[tauri::command(async)]
pub fn hooks_install(app: State<App>, workspace_id: String) -> Result<()> {
    let root = root(&app, &workspace_id)?;
    audit::logged(
        &app.db,
        &Actor::User,
        "gatekeeper.install",
        &root.to_string_lossy(),
        hooks::install(&root, &app.agents.cli, &app.agents.db_path),
    )
}

#[tauri::command(async)]
pub fn gatekeeper_scan(app: State<App>, workspace_id: String) -> Result<Vec<gatekeeper::Finding>> {
    gatekeeper::scan_staged(&root(&app, &workspace_id)?)
}

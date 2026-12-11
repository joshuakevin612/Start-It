//! `startit-cli`: how agents in Bays use Relay, Claims, tasks and approvals, and what
//! the git hooks run. It talks to the same database as the app.
//!
//! The identity comes from environment variables set by the Bay. This coordinates
//! cooperating agents; it is not a sandbox against a hostile process.
use crate::db::Db;
use crate::gate::{self, Actor};
use crate::{approvals, audit, claims, gatekeeper, relay, squad, Error, Result};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub const HELP: &str = "startit-cli commands:
  relay send <agent|all> <text>     send a message
  relay inbox                       read your new messages
  claim <path>...                   reserve files before editing them
  release [path]...                 give them back (all if none named)
  claims                            list reservations
  task list
  task add <title> [--to agent] [--detail text] [--paths a,b] [--after 1,2]   (Lead)
  task next [--wait [seconds]]      what to work on now
  task start <id>
  task done <id> <summary>          the app then runs the tests
  task approve <id> [notes]         (Critic)
  task reject <id> <what to change> (Critic)
  approve request <action> <detail> ask the user, and wait for the answer
  Agent pushes are refused until approved; the refusal names the exact action.";

/// Short enough to finish inside an agent's own command timeout.
const DEFAULT_WAIT: u64 = 100;

struct Args {
    words: Vec<String>,
    flags: Vec<(String, String)>,
}

impl Args {
    fn parse(raw: &[String]) -> Self {
        let mut words = Vec::new();
        let mut flags = Vec::new();
        let mut it = raw.iter().peekable();
        while let Some(a) = it.next() {
            match a.strip_prefix("--") {
                Some(name) if !name.is_empty() => {
                    let value = it.next_if(|v| !v.starts_with("--")).cloned().unwrap_or_default();
                    flags.push((name.to_string(), value));
                }
                _ => words.push(a.clone()),
            }
        }
        Self { words, flags }
    }

    fn flag(&self, name: &str) -> Option<&str> {
        self.flags.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }

    fn word(&self, i: usize, what: &str) -> Result<&str> {
        self.words
            .get(i)
            .map(String::as_str)
            .ok_or_else(|| Error::Invalid(format!("missing {what}")))
    }

    fn rest(&self, i: usize) -> String {
        self.words.get(i..).unwrap_or_default().join(" ")
    }

    fn id(&self, i: usize) -> Result<i64> {
        self.word(i, "task number")?
            .trim_start_matches('#')
            .parse()
            .map_err(|_| Error::Invalid("task number must be a number".into()))
    }
}

pub type Env<'a> = &'a dyn Fn(&str) -> Option<String>;

fn describe_task(t: &squad::Task) -> String {
    let mut out = format!("#{} [{}] {} (assignee: {})", t.id, t.status, t.title, if t.assignee.is_empty() { "anyone" } else { &t.assignee });
    for (label, value) in [
        ("detail", t.detail.clone()),
        ("files", t.paths.join(", ")),
        ("summary", t.summary.clone()),
        ("note", t.note.clone()),
    ] {
        if !value.is_empty() {
            out.push_str(&format!("\n  {label}: {value}"));
        }
    }
    out
}

/// Call `probe` until it returns something or `seconds` pass.
fn wait<T>(seconds: u64, mut probe: impl FnMut() -> Result<Option<T>>) -> Result<Option<T>> {
    let deadline = Instant::now() + Duration::from_secs(seconds);
    loop {
        let found = probe()?;
        if found.is_some() || Instant::now() >= deadline {
            return Ok(found);
        }
        std::thread::sleep(Duration::from_secs(1));
    }
}

/// What a push does, from git's pre-push input: `git push origin main delete:old`.
fn push_action(remote: &str, input: &str) -> String {
    let mut action = format!("git push {remote}");
    for line in input.lines() {
        let f: Vec<&str> = line.split_whitespace().collect();
        let [_, local_sha, remote_ref, _] = f[..] else { continue };
        let name = remote_ref.strip_prefix("refs/heads/").unwrap_or(remote_ref);
        let delete = if local_sha.chars().all(|c| c == '0') { "delete:" } else { "" };
        action.push_str(&format!(" {delete}{name}"));
    }
    action
}

/// The pre-commit and pre-push hooks. The user is never blocked by claims or approvals.
fn hook(db: &Db, name: &str, remote: &str, input: &str, cwd: &Path, env: Env) -> Result<String> {
    let agent = env("STARTIT_AGENT");
    let workspace = match env("STARTIT_WORKSPACE") {
        Some(id) => Some(id),
        None => db.workspace_id_for(cwd)?,
    };
    match name {
        "pre-commit" => {
            let findings = gatekeeper::scan_staged(cwd)?;
            if !findings.is_empty() {
                let report = gatekeeper::describe(&findings);
                let actor = agent.clone().map_or(Actor::User, Actor::Agent);
                audit::record(db, &actor, "gatekeeper.block", &format!("{} finding(s)", findings.len()), "blocked")?;
                return Err(Error::Denied(format!(
                    "Gatekeeper blocked this commit:\n{report}\nRemove the secret (and unstage the file), or mark a false positive with `{}`.",
                    gatekeeper::ALLOW_MARKER
                )));
            }
            if let (Some(agent), Some(workspace)) = (agent, workspace) {
                // git runs hooks at the repository's top folder; the workspace may be below it.
                let root = dunce::canonicalize(db.workspace(&workspace)?.root)?;
                let top = dunce::canonicalize(cwd)?;
                let paths: Vec<String> = crate::git::staged_files(cwd)?
                    .iter()
                    .filter_map(|p| top.join(p).strip_prefix(&root).ok().map(|r| r.to_string_lossy().replace('\\', "/")))
                    .collect();
                gate::check_claims(db, &workspace, &Actor::Agent(agent), &paths)?;
            }
        }
        "pre-push" => {
            if let Some(agent) = agent {
                let workspace = workspace.ok_or_else(|| Error::Denied("this folder is not a StartIt workspace".into()))?;
                let action = push_action(remote, input);
                if !approvals::consume(db, &workspace, &agent, &action)? {
                    return Err(Error::Denied(format!(
                        "pushing needs the user's approval: run `startit-cli approve request \"{action}\" \"why\"`, then push again"
                    )));
                }
                audit::record(db, &Actor::Agent(agent), "git.push (approved by user)", &cwd.to_string_lossy(), "ok")?;
            }
        }
        other => return Err(Error::Invalid(format!("unknown hook {other}"))),
    }
    Ok(String::new())
}

fn execute(raw: &[String], input: &str, cwd: &Path, env: Env) -> Result<String> {
    let args = Args::parse(raw);
    let command = args.words.first().map(String::as_str).unwrap_or("help");
    if command == "help" {
        return Ok(HELP.into());
    }
    let db_path: PathBuf = args
        .flag("db")
        .map(str::to_string)
        .or_else(|| env("STARTIT_DB"))
        .ok_or_else(|| Error::Invalid("run this inside a StartIt Bay".into()))?
        .into();
    if !db_path.is_file() {
        return Err(Error::Invalid(format!("StartIt data was not found at {}", db_path.display())));
    }
    let db = Db::open(&db_path)?;
    if command == "hook" {
        let remote = args.words.get(2).map(String::as_str).unwrap_or("");
        return hook(&db, args.word(1, "hook name")?, remote, input, cwd, env);
    }

    let need = |name: &str| env(name).ok_or_else(|| Error::Invalid("run this inside a StartIt Bay".into()));
    let ws = need("STARTIT_WORKSPACE")?;
    let me = need("STARTIT_AGENT")?;
    let role = env("STARTIT_ROLE").unwrap_or_default();
    let actor = Actor::Agent(me.clone());
    let root = PathBuf::from(db.workspace(&ws)?.root);
    let only = |wanted: &str, what: &str| {
        if role == wanted || role == "solo" {
            Ok(())
        } else {
            Err(Error::Denied(format!("only the {wanted} can {what}")))
        }
    };
    // Paths are given relative to where the agent is, inside the workspace.
    let paths = |from: usize| -> Result<Vec<String>> {
        let here = dunce::canonicalize(cwd)?;
        let base = here.strip_prefix(dunce::canonicalize(&root)?).unwrap_or(Path::new("")).to_path_buf();
        args.words
            .get(from..)
            .unwrap_or_default()
            .iter()
            .map(|p| claims::normalize(&root, &base.join(p).to_string_lossy()))
            .collect()
    };
    claims::renew(&db, &ws, &me)?;
    let log = |action: &str, target: &str| audit::record(&db, &actor, action, target, "ok");
    let sub = args.words.get(1).map(String::as_str).unwrap_or("");

    match (command, sub) {
        ("relay", "send") => {
            let to = args.word(2, "recipient")?;
            relay::send(&db, &ws, &me, to, &args.rest(3))?;
            log("relay.send", to)?;
            Ok("sent".into())
        }
        ("relay", "inbox") => {
            let messages = relay::inbox(&db, &ws, &me)?;
            Ok(if messages.is_empty() {
                "no new messages".into()
            } else {
                messages.iter().map(|m| format!("{}: {}", m.sender, m.body)).collect::<Vec<_>>().join("\n")
            })
        }
        ("claim", _) => {
            let wanted = paths(1)?;
            claims::acquire(&db, &ws, &me, &wanted, claims::DEFAULT_TTL_MINUTES)?;
            log("claim.acquire", &wanted.join(", "))?;
            Ok(format!("claimed {}", wanted.join(", ")))
        }
        ("release", _) => {
            let count = claims::release(&db, &ws, &me, &paths(1)?)?;
            log("claim.release", &count.to_string())?;
            Ok(format!("released {count}"))
        }
        ("claims", _) => {
            let all = claims::list(&db, &ws)?;
            Ok(if all.is_empty() {
                "no claims".into()
            } else {
                all.iter().map(|c| format!("{} — {}", c.path, c.owner)).collect::<Vec<_>>().join("\n")
            })
        }
        ("task", "list") => {
            let all = squad::list(&db, &ws)?;
            Ok(if all.is_empty() { "no tasks".into() } else { all.iter().map(describe_task).collect::<Vec<_>>().join("\n") })
        }
        ("task", "add") => {
            only("lead", "add tasks")?;
            let split = |name: &str| {
                args.flag(name)
                    .unwrap_or("")
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            };
            let depends_on = split("after")
                .iter()
                .map(|s| s.trim_start_matches('#').parse())
                .collect::<std::result::Result<Vec<i64>, _>>()
                .map_err(|_| Error::Invalid("--after takes task numbers".into()))?;
            let id = squad::add(
                &db,
                &ws,
                &root,
                squad::NewTask {
                    title: args.rest(2),
                    detail: args.flag("detail").unwrap_or("").into(),
                    assignee: args.flag("to").unwrap_or("").into(),
                    depends_on,
                    paths: split("paths"),
                },
            )?;
            log("task.add", &format!("#{id}"))?;
            Ok(format!("added task #{id}"))
        }
        ("task", "next") => {
            let seconds = match args.flag("wait") {
                Some(v) => v.parse().unwrap_or(DEFAULT_WAIT),
                None => 0,
            };
            let found = wait(seconds, || squad::next_for(&db, &ws, &me, role == "critic"))?;
            Ok(found.map_or("nothing for you yet; run this again".into(), |t| describe_task(&t)))
        }
        ("task", "start") => {
            let task = squad::start(&db, &ws, args.id(2)?, &me)?;
            log("task.start", &format!("#{}", task.id))?;
            Ok(describe_task(&task))
        }
        ("task", "done") => {
            let id = args.id(2)?;
            squad::submit(&db, &ws, id, &me, &args.rest(3))?;
            log("task.submit", &format!("#{id}"))?;
            Ok("submitted; the app is running the tests. Check `task next --wait` for the result".into())
        }
        ("task", "approve" | "reject") => {
            only("critic", "review tasks")?;
            let id = args.id(2)?;
            squad::review(&db, &ws, id, &me, sub == "approve", &args.rest(3))?;
            log(&format!("task.{sub}"), &format!("#{id}"))?;
            Ok(format!("{sub}d #{id}"))
        }
        ("approve", "request") => {
            let action = args.word(2, "action")?.to_string();
            let id = approvals::request(&db, &ws, &me, &action, &args.rest(3))?;
            log("approval.request", &action)?;
            let decided = wait(DEFAULT_WAIT, || {
                let a = approvals::get(&db, id)?;
                Ok((a.status != "pending").then_some(a.status))
            })?;
            match decided.as_deref() {
                Some("approved") => Ok("approved".into()),
                Some(_) => Err(Error::Denied("the user rejected this".into())),
                None => Err(Error::Denied("still waiting for the user; ask again later and do not do it yet".into())),
            }
        }
        _ => Err(Error::Invalid(format!("unknown command\n{HELP}"))),
    }
}

/// Returns the process exit code and the text to print.
pub fn run(raw: &[String], input: &str, cwd: &Path, env: Env) -> (i32, String) {
    match execute(raw, input, cwd, env) {
        Ok(out) => (0, out),
        Err(e) => (1, e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Bay {
        _data: tempfile::TempDir,
        repo: tempfile::TempDir,
        db: Db,
        db_path: String,
        ws: String,
    }

    fn bay() -> Bay {
        let data = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        crate::git::init(repo.path()).unwrap();
        let file = data.path().join("s.db");
        let db = Db::open(&file).unwrap();
        let ws = db.open_workspace(repo.path()).unwrap().id;
        Bay { db_path: file.to_string_lossy().into_owned(), db, ws, repo, _data: data }
    }

    impl Bay {
        fn call(&self, agent: &str, role: &str, line: &[&str]) -> (i32, String) {
            let env = |k: &str| match k {
                "STARTIT_DB" => Some(self.db_path.clone()),
                "STARTIT_WORKSPACE" => Some(self.ws.clone()),
                "STARTIT_AGENT" => (!agent.is_empty()).then(|| agent.to_string()),
                "STARTIT_ROLE" => Some(role.to_string()),
                _ => None,
            };
            let args: Vec<String> = line.iter().map(|s| s.to_string()).collect();
            run(&args, "refs/heads/main abc refs/heads/main def\n", self.repo.path(), &env)
        }

        fn git(&self, args: &[&str]) {
            let ok = std::process::Command::new("git").current_dir(self.repo.path()).args(args).status().unwrap();
            assert!(ok.success());
        }
    }

    #[test]
    fn agents_coordinate_through_the_cli() {
        let b = bay();
        assert_eq!(b.call("lead", "lead", &["task", "add", "build", "ui", "--to", "maker-1", "--paths", "src"]).0, 0);
        assert_eq!(b.call("maker-1", "maker", &["task", "add", "x"]).0, 1);
        assert!(b.call("maker-1", "maker", &["task", "next"]).1.contains("build ui"));
        assert_eq!(b.call("maker-1", "maker", &["task", "start", "1"]).0, 0);
        let (code, text) = b.call("maker-2", "maker", &["claim", "src/a.rs"]);
        assert_eq!(code, 1, "{text}");
        assert_eq!(b.call("maker-1", "maker", &["relay", "send", "lead", "started"]).0, 0);
        assert!(b.call("lead", "lead", &["relay", "inbox"]).1.contains("maker-1: started"));
        assert!(audit::verify(&b.db).unwrap());
    }

    #[test]
    fn hooks_block_secrets_claimed_files_and_unapproved_pushes() {
        let b = bay();
        std::fs::write(b.repo.path().join("a.txt"), "hello\n").unwrap();
        b.git(&["add", "a.txt"]);
        assert_eq!(b.call("", "", &["hook", "pre-commit"]).0, 0);

        claims::acquire(&b.db, &b.ws, "maker-1", &["a.txt".into()], 10).unwrap();
        assert_eq!(b.call("maker-2", "maker", &["hook", "pre-commit"]).0, 1);
        assert_eq!(b.call("maker-1", "maker", &["hook", "pre-commit"]).0, 0);
        assert_eq!(b.call("", "", &["hook", "pre-commit"]).0, 0, "the user is not blocked by claims");

        std::fs::write(b.repo.path().join("k.txt"), format!("id=AKIA{}\n", "ABCDEFGHIJKLMNOP")).unwrap();
        b.git(&["add", "k.txt"]);
        let (code, text) = b.call("", "", &["hook", "pre-commit"]);
        assert_eq!(code, 1);
        assert!(text.contains("k.txt:1"), "{text}");

        let push = ["hook", "pre-push", "origin"];
        assert_eq!(b.call("", "", &push).0, 0);
        assert!(b.call("maker-1", "maker", &push).1.contains("git push origin main"));
        for (action, code) in [("git push origin dev", 1), ("git push origin main", 0)] {
            let id = approvals::request(&b.db, &b.ws, "maker-1", action, "").unwrap();
            approvals::decide(&b.db, id, true).unwrap();
            assert_eq!(b.call("maker-1", "maker", &push).0, code, "{action}");
        }
    }
}

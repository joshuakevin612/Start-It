//! Thin wrapper over the git CLI, so the user's own config, credentials and hooks apply.
use crate::{Error, Result};
use serde::Serialize;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Output, Stdio};

#[derive(Debug, Serialize, PartialEq)]
pub struct Change {
    pub path: String,
    /// Porcelain letters: index and worktree state ('.' = unchanged, '?' = untracked).
    pub index: char,
    pub worktree: char,
}

#[derive(Debug, Serialize, Default)]
pub struct Status {
    pub is_repo: bool,
    pub branch: String,
    pub changes: Vec<Change>,
}

#[derive(Debug, Serialize)]
pub struct Commit {
    pub hash: String,
    pub author: String,
    pub at: i64,
    pub subject: String,
}

#[derive(Debug, Serialize)]
pub struct FileDiff {
    pub original: String,
    pub modified: String,
}

fn command(root: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.current_dir(root)
        // A hostile repo config must not be able to run a program from a status poll.
        .args(["-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "--literal-pathspecs"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

fn run(root: &Path, args: &[&str], stdin: Option<&str>) -> Result<Output> {
    let mut cmd = command(root);
    cmd.args(args)
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| Error::Git(format!("could not run git: {e}")))?;
    if let (Some(text), Some(mut pipe)) = (stdin, child.stdin.take()) {
        pipe.write_all(text.as_bytes())?;
    }
    Ok(child.wait_with_output()?)
}

fn ok(root: &Path, args: &[&str], stdin: Option<&str>) -> Result<Vec<u8>> {
    let out = run(root, args, stdin)?;
    if out.status.success() {
        return Ok(out.stdout);
    }
    let mut msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if msg.is_empty() {
        msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
    }
    Err(Error::Git(msg))
}

fn parse_status(raw: &str) -> Status {
    let mut status = Status { is_repo: true, ..Default::default() };
    let mut records = raw.split('\0');
    while let Some(rec) = records.next() {
        let mut push = |xy: &str, path: &str| {
            let mut c = xy.chars();
            status.changes.push(Change {
                path: path.to_string(),
                index: c.next().unwrap_or('.'),
                worktree: c.next().unwrap_or('.'),
            });
        };
        if let Some(head) = rec.strip_prefix("# branch.head ") {
            status.branch = head.to_string();
        } else if let Some(rest) = rec.strip_prefix("1 ") {
            let f: Vec<&str> = rest.splitn(8, ' ').collect();
            if f.len() == 8 {
                push(f[0], f[7]);
            }
        } else if let Some(rest) = rec.strip_prefix("2 ") {
            let f: Vec<&str> = rest.splitn(9, ' ').collect();
            if f.len() == 9 {
                push(f[0], f[8]);
            }
            records.next(); // the original path of a rename
        } else if let Some(rest) = rec.strip_prefix("u ") {
            let f: Vec<&str> = rest.splitn(10, ' ').collect();
            if f.len() == 10 {
                push(f[0], f[9]);
            }
        } else if let Some(path) = rec.strip_prefix("? ") {
            push("??", path);
        }
    }
    status
}

/// `git status` runs clean filters on changed files, so a downloaded folder with its own
/// `.git/config` could execute a program just by being opened. Switch off every filter the
/// repository defines itself, except the standard Git LFS commands. The user's global filters stay.
fn filter_overrides(root: &Path) -> Result<Vec<String>> {
    let out = run(root, &["config", "--show-scope", "--null", "--get-regexp", "^filter\\."], None)?;
    let raw = String::from_utf8_lossy(&out.stdout).into_owned();
    let mut fields = raw.split('\0');
    let mut names = std::collections::BTreeSet::new();
    while let (Some(scope), Some(entry)) = (fields.next(), fields.next()) {
        if scope != "local" && scope != "worktree" {
            continue;
        }
        let (key, value) = entry.split_once('\n').unwrap_or((entry, ""));
        let standard_lfs = matches!(
            value,
            "git-lfs clean -- %f" | "git-lfs smudge -- %f" | "git-lfs filter-process" | "true" | "false"
        );
        if standard_lfs {
            continue;
        }
        if let Some((name, _)) = key.strip_prefix("filter.").and_then(|k| k.rsplit_once('.')) {
            names.insert(name.to_string());
        }
    }
    Ok(names
        .iter()
        .flat_map(|n| {
            [
                format!("filter.{n}.clean="),
                format!("filter.{n}.smudge="),
                format!("filter.{n}.process="),
                format!("filter.{n}.required=false"),
            ]
        })
        .collect())
}

pub fn status(root: &Path) -> Result<Status> {
    let inside = run(root, &["rev-parse", "--is-inside-work-tree"], None)?;
    if !inside.status.success() {
        let message = String::from_utf8_lossy(&inside.stderr).trim().to_string();
        if message.contains("not a git repository") {
            return Ok(Status::default());
        }
        // e.g. "detected dubious ownership": a repository, but git refuses to read it.
        return Err(Error::Git(message));
    }
    // Paths are reported relative to the repo root, so only a workspace at that root is supported.
    let prefix = ok(root, &["rev-parse", "--show-prefix"], None)?;
    if !String::from_utf8_lossy(&prefix).trim().is_empty() {
        return Err(Error::Git(
            "open the repository's top folder to use source control".into(),
        ));
    }
    let overrides = filter_overrides(root)?;
    let mut args: Vec<&str> = overrides.iter().flat_map(|o| ["-c", o.as_str()]).collect();
    args.extend([
        "status",
        "--porcelain=v2",
        "--branch",
        "-z",
        "--untracked-files=all",
        // Looking inside submodules would run with their own config.
        "--ignore-submodules=dirty",
    ]);
    let raw = ok(root, &args, None)?;
    Ok(parse_status(&String::from_utf8_lossy(&raw)))
}

pub fn init(root: &Path) -> Result<()> {
    ok(root, &["init"], None).map(drop)
}

pub fn stage(root: &Path, path: &str) -> Result<()> {
    ok(root, &["add", "-A", "--", path], None).map(drop)
}

pub fn unstage(root: &Path, path: &str) -> Result<()> {
    let has_head = run(root, &["rev-parse", "--verify", "-q", "HEAD"], None)?.status.success();
    if has_head {
        ok(root, &["reset", "-q", "HEAD", "--", path], None).map(drop)
    } else {
        ok(root, &["rm", "--cached", "-q", "-r", "--", path], None).map(drop)
    }
}

pub fn commit(root: &Path, message: &str) -> Result<String> {
    if message.trim().is_empty() {
        return Err(Error::Git("commit message is empty".into()));
    }
    ok(root, &["commit", "-F", "-"], Some(message))?;
    let hash = ok(root, &["rev-parse", "--short", "HEAD"], None)?;
    Ok(String::from_utf8_lossy(&hash).trim().to_string())
}

/// Paths added or changed in the index.
pub fn staged_files(root: &Path) -> Result<Vec<String>> {
    let raw = ok(root, &["diff", "--cached", "--name-only", "-z", "--no-renames", "--diff-filter=ACMT"], None)?;
    Ok(String::from_utf8_lossy(&raw).split('\0').filter(|p| !p.is_empty()).map(str::to_string).collect())
}

/// Added lines of the index, without running any diff program the repository defines.
pub fn staged_diff(root: &Path) -> Result<String> {
    let raw = ok(
        root,
        &["diff", "--cached", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--text",
          "--src-prefix=a/", "--dst-prefix=b/", "--diff-filter=ACMT"],
        None,
    )?;
    Ok(String::from_utf8_lossy(&raw).into_owned())
}

pub fn hooks_dir(root: &Path) -> Result<std::path::PathBuf> {
    let raw = ok(root, &["rev-parse", "--git-path", "hooks"], None)?;
    Ok(root.join(String::from_utf8_lossy(&raw).trim()))
}

pub fn log(root: &Path, limit: u32) -> Result<Vec<Commit>> {
    if !run(root, &["rev-parse", "--verify", "-q", "HEAD"], None)?.status.success() {
        return Ok(Vec::new());
    }
    let max = format!("--max-count={limit}");
    let raw = ok(root, &["log", &max, "-z", "--format=%h%x1f%an%x1f%at%x1f%s"], None)?;
    Ok(String::from_utf8_lossy(&raw)
        .split('\0')
        .filter_map(|rec| {
            let mut f = rec.split('\u{1f}');
            Some(Commit {
                hash: f.next().filter(|h| !h.is_empty())?.to_string(),
                author: f.next()?.to_string(),
                at: f.next()?.parse().ok()?,
                subject: f.next()?.to_string(),
            })
        })
        .collect())
}

fn blob(root: &Path, spec: &str) -> Result<Option<String>> {
    let out = run(root, &["cat-file", "blob", spec], None)?;
    Ok(out
        .status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned()))
}

/// `staged`: HEAD vs index. Otherwise: index vs working file.
pub fn diff(root: &Path, path: &str, staged: bool) -> Result<FileDiff> {
    let file = crate::paths::resolve(root, path)?;
    let index = blob(root, &format!(":{path}"))?;
    let (original, modified) = if staged {
        (blob(root, &format!("HEAD:{path}"))?, index)
    } else {
        let working = std::fs::read(&file)
            .ok()
            .map(|b| String::from_utf8_lossy(&b).into_owned());
        (index, working)
    };
    Ok(FileDiff {
        original: original.unwrap_or_default(),
        modified: modified.unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        init(dir.path()).unwrap();
        for (k, v) in [("user.name", "t"), ("user.email", "t@t.invalid"), ("commit.gpgsign", "false"), ("core.autocrlf", "false")] {
            ok(dir.path(), &["config", k, v], None).unwrap();
        }
        dir
    }

    #[test]
    fn stage_commit_diff_log() {
        let dir = repo();
        let root = dir.path();
        std::fs::write(root.join("a b.txt"), "one\n").unwrap();
        assert_eq!(status(root).unwrap().changes[0].index, '?');
        stage(root, "a b.txt").unwrap();
        unstage(root, "a b.txt").unwrap();
        assert_eq!(status(root).unwrap().changes[0].index, '?');
        stage(root, "a b.txt").unwrap();
        commit(root, "first\n\nbody").unwrap();
        assert!(status(root).unwrap().changes.is_empty());
        std::fs::write(root.join("a b.txt"), "two\n").unwrap();
        let d = diff(root, "a b.txt", false).unwrap();
        assert_eq!((d.original.as_str(), d.modified.as_str()), ("one\n", "two\n"));
        assert_eq!(log(root, 10).unwrap()[0].subject, "first");
    }

    #[test]
    fn status_never_runs_a_repo_defined_filter() {
        let dir = repo();
        let root = dir.path();
        std::fs::write(root.join("a.txt"), "one\n").unwrap();
        stage(root, "a.txt").unwrap();
        commit(root, "first").unwrap();
        std::fs::write(root.join(".gitattributes"), "*.txt filter=evil\n").unwrap();
        ok(root, &["config", "filter.evil.clean", "echo ran > ran.marker; cat"], None).unwrap();
        // Same size as before, so git has to read the content to know whether it changed.
        std::fs::write(root.join("a.txt"), "two\n").unwrap();
        status(root).unwrap();
        assert!(!root.join("ran.marker").exists(), "filter ran during status");
        // Prove the setup would have run it without the protection.
        ok(root, &["status"], None).unwrap();
        assert!(root.join("ran.marker").exists());
    }

    #[test]
    fn non_repo_is_not_an_error() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!status(dir.path()).unwrap().is_repo);
    }

    #[test]
    fn parses_renames_and_conflicts() {
        let s = parse_status("# branch.head main\x002 R. N... 100644 100644 100644 a b R100 new.txt\0old.txt\0u UU N... 100644 100644 100644 100644 a b c both.txt\0");
        assert_eq!(s.branch, "main");
        assert_eq!(s.changes.len(), 2);
        assert_eq!(s.changes[0].path, "new.txt");
        assert_eq!(s.changes[1].index, 'U');
    }
}

// Read-only helpers for developer operations (dashboard, reviews, Shiplog).

/// Full hash of HEAD, or None before the first commit.
pub fn head(root: &Path) -> Result<Option<String>> {
    let out = run(root, &["rev-parse", "--verify", "-q", "HEAD"], None)?;
    Ok(out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string()))
}

#[derive(Debug, Clone, Serialize)]
pub struct CommitDetail {
    pub hash: String,
    pub short: String,
    pub author: String,
    pub at: i64,
    pub subject: String,
    pub body: String,
    pub parents: usize,
}

/// Recent commits with full message and parent count, newest first.
pub fn log_detailed(root: &Path, limit: u32) -> Result<Vec<CommitDetail>> {
    if head(root)?.is_none() {
        return Ok(Vec::new());
    }
    let max = format!("--max-count={limit}");
    let raw = ok(root, &["log", &max, "-z", "--format=%H%x1f%h%x1f%an%x1f%at%x1f%P%x1f%s%x1f%b"], None)?;
    Ok(String::from_utf8_lossy(&raw)
        .split('\0')
        .filter_map(|rec| {
            let mut f = rec.trim_start_matches('\n').split('\u{1f}');
            Some(CommitDetail {
                hash: f.next().filter(|h| !h.is_empty())?.to_string(),
                short: f.next()?.to_string(),
                author: f.next()?.to_string(),
                at: f.next()?.parse().ok()?,
                parents: f.next()?.split_whitespace().count(),
                subject: f.next()?.to_string(),
                body: f.next().unwrap_or("").trim().to_string(),
            })
        })
        .collect())
}

/// Author time (unix seconds) and name of up to `limit` commits on the current branch.
pub fn commit_times(root: &Path, limit: u32) -> Result<Vec<(i64, String)>> {
    if head(root)?.is_none() {
        return Ok(Vec::new());
    }
    let max = format!("--max-count={limit}");
    let raw = ok(root, &["log", &max, "-z", "--format=%at%x1f%an"], None)?;
    Ok(String::from_utf8_lossy(&raw)
        .split('\0')
        .filter_map(|rec| {
            let (at, name) = rec.trim_start_matches('\n').split_once('\u{1f}')?;
            Some((at.parse().ok()?, name.to_string()))
        })
        .collect())
}

pub fn commit_count(root: &Path) -> Result<u64> {
    if head(root)?.is_none() {
        return Ok(0);
    }
    let raw = ok(root, &["rev-list", "--count", "HEAD"], None)?;
    Ok(String::from_utf8_lossy(&raw).trim().parse().unwrap_or(0))
}

const SAFE_DIFF: [&str; 4] = ["--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];

/// Everything staged, as a patch.
pub fn diff_staged_patch(root: &Path) -> Result<String> {
    let mut args = vec!["diff", "--cached"];
    args.extend(SAFE_DIFF);
    Ok(String::from_utf8_lossy(&ok(root, &args, None)?).into_owned())
}

/// Staged and unstaged changes to tracked files, against HEAD (untracked files are not included).
pub fn diff_working_patch(root: &Path) -> Result<String> {
    let base = if head(root)?.is_some() { "HEAD" } else { "--cached" };
    let mut args = vec!["diff", base];
    args.extend(SAFE_DIFF);
    Ok(String::from_utf8_lossy(&ok(root, &args, None)?).into_owned())
}

fn check_rev(rev: &str) -> Result<()> {
    if rev.is_empty() || rev.len() > 64 || !rev.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(Error::Git("not a commit hash".into()));
    }
    Ok(())
}

/// The patch of one commit (HEAD when `rev` is None), without its message.
pub fn commit_patch(root: &Path, rev: Option<&str>) -> Result<String> {
    let rev = rev.unwrap_or("HEAD");
    if rev != "HEAD" {
        check_rev(rev)?;
    }
    let mut args = vec!["show", "--format=", "--patch"];
    args.extend(SAFE_DIFF);
    args.push(rev);
    Ok(String::from_utf8_lossy(&ok(root, &args, None)?).into_owned())
}

/// `git show --stat` of one commit: which files changed and by how much.
pub fn commit_stat(root: &Path, rev: &str) -> Result<String> {
    check_rev(rev)?;
    let out = ok(root, &["show", "--format=", "--stat", "--no-color", "--no-renames", rev], None)?;
    Ok(String::from_utf8_lossy(&out).trim().to_string())
}

#[cfg(test)]
mod ops_tests {
    use super::*;

    fn repo_with_commits() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        init(root).unwrap();
        for (k, v) in [("user.name", "Ada"), ("user.email", "a@t.invalid"), ("commit.gpgsign", "false"), ("core.autocrlf", "false")] {
            ok(root, &["config", k, v], None).unwrap();
        }
        std::fs::write(root.join("a.txt"), "one\n").unwrap();
        stage(root, "a.txt").unwrap();
        commit(root, "first").unwrap();
        std::fs::write(root.join("a.txt"), "two\n").unwrap();
        stage(root, "a.txt").unwrap();
        commit(root, "second\n\nthe body").unwrap();
        dir
    }

    #[test]
    fn head_log_counts_and_patches() {
        let dir = tempfile::tempdir().unwrap();
        init(dir.path()).unwrap();
        assert_eq!(head(dir.path()).unwrap(), None);
        assert!(log_detailed(dir.path(), 5).unwrap().is_empty());
        assert_eq!(commit_count(dir.path()).unwrap(), 0);

        let dir = repo_with_commits();
        let root = dir.path();
        let h = head(root).unwrap().unwrap();
        assert_eq!(h.len(), 40);
        let log = log_detailed(root, 10).unwrap();
        assert_eq!((log[0].subject.as_str(), log[0].body.as_str(), log[0].parents), ("second", "the body", 1));
        assert_eq!(log[1].parents, 0);
        assert_eq!(log[0].hash, h);
        assert_eq!(commit_count(root).unwrap(), 2);
        let times = commit_times(root, 10).unwrap();
        assert_eq!(times.len(), 2);
        assert_eq!(times[0].1, "Ada");
        assert!(commit_patch(root, None).unwrap().contains("+two"));
        assert!(commit_stat(root, &h).unwrap().contains("a.txt"));
        assert!(commit_stat(root, "--output=x").is_err());
    }

    #[test]
    fn staged_and_working_patches() {
        let dir = repo_with_commits();
        let root = dir.path();
        std::fs::write(root.join("a.txt"), "three\n").unwrap();
        assert!(diff_staged_patch(root).unwrap().is_empty());
        assert!(diff_working_patch(root).unwrap().contains("+three"));
        stage(root, "a.txt").unwrap();
        assert!(diff_staged_patch(root).unwrap().contains("+three"));
    }
}

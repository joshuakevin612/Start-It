//! Dashboard data. Everything here is read from git, the filesystem or the app's own tables;
//! when there is nothing to show the numbers are zero or absent, never invented.
use ignore::WalkBuilder;
use serde::Serialize;
use startit_core::db::{now_ms, Db};
use startit_core::{git, Result};
use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::path::Path;

use crate::DAY_MS;

const MAX_FILES: usize = 20_000;
const MAX_FILE_BYTES: u64 = 1 << 20;
const GIT_LIMIT: u32 = 100_000;

#[derive(Debug, Serialize, PartialEq)]
pub struct Day {
    /// Local calendar day, YYYY-MM-DD.
    pub day: String,
    pub count: i64,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Named {
    pub name: String,
    pub count: i64,
}

#[derive(Debug, Serialize)]
pub struct LastCommit {
    pub hash: String,
    pub subject: String,
    pub author: String,
    pub at: i64,
}

#[derive(Debug, Serialize)]
pub struct GitActivity {
    pub is_repo: bool,
    pub total_commits: u64,
    /// Days with at least one commit in the last 365 days (current branch).
    pub days: Vec<Day>,
    pub commits_last_year: i64,
    pub current_streak: i64,
    pub longest_streak: i64,
    pub authors: Vec<Named>,
    pub last_commit: Option<LastCommit>,
    /// The history was longer than what was read.
    pub history_capped: bool,
}

#[derive(Debug, Serialize)]
pub struct ExtStat {
    pub ext: String,
    pub files: i64,
    pub lines: i64,
}

#[derive(Debug, Serialize)]
pub struct CodeStats {
    pub files: i64,
    pub lines: i64,
    pub by_ext: Vec<ExtStat>,
    pub binary_skipped: i64,
    pub large_skipped: i64,
    /// Stopped after the file limit, so the totals are lower bounds.
    pub capped: bool,
}

#[derive(Debug, Serialize)]
pub struct ModelUsage {
    pub calls: i64,
    pub errors: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    /// Sum over calls whose provider had prices set and reported tokens; an estimate.
    pub cost_estimate: Option<f64>,
    pub priced_calls: i64,
    pub by_model: Vec<Named>,
}

#[derive(Debug, Serialize)]
pub struct TestStats {
    pub runs: i64,
    pub passed: i64,
    pub pass_rate: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct Dashboard {
    pub root: String,
    pub branch: String,
    pub git: GitActivity,
    pub code: CodeStats,
    pub tasks: Vec<Named>,
    pub agent_days: Vec<Day>,
    pub agent_actions: Vec<Named>,
    pub agent_total: i64,
    pub models: ModelUsage,
    pub deployments: Vec<Named>,
    pub tests: TestStats,
}

/// Days since 1970-01-01 of the local calendar day containing `secs`.
pub fn day_index(secs: i64, tz_minutes: i64) -> i64 {
    (secs + tz_minutes * 60).div_euclid(86_400)
}

/// Civil date of a day index (proleptic Gregorian), formatted YYYY-MM-DD.
pub fn day_label(index: i64) -> String {
    let z = index + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/// (current, longest) runs of consecutive days. The current run may end yesterday:
/// a day that has not finished yet does not break it.
pub fn streaks(days: &BTreeSet<i64>, today: i64) -> (i64, i64) {
    let (mut longest, mut run, mut prev) = (0, 0, None::<i64>);
    for &d in days {
        run = if prev == Some(d - 1) { run + 1 } else { 1 };
        longest = longest.max(run);
        prev = Some(d);
    }
    let mut cursor = if days.contains(&today) { today } else { today - 1 };
    let mut current = 0;
    while days.contains(&cursor) {
        current += 1;
        cursor -= 1;
    }
    (current, longest)
}

fn top(map: BTreeMap<String, i64>, n: usize) -> Vec<Named> {
    let mut list: Vec<Named> = map.into_iter().map(|(name, count)| Named { name, count }).collect();
    list.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
    list.truncate(n);
    list
}

fn day_counts(times: impl Iterator<Item = i64>, tz: i64) -> Vec<Day> {
    let mut by_day: BTreeMap<i64, i64> = BTreeMap::new();
    for t in times {
        *by_day.entry(day_index(t, tz)).or_default() += 1;
    }
    by_day.into_iter().map(|(d, count)| Day { day: day_label(d), count }).collect()
}

pub fn git_activity(root: &Path, now_secs: i64, tz: i64) -> Result<GitActivity> {
    let times = git::commit_times(root, GIT_LIMIT)?;
    let today = day_index(now_secs, tz);
    let from = today - 364;
    let in_year: Vec<&(i64, String)> = times.iter().filter(|(t, _)| day_index(*t, tz) >= from).collect();
    let all_days: BTreeSet<i64> = times.iter().map(|(t, _)| day_index(*t, tz)).collect();
    let (current_streak, longest_streak) = streaks(&all_days, today);
    let mut authors = BTreeMap::new();
    for (_, name) in &in_year {
        *authors.entry(name.clone()).or_default() += 1;
    }
    let last_commit = git::log(root, 1)?
        .into_iter()
        .next()
        .map(|c| LastCommit { hash: c.hash, subject: c.subject, author: c.author, at: c.at });
    Ok(GitActivity {
        is_repo: true,
        total_commits: git::commit_count(root)?,
        days: day_counts(in_year.iter().map(|(t, _)| *t), tz),
        commits_last_year: in_year.len() as i64,
        current_streak,
        longest_streak,
        authors: top(authors, 10),
        last_commit,
        history_capped: times.len() as u32 >= GIT_LIMIT,
    })
}

fn is_binary(head: &[u8]) -> bool {
    head.contains(&0)
}

fn count_lines(bytes: &[u8]) -> i64 {
    let newlines = bytes.iter().filter(|b| **b == b'\n').count() as i64;
    newlines + i64::from(!bytes.is_empty() && bytes.last() != Some(&b'\n'))
}

/// Lines per extension for the files git would track (respects .gitignore).
pub fn code_stats(root: &Path) -> CodeStats {
    code_stats_limited(root, MAX_FILES)
}

fn code_stats_limited(root: &Path, max_files: usize) -> CodeStats {
    let mut stats = CodeStats { files: 0, lines: 0, by_ext: Vec::new(), binary_skipped: 0, large_skipped: 0, capped: false };
    let mut by_ext: BTreeMap<String, (i64, i64)> = BTreeMap::new();
    let walk = WalkBuilder::new(root).require_git(false).follow_links(false).build();
    for entry in walk.flatten() {
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        if stats.files as usize >= max_files {
            stats.capped = true;
            break;
        }
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() > MAX_FILE_BYTES {
            stats.large_skipped += 1;
            continue;
        }
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        if std::fs::File::open(path).and_then(|mut f| f.read_to_end(&mut bytes)).is_err() {
            continue;
        }
        if is_binary(&bytes[..bytes.len().min(8192)]) {
            stats.binary_skipped += 1;
            continue;
        }
        let ext = path
            .extension()
            .map(|e| format!(".{}", e.to_string_lossy().to_lowercase()))
            .unwrap_or_else(|| "(no extension)".into());
        let lines = count_lines(&bytes);
        let slot = by_ext.entry(ext).or_default();
        slot.0 += 1;
        slot.1 += lines;
        stats.files += 1;
        stats.lines += lines;
    }
    stats.by_ext = by_ext.into_iter().map(|(ext, (files, lines))| ExtStat { ext, files, lines }).collect();
    stats.by_ext.sort_by(|a, b| b.lines.cmp(&a.lines).then_with(|| a.ext.cmp(&b.ext)));
    stats.by_ext.truncate(12);
    stats
}

fn named(db: &Db, sql: &str, args: impl rusqlite::Params) -> Result<Vec<Named>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(args, |r| Ok(Named { name: r.get(0)?, count: r.get(1)? }))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn agent_activity(db: &Db, since: i64, tz: i64) -> Result<(Vec<Day>, Vec<Named>, i64)> {
    let conn = db.conn();
    let mut stmt = conn.prepare("SELECT at,action FROM audit_events WHERE actor LIKE 'agent:%' AND at>=?1")?;
    let rows: Vec<(i64, String)> =
        stmt.query_map([since], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    let mut actions = BTreeMap::new();
    for (_, a) in &rows {
        *actions.entry(a.clone()).or_default() += 1;
    }
    Ok((day_counts(rows.iter().map(|(at, _)| at / 1000), tz), top(actions, 8), rows.len() as i64))
}

fn model_usage(db: &Db, since: i64) -> Result<ModelUsage> {
    let conn = db.conn();
    let (calls, errors, input, output, cost, priced): (i64, i64, i64, i64, Option<f64>, i64) = conn.query_row(
        "SELECT count(*), count(error), coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                sum(cost_estimate), count(cost_estimate) FROM model_calls WHERE at>=?1",
        [since],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
    )?;
    drop(conn);
    Ok(ModelUsage {
        calls,
        errors,
        input_tokens: input,
        output_tokens: output,
        cost_estimate: cost,
        priced_calls: priced,
        by_model: named(db, "SELECT model, count(*) FROM model_calls WHERE at>=?1 GROUP BY model ORDER BY 2 DESC LIMIT 6", [since])?,
    })
}

fn test_stats(db: &Db, workspace_id: &str, since: i64) -> Result<TestStats> {
    let (runs, passed): (i64, i64) = db.conn().query_row(
        "SELECT count(*), coalesce(sum(passed),0) FROM test_runs WHERE workspace_id=?1 AND at>=?2",
        rusqlite::params![workspace_id, since],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(TestStats { runs, passed, pass_rate: (runs > 0).then(|| passed as f64 / runs as f64) })
}

/// `tz_minutes` is the user's offset east of UTC, so days are the user's own days.
pub fn collect(db: &Db, workspace_id: &str, root: &Path, tz_minutes: i64) -> Result<Dashboard> {
    let now = now_ms();
    let since = now - 30 * DAY_MS;
    let status = git::status(root)?;
    let git = if status.is_repo {
        git_activity(root, now / 1000, tz_minutes)?
    } else {
        GitActivity {
            is_repo: false,
            total_commits: 0,
            days: vec![],
            commits_last_year: 0,
            current_streak: 0,
            longest_streak: 0,
            authors: vec![],
            last_commit: None,
            history_capped: false,
        }
    };
    let (agent_days, agent_actions, agent_total) = agent_activity(db, since, tz_minutes)?;
    Ok(Dashboard {
        root: root.to_string_lossy().into_owned(),
        branch: status.branch,
        git,
        code: code_stats(root),
        tasks: named(db, "SELECT status, count(*) FROM tasks WHERE workspace_id=?1 GROUP BY status", [workspace_id])?,
        agent_days,
        agent_actions,
        agent_total,
        models: model_usage(db, since)?,
        deployments: named(db, "SELECT state, count(*) FROM deployments WHERE created_at>=?1 GROUP BY state ORDER BY 2 DESC", [since])?,
        tests: test_stats(db, workspace_id, since)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use startit_core::audit;
    use startit_core::gate::Actor;
    use std::process::Command;

    #[test]
    fn day_math() {
        assert_eq!(day_label(0), "1970-01-01");
        assert_eq!(day_label(19_723), "2024-01-01");
        assert_eq!(day_label(-1), "1969-12-31");
        // 23:30 UTC on Jan 1 is already Jan 2 at +60 minutes, still Jan 1 at -300.
        let t = 19_723 * 86_400 + 23 * 3600 + 1800;
        assert_eq!(day_label(day_index(t, 60)), "2024-01-02");
        assert_eq!(day_label(day_index(t, -300)), "2024-01-01");
        assert_eq!(day_label(day_index(t - 86_400 * 2 + 3600 * 10, -600)), "2023-12-30");
    }

    #[test]
    fn streak_rules() {
        let set = |v: &[i64]| v.iter().copied().collect::<BTreeSet<_>>();
        assert_eq!(streaks(&set(&[]), 10), (0, 0));
        assert_eq!(streaks(&set(&[8, 9, 10]), 10), (3, 3));
        assert_eq!(streaks(&set(&[1, 2, 3, 4, 8, 9]), 10), (2, 4), "yesterday still counts");
        assert_eq!(streaks(&set(&[1, 2, 3, 4, 7]), 10), (0, 4), "a missed day ends it");
        assert_eq!(streaks(&set(&[10]), 10), (1, 1));
    }

    fn commit_at(root: &Path, file: &str, when: &str, author: &str) {
        std::fs::write(root.join(file), when).unwrap();
        let git = |args: &[&str]| {
            let out = Command::new("git")
                .current_dir(root)
                .args(args)
                .env("GIT_AUTHOR_DATE", when)
                .env("GIT_COMMITTER_DATE", when)
                .env("GIT_AUTHOR_NAME", author)
                .env("GIT_AUTHOR_EMAIL", "a@t.invalid")
                .env("GIT_COMMITTER_NAME", author)
                .env("GIT_COMMITTER_EMAIL", "a@t.invalid")
                .output()
                .unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        };
        git(&["add", "-A"]);
        git(&["-c", "commit.gpgsign=false", "commit", "-m", file]);
    }

    #[test]
    fn git_activity_buckets_by_local_day() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git::init(root).unwrap();
        // The first two commits are on different days in UTC but the same day at UTC-5.
        commit_at(root, "a", "2024-03-10T23:30:00+00:00", "Ada");
        commit_at(root, "b", "2024-03-11T00:10:00+00:00", "Ada");
        commit_at(root, "c", "2024-03-12T09:00:00+00:00", "Bob");
        let now = 1_710_244_800; // 2024-03-12T12:00:00Z
        let utc = git_activity(root, now, 0).unwrap();
        assert_eq!(utc.total_commits, 3);
        assert_eq!(utc.days.iter().map(|d| (d.day.as_str(), d.count)).collect::<Vec<_>>(), [("2024-03-10", 1), ("2024-03-11", 1), ("2024-03-12", 1)]);
        assert_eq!((utc.current_streak, utc.longest_streak), (3, 3));
        let west = git_activity(root, now, -300).unwrap();
        assert_eq!(west.days.iter().map(|d| (d.day.as_str(), d.count)).collect::<Vec<_>>(), [("2024-03-10", 2), ("2024-03-12", 1)]);
        assert_eq!((west.current_streak, west.longest_streak), (1, 1));
        assert_eq!(utc.authors[0], Named { name: "Ada".into(), count: 2 });
        assert_eq!(utc.last_commit.unwrap().subject, "c");
    }

    #[test]
    fn code_stats_skip_binary_ignored_and_say_when_capped() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join(".gitignore"), "skipme/\n").unwrap();
        std::fs::create_dir_all(root.join("skipme")).unwrap();
        std::fs::write(root.join("skipme/x.rs"), "a\nb\nc\n").unwrap();
        std::fs::write(root.join("a.rs"), "fn a() {}\nfn b() {}").unwrap();
        std::fs::write(root.join("b.RS"), "x\n").unwrap();
        std::fs::write(root.join("README"), "hi\n").unwrap();
        std::fs::write(root.join("img.bin"), [0u8, 1, 2, 3]).unwrap();
        std::fs::write(root.join("big.txt"), vec![b'a'; (MAX_FILE_BYTES + 1) as usize]).unwrap();
        let s = code_stats(root);
        assert_eq!((s.files, s.lines, s.binary_skipped, s.large_skipped, s.capped), (3, 4, 1, 1, false));
        let capped = code_stats_limited(root, 2);
        assert!(capped.capped && capped.files == 2);
        let rs = s.by_ext.iter().find(|e| e.ext == ".rs").unwrap();
        assert_eq!((rs.files, rs.lines), (2, 3));
        assert!(s.by_ext.iter().any(|e| e.ext == "(no extension)"));
    }

    #[test]
    fn empty_state_reports_zero_not_invented_numbers() {
        let db = Db::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let d = collect(&db, "w", dir.path(), 0).unwrap();
        assert!(!d.git.is_repo && d.git.days.is_empty() && d.git.last_commit.is_none());
        assert_eq!((d.models.calls, d.models.cost_estimate), (0, None));
        assert_eq!(d.tests.pass_rate, None);
        assert!(d.tasks.is_empty() && d.deployments.is_empty() && d.agent_days.is_empty());
        assert_eq!(d.code.files, 0);
    }

    #[test]
    fn app_tables_are_summarised() {
        let db = Db::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let now = now_ms();
        audit::record(&db, &Actor::Agent("maker-1".into()), "task.start", "#1", "ok").unwrap();
        audit::record(&db, &Actor::Agent("maker-1".into()), "task.start", "#2", "ok").unwrap();
        audit::record(&db, &Actor::User, "file.write", "x", "ok").unwrap();
        {
            let c = db.conn();
            c.execute("INSERT INTO model_calls(at,provider_id,model,latency_ms,input_tokens,output_tokens,cost_estimate,error) VALUES(?1,'p','m1',5,100,50,0.5,NULL)", [now]).unwrap();
            c.execute("INSERT INTO model_calls(at,provider_id,model,latency_ms,input_tokens,output_tokens,cost_estimate,error) VALUES(?1,'p','m1',5,NULL,NULL,NULL,'boom')", [now]).unwrap();
            c.execute("INSERT INTO model_calls(at,provider_id,model,latency_ms,input_tokens,output_tokens,cost_estimate,error) VALUES(?1,'p','m1',5,1,1,NULL,NULL)", [now - 40 * DAY_MS]).unwrap();
            c.execute("INSERT INTO test_runs(workspace_id,at,trigger,command,head,exit_code,passed,duration_ms,output) VALUES('w',?1,'manual','c','h',0,1,5,''),('w',?1,'manual','c','h',1,0,5,'')", [now]).unwrap();
            c.execute("INSERT INTO deployments(id,project_id,project_name,url,state,target,created_at,source,workspace_id,venture_id,checked_at) VALUES('d1','p','n',NULL,'READY','production',?1,'vercel',NULL,NULL,?1)", [now]).unwrap();
        }
        let d = collect(&db, "w", dir.path(), 0).unwrap();
        assert_eq!((d.agent_total, d.agent_actions[0].name.as_str(), d.agent_actions[0].count), (2, "task.start", 2));
        assert_eq!(d.agent_days.iter().map(|x| x.count).sum::<i64>(), 2);
        assert_eq!((d.models.calls, d.models.errors, d.models.input_tokens, d.models.priced_calls), (2, 1, 100, 1));
        assert_eq!(d.models.cost_estimate, Some(0.5));
        assert_eq!((d.tests.runs, d.tests.passed, d.tests.pass_rate), (2, 1, Some(0.5)));
        assert_eq!(d.deployments, [Named { name: "READY".into(), count: 1 }]);
    }
}

//! Gatekeeper: finds credentials in staged changes before they can be committed.
//! The same rules redact text that agents publish to Relay or the audit log.
use crate::Result;
use regex::Regex;
use serde::Serialize;
use std::path::Path;
use std::sync::LazyLock;

/// Put this in a comment on a line that is a known false positive.
pub const ALLOW_MARKER: &str = "gatekeeper:allow";

const GENERIC: &str = "hard-coded secret";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Finding {
    pub path: String,
    /// 1-based line in the staged file; 0 when the file itself is the problem.
    pub line: u32,
    pub rule: String,
    /// Enough to find it, never the whole secret.
    pub preview: String,
}

static RULES: LazyLock<Vec<(&'static str, Regex)>> = LazyLock::new(|| {
    [
        ("private key", r"-----BEGIN (?:[A-Z]+ )?PRIVATE KEY(?: BLOCK)?-----"),
        ("AWS access key", r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
        ("GitHub token", r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})"),
        ("Anthropic API key", r"\bsk-ant-[A-Za-z0-9_-]{20,}"),
        ("OpenAI API key", r"\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}"),
        ("Google API key", r"\bAIza[0-9A-Za-z_-]{35}"),
        ("Slack token", r"\bxox[abprs]-[A-Za-z0-9-]{10,}"),
        ("Stripe secret key", r"\b[sr]k_live_[0-9A-Za-z]{16,}"),
        ("JSON web token", r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"),
        ("password in a URL", r"\b[a-z][a-z0-9+.-]*://[^\s/:@'\x22]+:[^\s/@'\x22$<{]{4,}@"),
        (
            GENERIC,
            r#"(?i)(?:api[_-]?key|secret|token|passwd|password|client[_-]?secret|access[_-]?key)[A-Za-z0-9_]*["']?\s*(?:=|:|:=|=>)\s*["']([^"'\s]{12,})["']"#,
        ),
    ]
    .into_iter()
    .map(|(name, pattern)| (name, Regex::new(pattern).expect("valid rule")))
    .collect()
});

fn is_placeholder(value: &str) -> bool {
    let v = value.to_ascii_lowercase();
    ["example", "changeme", "your_", "your-", "<", "${", "{{", "xxxx", "****", "dummy", "placeholder", "process.env", "redacted"]
        .iter()
        .any(|p| v.contains(p))
}

fn preview(secret: &str) -> String {
    let head: String = secret.chars().take(6).collect();
    format!("{head}… ({} characters)", secret.chars().count())
}

/// Every rule that matches this line, with the matched secret.
fn matches(line: &str) -> Vec<(&'static str, std::ops::Range<usize>)> {
    let mut found: Vec<(&'static str, std::ops::Range<usize>)> = Vec::new();
    for (name, rule) in RULES.iter() {
        for caps in rule.captures_iter(line) {
            let hit = caps.get(1).unwrap_or_else(|| caps.get(0).expect("whole match"));
            if *name == GENERIC && is_placeholder(hit.as_str()) {
                continue;
            }
            let range = hit.range();
            // A specific rule already covering this text wins over a broader one.
            if found.iter().any(|(_, r)| r.start < range.end && range.start < r.end) {
                continue;
            }
            found.push((name, range));
        }
    }
    found
}

/// Replace anything that looks like a credential before text is stored or shared.
pub fn redact(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_key = false;
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            out.push('\n');
        }
        // A private key body has no recognisable shape of its own.
        if in_key {
            in_key = !line.contains("-----END");
            out.push_str("[redacted]");
            continue;
        }
        let mut hits = matches(line);
        if hits.iter().any(|(n, _)| *n == "private key") {
            in_key = !line.contains("-----END");
            out.push_str("[redacted]");
            continue;
        }
        hits.sort_by_key(|(_, r)| r.start);
        let mut at = 0;
        for (_, r) in hits {
            out.push_str(&line[at..r.start]);
            out.push_str("[redacted]");
            at = r.end;
        }
        out.push_str(&line[at..]);
    }
    out
}

fn sensitive_file(path: &str) -> Option<&'static str> {
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    if [".example", ".sample", ".template", ".pub"].iter().any(|s| name.ends_with(s)) {
        return None;
    }
    if name == ".env" || name.starts_with(".env.") {
        return Some("environment file");
    }
    if [".pem", ".pfx", ".p12", ".keystore"].iter().any(|s| name.ends_with(s))
        || ["id_rsa", "id_ed25519", "id_ecdsa", "credentials.json"].contains(&name.as_str())
    {
        return Some("credential file");
    }
    None
}

/// Scan a zero-context unified diff: only lines being added are reported.
pub fn scan_diff(diff: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    let mut path = String::new();
    let mut line_no = 0u32;
    let mut in_hunk = false;
    for line in diff.lines() {
        if line.starts_with("diff --git ") {
            in_hunk = false;
        } else if !in_hunk && line.starts_with("+++ ") {
            path = line[4..].trim_end_matches('\t').strip_prefix("b/").unwrap_or("").to_string();
        } else if let Some(rest) = line.strip_prefix("@@ ") {
            // @@ -a,b +c,d @@
            line_no = rest
                .split_whitespace()
                .find_map(|t| t.strip_prefix('+'))
                .and_then(|t| t.split(',').next())
                .and_then(|n| n.parse().ok())
                .unwrap_or(0);
            in_hunk = true;
        } else if in_hunk {
            if let Some(added) = line.strip_prefix('+') {
                if !added.contains(ALLOW_MARKER) {
                    for (rule, range) in matches(added) {
                        findings.push(Finding {
                            path: path.clone(),
                            line: line_no,
                            rule: rule.to_string(),
                            preview: preview(&added[range]),
                        });
                    }
                }
                line_no += 1;
            }
        }
    }
    findings
}

/// Everything wrong with what is currently staged in `root`.
pub fn scan_staged(root: &Path) -> Result<Vec<Finding>> {
    let mut findings: Vec<Finding> = crate::git::staged_files(root)?
        .into_iter()
        .filter_map(|path| {
            sensitive_file(&path).map(|rule| Finding {
                preview: "the whole file".into(),
                line: 0,
                rule: rule.into(),
                path,
            })
        })
        .collect();
    findings.extend(scan_diff(&crate::git::staged_diff(root)?));
    Ok(findings)
}

/// One line per finding, for error messages and the hook.
pub fn describe(findings: &[Finding]) -> String {
    findings
        .iter()
        .map(|f| {
            let at = if f.line > 0 { format!(":{}", f.line) } else { String::new() };
            format!("{}{at}: {} {}", f.path, f.rule, f.preview)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    // Built at run time so this file does not trip the scanner itself.
    fn fake_aws() -> String {
        format!("AKIA{}", "ABCDEFGHIJKLMNOP")
    }

    #[test]
    fn reports_file_and_line_of_added_secrets_only() {
        let diff = format!(
            "diff --git a/src/a.rs b/src/a.rs\n--- a/src/a.rs\n+++ b/src/a.rs\n@@ -3 +7,3 @@\n-old = \"{k}\"\n+fine\n+key = \"{k}\"\n+skip = \"{k}\" // {ALLOW_MARKER}\n",
            k = fake_aws()
        );
        let found = scan_diff(&diff);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!((found[0].path.as_str(), found[0].line), ("src/a.rs", 8));
        assert!(!found[0].preview.contains(&fake_aws()));
    }

    #[test]
    fn generic_rule_skips_placeholders() {
        let hit = |s: &str| !matches(s).is_empty();
        let name = "password";
        assert!(hit(&format!("{name} = \"hunter2hunter2\"")));
        assert!(!hit(&format!("{name} = \"your_password_here\"")));
        assert!(!hit(&format!("{name} = process.env.PASSWORD")));
    }

    #[test]
    fn redacts_secrets_and_key_bodies() {
        let text = format!("use {} now", fake_aws());
        assert_eq!(redact(&text), "use [redacted] now");
        let key = format!("-----BEGIN {k}-----\nMIIEvQ\n-----END {k}-----\nafter", k = "PRIVATE KEY");
        assert_eq!(redact(&key), "[redacted]\n[redacted]\n[redacted]\nafter");
    }

    #[test]
    fn names_sensitive_files() {
        assert!(sensitive_file("config/.env.local").is_some());
        assert!(sensitive_file("certs/server.pem").is_some());
        assert!(sensitive_file(".env.example").is_none());
        assert!(sensitive_file("src/env.rs").is_none());
    }
}

//! Bays: how an agent CLI is launched in a terminal and how it receives its first prompt.
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// Environment variable carrying the prompt, so it is never pasted into a command line.
pub const PROMPT_VAR: &str = "STARTIT_PROMPT";

pub const QUIET: Duration = Duration::from_secs(3);
pub const READY_TIMEOUT: Duration = Duration::from_secs(90);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentSpec {
    /// The command line to run, e.g. "claude" or "codex --full-auto".
    pub command: String,
    /// How the CLI accepts a first prompt: `Some("")` as an argument, `Some("--prompt")`
    /// behind that flag, `None` if it must be typed once the CLI is ready.
    pub prompt_flag: Option<String>,
    /// Optional text the CLI prints when it is ready for typed input.
    #[serde(default)]
    pub ready_text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Solo,
    Lead,
    Maker,
    Critic,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Solo => "solo",
            Role::Lead => "lead",
            Role::Maker => "maker",
            Role::Critic => "critic",
        }
    }
}

/// One line without double quotes: shells and `.cmd` shims mangle both.
pub fn single_line(prompt: &str) -> String {
    let line = prompt.split_whitespace().collect::<Vec<_>>().join(" ").replace('"', "'");
    // A trailing backslash would escape the closing quote the shell adds.
    line.trim_end_matches('\\').to_string()
}

/// npm CLIs are `.cmd` shims, so an argument is parsed again by cmd.exe: these characters
/// would run commands or expand variables, and long lines are cut off.
pub fn safe_as_argument(prompt: &str) -> bool {
    prompt.len() <= 6_000 && !prompt.contains(['&', '|', '<', '>', '^', '%', '!'])
}

/// The line the shell runs. `with_prompt` appends the prompt from the environment.
pub fn launch_line(spec: &AgentSpec, with_prompt: bool) -> String {
    let command = spec.command.trim();
    match (&spec.prompt_flag, with_prompt) {
        (Some(flag), true) => {
            let var = if cfg!(windows) {
                format!("$env:{PROMPT_VAR}")
            } else {
                format!("\"${PROMPT_VAR}\"")
            };
            [command, flag.trim(), &var]
                .into_iter()
                .filter(|part| !part.is_empty())
                .collect::<Vec<_>>()
                .join(" ")
        }
        _ => command.to_string(),
    }
}

/// Whether a freshly started CLI can be typed into. With `ready_text` set, only that counts.
pub fn is_ready(output: &str, idle: Duration, ready_text: &str) -> bool {
    // Typing into a trust or login question would answer it for the user.
    let lower = output.to_ascii_lowercase();
    let asking = ["trust this", "do you trust", "log in", "sign in", "password", "(y/n)", "[y/n]"];
    if output.is_empty() || asking.iter().any(|q| lower.contains(q)) {
        return false;
    }
    if ready_text.trim().is_empty() {
        idle >= QUIET
    } else {
        output.contains(ready_text.trim()) && idle >= Duration::from_millis(500)
    }
}

/// The bytes that submit `prompt` to a running CLI.
pub fn keystrokes(prompt: &str, output: &str) -> Vec<u8> {
    // Bracketed paste only if the program asked for it, else the markers show up as text.
    if output.contains("\x1b[?2004h") {
        format!("\x1b[200~{prompt}\x1b[201~").into_bytes()
    } else {
        single_line(prompt).into_bytes()
    }
}

pub fn role_prompt(role: Role, name: &str, makers: &[String], goal: &str) -> String {
    let common = format!(
        "You are {name}, part of a StartIt Squad working in this folder. Coordinate only through the startit-cli command \
         (run 'startit-cli help' first). Read messages with 'startit-cli relay inbox'. Ask with \
         'startit-cli approve request' before anything destructive, and never bypass git hooks."
    );
    let job = match role {
        Role::Lead => format!(
            "You are the Lead. Inspect the codebase, write a short plan, and split the goal into independent tasks \
             with 'startit-cli task add', each with --to one of [{}] and --paths listing the files it may edit, so no \
             two Makers share files. Do not edit files yourself. Goal: {goal}",
            makers.join(", ")
        ),
        Role::Maker => "You are a Maker. Repeat: run 'startit-cli task next --wait'; then 'startit-cli task start ID'; \
             edit only the files of that task (claim others with 'startit-cli claim' first); run the tests; then \
             'startit-cli task done ID summary'. The app runs the tests itself and sends the task back if they fail."
            .to_string(),
        Role::Critic => "You are the Critic. Repeat: run 'startit-cli task next --wait'; review that task's changes \
             for bugs, security problems and missed requirements without editing files; then \
             'startit-cli task approve ID notes' or 'startit-cli task reject ID what-to-change'."
            .to_string(),
        Role::Solo => goal.to_string(),
    };
    single_line(&format!("{common} {job}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(command: &str, flag: Option<&str>) -> AgentSpec {
        AgentSpec { command: command.into(), prompt_flag: flag.map(Into::into), ready_text: String::new() }
    }

    #[test]
    fn builds_launch_lines() {
        assert_eq!(launch_line(&spec("claude", Some("")), false), "claude");
        assert!(launch_line(&spec("claude", Some("")), true).starts_with("claude "));
        assert!(launch_line(&spec("opencode", Some("--prompt")), true).starts_with("opencode --prompt "));
        assert_eq!(launch_line(&spec("mycli", None), true), "mycli");
    }

    #[test]
    fn only_harmless_prompts_go_on_the_command_line() {
        assert!(!safe_as_argument("fix&calc"));
        assert!(!safe_as_argument("print %PATH%"));
        assert!(!safe_as_argument(&"x".repeat(7_000)));
        for role in [Role::Lead, Role::Maker, Role::Critic] {
            assert!(safe_as_argument(&role_prompt(role, "a", &["maker-1".into()], "add a button")));
        }
    }

    #[test]
    fn waits_for_output_then_quiet() {
        assert!(!is_ready("", QUIET * 2, ""));
        assert!(!is_ready("hi", Duration::from_secs(1), ""));
        assert!(is_ready("hi", QUIET, ""));
        assert!(!is_ready("Do you trust this folder?", QUIET * 9, ""));
        assert!(!is_ready("Overwrite? (y/N)", QUIET * 9, ""));
        assert!(is_ready("Ready>", Duration::from_secs(1), "Ready>"));
    }

    #[test]
    fn prompts_are_safe_to_type() {
        assert_eq!(single_line("say \"hi\"\nplease"), "say 'hi' please");
        assert_eq!(keystrokes("a\nb", ""), b"a b");
        assert!(keystrokes("a\nb", "\x1b[?2004h").starts_with(b"\x1b[200~"));
    }
}

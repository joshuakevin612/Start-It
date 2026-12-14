//! Which web addresses the app may open in the user's browser. The page asks Rust to open a link;
//! only https addresses on this fixed list are opened, so a page can never send the user elsewhere.
use crate::{Error, Result};

/// Sites the Keys page sends people to: where each key is created, plus the help pages.
const HOSTS: &[&str] = &[
    "console.anthropic.com",
    "platform.claude.com",
    "docs.anthropic.com",
    "platform.openai.com",
    "aistudio.google.com",
    "ai.google.dev",
    "ollama.com",
    "vercel.com",
    "myaccount.google.com",
    "linkedin.com",
    "www.linkedin.com",
    "learn.microsoft.com",
];

/// The address as a clean string if it may be opened.
pub fn check_help_link(url: &str) -> Result<String> {
    let refused = || Error::Invalid("that link is not one StartIt opens".into());
    let parsed = reqwest::Url::parse(url.trim()).map_err(|_| refused())?;
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let plain = parsed.scheme() == "https"
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.port().is_none();
    if plain && HOSTS.contains(&host.as_str()) {
        Ok(parsed.to_string())
    } else {
        Err(refused())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_https_links_on_the_list_are_allowed() {
        for ok in [
            "https://console.anthropic.com/settings/keys",
            "https://platform.openai.com/api-keys",
            "https://aistudio.google.com/apikey",
            "https://vercel.com/account/settings/tokens",
            "https://www.linkedin.com/developers/apps",
            "https://learn.microsoft.com/en-us/linkedin/",
            "HTTPS://Vercel.com/dashboard",
        ] {
            assert!(check_help_link(ok).is_ok(), "{ok}");
        }
        for bad in [
            "http://vercel.com",
            "https://vercel.com.evil.com/",
            "https://evil.com/?u=https://vercel.com",
            "https://user:pw@vercel.com/",
            "https://vercel.com:8443/",
            "https://notvercel.com",
            "https://sub.vercel.com/",
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "ms-settings:",
            "vercel.com",
            "",
        ] {
            assert!(check_help_link(bad).is_err(), "{bad}");
        }
    }
}

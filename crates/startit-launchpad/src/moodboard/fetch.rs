//! Fetching pages and stylesheets in Rust: http/https only, bounded time, size and redirects.
use reqwest::Url;
use startit_core::{Error, Result};
use std::time::Duration;

pub const MAX_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_REDIRECTS: usize = 5;
pub const USER_AGENT: &str = "StartIt-Moodboard";

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Page,
    Style,
}

#[derive(Clone)]
pub struct Fetcher {
    client: reqwest::Client,
    /// Refuse addresses that point at this computer or a private network (for model-supplied links).
    public_only: bool,
}

/// True for localhost, private and link-local addresses, and names that only work inside a network.
pub fn is_private_host(url: &Url) -> bool {
    use std::net::{IpAddr, Ipv6Addr};
    match url.host() {
        None => true,
        Some(url::Host::Ipv4(ip)) => private_v4(ip),
        Some(url::Host::Ipv6(ip)) => {
            ip.is_loopback()
                || ip.is_unspecified()
                || (ip.segments()[0] & 0xfe00) == 0xfc00
                || (ip.segments()[0] & 0xffc0) == 0xfe80
                || ip.to_ipv4_mapped().is_some_and(private_v4)
                || ip == Ipv6Addr::LOCALHOST
        }
        Some(url::Host::Domain(d)) => {
            let d = d.trim_end_matches('.').to_ascii_lowercase();
            !d.contains('.')
                || d == "localhost"
                || [".localhost", ".local", ".internal", ".lan", ".home", ".corp"].iter().any(|s| d.ends_with(s))
                || d.parse::<IpAddr>().is_ok_and(|ip| matches!(ip, IpAddr::V4(v) if private_v4(v)))
        }
    }
}

fn private_v4(ip: std::net::Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback() || ip.is_private() || ip.is_link_local() || ip.is_unspecified() || ip.is_broadcast()
        || o[0] == 0 || (o[0] == 100 && (64..128).contains(&o[1]))
}

fn host(url: &Url) -> String {
    url.host_str().unwrap_or("the site").to_string()
}

impl Fetcher {
    pub fn new() -> Result<Self> {
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| Error::Service(e.to_string()))?;
        Ok(Self { client, public_only: false })
    }

    /// A fetcher that refuses this computer and private networks, on every redirect too.
    pub fn public_only() -> Result<Self> {
        Ok(Self { public_only: true, ..Self::new()? })
    }

    /// Fetch text, following up to five redirects. Returns the final URL and the body.
    pub async fn get(&self, url: &Url, kind: Kind) -> Result<(Url, String)> {
        let mut current = url.clone();
        for _ in 0..=MAX_REDIRECTS {
            if !matches!(current.scheme(), "http" | "https") {
                return Err(Error::Service(format!("{current} is not an http or https address")));
            }
            if self.public_only && is_private_host(&current) {
                return Err(Error::Service(format!("{} is not a public website", host(&current))));
            }
            let mut response = self
                .client
                .get(current.clone())
                .send()
                .await
                .map_err(|e| Error::Service(format!("could not fetch {}: {}", host(&current), e.without_url())))?;
            let status = response.status();
            if status.is_redirection() {
                let next = response
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|l| current.join(l).ok())
                    .ok_or_else(|| Error::Service(format!("{} redirected without a usable address", host(&current))))?;
                current = next;
                continue;
            }
            if !status.is_success() {
                return Err(Error::Service(format!("{} answered HTTP {}", host(&current), status.as_u16())));
            }
            let ctype = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_ascii_lowercase();
            let ok = ctype.is_empty()
                || match kind {
                    Kind::Page => ctype.contains("html") || ctype.contains("xml") || ctype.starts_with("text/plain"),
                    Kind::Style => ctype.contains("css") || ctype.starts_with("text/plain"),
                };
            if !ok {
                return Err(Error::Service(format!("{current} is not a {} ({ctype})", if kind == Kind::Page { "web page" } else { "stylesheet" })));
            }
            if response.content_length().is_some_and(|l| l > MAX_BYTES as u64) {
                return Err(Error::Service(format!("{current} is larger than 2 MB")));
            }
            let mut body = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|e| Error::Service(format!("reading {} failed: {}", host(&current), e.without_url())))?
            {
                body.extend_from_slice(&chunk);
                if body.len() > MAX_BYTES {
                    return Err(Error::Service(format!("{current} is larger than 2 MB")));
                }
            }
            return Ok((current, String::from_utf8_lossy(&body).into_owned()));
        }
        Err(Error::Service(format!("{url} redirected more than {MAX_REDIRECTS} times")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_and_local_addresses_are_refused_public_ones_are_not() {
        for bad in [
            "http://localhost/x", "http://127.0.0.1:8080", "http://10.1.2.3", "http://192.168.0.5", "http://172.16.0.1",
            "http://169.254.169.254/latest", "http://[::1]/", "http://[fd00::1]/", "http://[::ffff:127.0.0.1]/", "http://intranet/",
            "http://printer.local/", "http://db.internal/", "http://0.0.0.0/", "http://100.64.0.1/",
        ] {
            assert!(is_private_host(&Url::parse(bad).unwrap()), "{bad} should be refused");
        }
        for good in ["https://example.com", "https://www.acme.co.uk/about", "http://8.8.8.8/", "https://[2606:4700::1111]/"] {
            assert!(!is_private_host(&Url::parse(good).unwrap()), "{good} should be allowed");
        }
    }

    #[tokio::test]
    async fn the_public_only_fetcher_never_connects_to_this_computer() {
        let fetcher = Fetcher::public_only().unwrap();
        let err = fetcher.get(&Url::parse("http://127.0.0.1:9/").unwrap(), Kind::Page).await.unwrap_err().to_string();
        assert!(err.contains("not a public website"), "{err}");
    }
}

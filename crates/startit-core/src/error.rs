#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Invalid(String),
    #[error("path is outside the workspace or not allowed: {0}")]
    Path(String),
    #[error("{0}")]
    Git(String),
    #[error("{0}")]
    Terminal(String),
    #[error("{0}")]
    Model(String),
    /// An external service (Vercel, LinkedIn, a fetched site) failed or refused.
    #[error("{0}")]
    Service(String),
    #[error("not allowed: {0}")]
    Denied(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Db(#[from] rusqlite::Error),
    #[error("keychain: {0}")]
    Keychain(#[from] keyring::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

impl serde::Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

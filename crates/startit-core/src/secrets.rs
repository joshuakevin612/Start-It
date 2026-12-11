//! API keys live in the OS keychain only. They are never written to SQLite, logs or events.
use crate::Result;

const SERVICE: &str = "StartIt";

fn entry(id: &str) -> Result<keyring::Entry> {
    Ok(keyring::Entry::new(SERVICE, id)?)
}

/// Keychain id of the optional backup key that goes with `id`.
pub fn backup_id(id: &str) -> String {
    format!("{id}:backup")
}

pub fn set(id: &str, key: &str) -> Result<()> {
    Ok(entry(id)?.set_password(key)?)
}

pub fn get(id: &str) -> Result<Option<String>> {
    match entry(id)?.get_password() {
        Ok(k) => Ok(Some(k)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub fn delete(id: &str) -> Result<()> {
    match entry(id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_keychain_round_trip() {
        let id = format!("test-{}", uuid::Uuid::now_v7());
        set(&id, "dummy-value").unwrap();
        // A fresh Entry must see it, which fails if keyring fell back to its mock store.
        assert_eq!(get(&id).unwrap().as_deref(), Some("dummy-value"));
        delete(&id).unwrap();
        assert_eq!(get(&id).unwrap(), None);
    }
}

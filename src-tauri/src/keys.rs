//! The Keys page: status of every key the app uses, optional backup keys, and opening help links.
//! There is deliberately no command that returns a saved key or token.
use crate::App;
use serde::Serialize;
use startit_core::db::{now_ms, Db};
use startit_core::gate::Actor;
use startit_core::gateway::{self, KeyCheck};
use startit_core::{audit, links, secrets, Error, Result};
use startit_devops::linkedin::{self, LinkedIn};
use startit_devops::vercel::{self, Vercel};
use startit_launchpad::blob::{self, BlobClient};
use startit_launchpad::{mail, venture};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

type S<'a> = State<'a, App>;

/// A key as pasted: no spaces, no control characters.
pub fn clean(key: &str) -> Result<String> {
    let key = key.trim();
    if key.is_empty() || key.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(Error::Invalid("that does not look like a key: it is empty or has spaces in it. Copy it again from the website.".into()));
    }
    Ok(key.to_string())
}

fn checked_setting(id: &str) -> String {
    format!("key.checked.{id}")
}

pub fn mark_checked(db: &Db, id: &str) -> Result<()> {
    db.set_setting(&checked_setting(id), &now_ms().to_string())
}

pub fn checked_at(db: &Db, id: &str) -> Option<i64> {
    db.setting(&checked_setting(id)).ok().flatten().and_then(|v| v.parse().ok())
}

/// Opens a help page in the user's browser, but only https pages on a fixed list of sites.
#[tauri::command(async)]
pub fn open_help_link(handle: AppHandle, url: String) -> Result<()> {
    let url = links::check_help_link(&url)?;
    handle.opener().open_url(url, None::<&str>).map_err(|e| Error::Invalid(format!("could not open your browser: {e}")))
}

#[derive(Serialize)]
pub struct ServiceKey {
    connected: bool,
    has_backup: bool,
    /// When the service last accepted the key (milliseconds).
    checked_at: Option<i64>,
    team: Option<String>,
    /// For Blob: the name of the private store StartIt created itself, if it has.
    auto_store: Option<String>,
}

#[derive(Serialize)]
pub struct KeysStatus {
    vercel: ServiceKey,
    linkedin: ServiceKey,
}

#[tauri::command(async)]
pub fn keys_status(app: S) -> Result<KeysStatus> {
    Ok(KeysStatus {
        vercel: ServiceKey {
            connected: vercel::has_token()?,
            has_backup: vercel::has_backup()?,
            checked_at: checked_at(&app.db, vercel::KEYCHAIN_ID),
            team: app.db.setting("vercel.team")?.filter(|t| !t.is_empty()),
            auto_store: None,
        },
        linkedin: ServiceKey {
            connected: linkedin::has_token()?,
            has_backup: linkedin::has_backup()?,
            checked_at: checked_at(&app.db, linkedin::KEYCHAIN_ID),
            team: None,
            auto_store: None,
        },
    })
}

/// The Gmail address StartIt sends from, if one is set up. The password is never returned.
#[tauri::command(async)]
pub fn gmail_status() -> Result<Option<String>> {
    Ok(mail::load()?.map(|a| a.address))
}

/// Signs in to Gmail first, so only a password that works is kept.
#[tauri::command]
pub async fn gmail_save(app: S<'_>, address: String, password: String) -> Result<()> {
    let account = mail::Account::new(&address, &password)?;
    audit::logged(&app.db, &Actor::User, "gmail.check", "sign in", mail::check(&mail::Server::current(), &account).await)?;
    mail::save(&account)?;
    audit::record(&app.db, &Actor::User, "key.save", "Gmail", "ok")
}

#[tauri::command(async)]
pub fn gmail_remove(app: S) -> Result<()> {
    audit::logged(&app.db, &Actor::User, "key.remove", "Gmail", mail::delete())
}

#[tauri::command(async)]
pub fn blob_key_status(app: S, venture_id: String) -> Result<ServiceKey> {
    let id = blob::token_key(&venture_id);
    let auto_store = blob::saved_store(&app.db, &venture_id)?.map(|s| s.name);
    Ok(ServiceKey {
        // Set up either by StartIt when it published the page, or by a token the owner added.
        connected: auto_store.is_some() || secrets::get(&id)?.is_some(),
        has_backup: secrets::get(&secrets::backup_id(&id))?.is_some(),
        checked_at: checked_at(&app.db, &id),
        team: None,
        auto_store,
    })
}

/// Saves the venture's Blob store token after asking Vercel whether it works.
#[tauri::command]
pub async fn blob_token_save(app: S<'_>, venture_id: String, token: String) -> Result<String> {
    venture::get(&app.db, &venture_id)?;
    let token = clean(&token)?;
    let id = blob::token_key(&venture_id);
    let checked = BlobClient::new(blob::DEFAULT_API, &token)?.check().await;
    if let Err(e) = &checked {
        audit::record(&app.db, &Actor::User, "key.save", "Vercel Blob", "rejected")?;
        return Err(Error::Invalid(e.to_string()));
    }
    secrets::set(&id, &token)?;
    let note = if matches!(checked, Ok(true)) {
        mark_checked(&app.db, &id)?;
        "Saved. Vercel accepted the token."
    } else {
        "Saved, but StartIt could not check the token right now (no connection?)."
    };
    audit::record(&app.db, &Actor::User, "key.save", "Vercel Blob", "ok")?;
    Ok(note.into())
}

#[tauri::command(async)]
pub fn blob_token_delete(app: S, venture_id: String) -> Result<()> {
    let id = blob::token_key(&venture_id);
    let removed = secrets::delete(&id).and_then(|_| secrets::delete(&secrets::backup_id(&id)));
    audit::logged(&app.db, &Actor::User, "key.remove", "Vercel Blob", removed)
}

/// Saves an optional backup key next to the main one. `service` is "provider", "vercel", "linkedin"
/// or "blob"; `id` is the provider id or the venture id (ignored for Vercel and LinkedIn).
#[tauri::command]
pub async fn key_backup_save(app: S<'_>, service: String, id: String, token: String) -> Result<String> {
    let token = clean(&token)?;
    let (name, main_id) = match service.as_str() {
        "provider" => {
            let p = gateway::providers(&app.db)?
                .into_iter()
                .find(|p| p.id == id)
                .ok_or_else(|| Error::Invalid("unknown provider".into()))?;
            (p.label, id.clone())
        }
        "vercel" => ("Vercel".to_string(), vercel::KEYCHAIN_ID.to_string()),
        "linkedin" => ("LinkedIn".to_string(), linkedin::KEYCHAIN_ID.to_string()),
        "blob" => {
            venture::get(&app.db, &id)?;
            ("Vercel Blob".to_string(), blob::token_key(&id))
        }
        _ => return Err(Error::Invalid("unknown service".into())),
    };
    let target = format!("{name} (backup)");
    // Checked before anything is sent anywhere.
    if secrets::get(&main_id)?.is_none() {
        return Err(Error::Invalid("Add the main key first. The backup key is only used when the main one stops working.".into()));
    }
    // Ask the service whether it accepts the backup: Ok(true) yes, Ok(false) could not ask, Err refused.
    let check = match service.as_str() {
        "provider" => {
            let p = gateway::providers(&app.db)?.into_iter().find(|p| p.id == id).ok_or_else(|| Error::Invalid("unknown provider".into()))?;
            gateway::check_key(&p, &token).await.map(|v| v == KeyCheck::Accepted)
        }
        "vercel" => {
            let team = app.db.setting("vercel.team")?;
            Vercel::new(vercel::API, &token, team.as_deref())?.user().await.map(|_| true)
        }
        "linkedin" => LinkedIn::new(linkedin::API, &token)?.profile().await.map(|_| true),
        _ => BlobClient::new(blob::DEFAULT_API, &token)?.check().await,
    };
    if let Err(e) = check {
        audit::record(&app.db, &Actor::User, "key.save", &target, "rejected")?;
        return Err(e);
    }
    secrets::set(&secrets::backup_id(&main_id), &token)?;
    audit::record(&app.db, &Actor::User, "key.save", &target, "ok")?;
    Ok(if matches!(check, Ok(true)) {
        format!("Backup key saved. {name} accepted it.")
    } else {
        "Backup key saved, but StartIt could not check it right now (no connection?).".into()
    })
}

#[tauri::command(async)]
pub fn key_backup_remove(app: S, service: String, id: String) -> Result<()> {
    let (name, main_id) = match service.as_str() {
        "provider" => {
            let label = gateway::providers(&app.db)?.into_iter().find(|p| p.id == id).map_or(id.clone(), |p| p.label);
            (label, id)
        }
        "vercel" => ("Vercel".to_string(), vercel::KEYCHAIN_ID.to_string()),
        "linkedin" => ("LinkedIn".to_string(), linkedin::KEYCHAIN_ID.to_string()),
        "blob" => ("Vercel Blob".to_string(), blob::token_key(&id)),
        _ => return Err(Error::Invalid("unknown service".into())),
    };
    audit::logged(&app.db, &Actor::User, "key.remove", &format!("{name} (backup)"), secrets::delete(&secrets::backup_id(&main_id)))
}

/// The models a saved AI provider offers to its saved key, so the owner can pick one from a list.
#[tauri::command]
pub async fn provider_models(app: State<'_, App>, id: String) -> Result<Vec<String>> {
    let provider = startit_core::gateway::providers(&app.db)?
        .into_iter()
        .find(|p| p.id == id)
        .ok_or_else(|| Error::Invalid("save this AI account first".into()))?;
    let key = startit_core::secrets::get(&id)?;
    if key.is_none() && provider.kind != startit_core::gateway::Kind::OpenaiCompatible {
        return Err(Error::Invalid("save the key first, then the list of models appears".into()));
    }
    startit_core::gateway::list_models(&provider, key.as_deref()).await
}

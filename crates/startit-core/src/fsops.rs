use crate::paths::{resolve, resolve_for_change};
use crate::{Error, Result};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::Path;

const MAX_FILE: u64 = 5 * 1024 * 1024;
const MAX_HITS: usize = 500;

#[derive(Debug, Serialize)]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

#[derive(Debug, Serialize)]
pub struct FileContent {
    pub content: String,
    /// Hash of what is on disk; pass back to `write` to detect outside changes.
    pub hash: String,
}

#[derive(Debug, Serialize)]
pub struct Hit {
    pub path: String,
    pub line: u32,
    pub text: String,
}

pub fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn join_rel(dir: &str, name: &str) -> String {
    if dir.is_empty() { name.into() } else { format!("{dir}/{name}") }
}

pub fn list(root: &Path, rel: &str) -> Result<Vec<Entry>> {
    let mut entries = Vec::new();
    for item in std::fs::read_dir(resolve(root, rel)?)? {
        let item = item?;
        let name = item.file_name().to_string_lossy().into_owned();
        if name == ".git" {
            continue;
        }
        let is_dir = item.path().is_dir();
        entries.push(Entry { path: join_rel(rel, &name), name, is_dir });
    }
    entries.sort_by_key(|e| (!e.is_dir, e.name.to_lowercase()));
    Ok(entries)
}

pub fn read(root: &Path, rel: &str) -> Result<FileContent> {
    let path = resolve(root, rel)?;
    if std::fs::metadata(&path)?.len() > MAX_FILE {
        return Err(Error::Invalid("file is larger than 5 MB".into()));
    }
    let bytes = std::fs::read(&path)?;
    if bytes.contains(&0) {
        return Err(Error::Invalid("binary file; the editor opens text only".into()));
    }
    let hash = hash(&bytes);
    let content = String::from_utf8(bytes)
        .map_err(|_| Error::Invalid("file is not valid UTF-8".into()))?;
    Ok(FileContent { content, hash })
}

/// `expected` is the hash from when the caller read the file; `None` means "must not exist yet".
/// Returns the new hash.
pub fn write(root: &Path, rel: &str, content: &str, expected: Option<&str>) -> Result<String> {
    let path = resolve_for_change(root, rel)?;
    let current = match std::fs::read(&path) {
        Ok(bytes) => Some(hash(&bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    if current.as_deref() != expected {
        return Err(Error::Invalid(format!(
            "{rel} changed on disk since it was opened; reload before saving"
        )));
    }
    let parent = path.parent().ok_or_else(|| Error::Path(rel.into()))?;
    std::fs::create_dir_all(parent)?;
    // Write beside the target and rename, so a crash never leaves a half-written file.
    let tmp = parent.join(format!(".startit-{}.tmp", uuid::Uuid::now_v7()));
    std::fs::write(&tmp, content)?;
    if let Ok(meta) = std::fs::metadata(&path) {
        let _ = std::fs::set_permissions(&tmp, meta.permissions());
    }
    if let Err(e) = std::fs::rename(&tmp, &path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.into());
    }
    Ok(hash(content.as_bytes()))
}

pub fn create_dir(root: &Path, rel: &str) -> Result<()> {
    let path = resolve_for_change(root, rel)?;
    if path.exists() {
        return Err(Error::Invalid(format!("{rel} already exists")));
    }
    Ok(std::fs::create_dir_all(path)?)
}

/// Gives a file or folder a new name in the same folder. Never replaces something else.
/// Returns the new workspace-relative path.
pub fn rename(root: &Path, rel: &str, new_name: &str) -> Result<String> {
    if new_name.is_empty() || new_name == "." || new_name.contains(['/', '\\']) {
        return Err(Error::Invalid("type just the new name, without any folders".into()));
    }
    let (dir, old_name) = rel.rsplit_once('/').unwrap_or(("", rel));
    let new_rel = join_rel(dir, new_name);
    resolve_for_change(root, rel)?;
    resolve_for_change(root, &new_rel)?;
    // Join the typed names onto the folder: resolving the whole path would follow a link,
    // and would give an existing name its old capital letters back.
    let parent = resolve(root, dir)?;
    let (from, to) = (parent.join(old_name), parent.join(new_name));
    from.symlink_metadata()?;
    // On Windows "a.txt" and "A.txt" are one file, so changing only capitals is allowed.
    let same = old_name.to_lowercase() == new_name.to_lowercase()
        && dunce::canonicalize(&from).ok() == dunce::canonicalize(&to).ok();
    if to.symlink_metadata().is_ok() && !same {
        return Err(Error::Invalid(format!("{new_rel} already exists")));
    }
    std::fs::rename(from, to)?;
    Ok(new_rel)
}

/// Moves to the Recycle Bin, so deletion is recoverable.
pub fn delete(root: &Path, rel: &str) -> Result<()> {
    let path = resolve_for_change(root, rel)?;
    trash::delete(path).map_err(|e| Error::Invalid(format!("could not delete {rel}: {e}")))
}

/// Case-insensitive text search that respects .gitignore.
pub fn search(root: &Path, query: &str) -> Result<Vec<Hit>> {
    let mut hits = Vec::new();
    if query.is_empty() {
        return Ok(hits);
    }
    let root = resolve(root, "")?;
    let needle = query.to_lowercase();
    let walker = ignore::WalkBuilder::new(&root)
        .hidden(false)
        .require_git(false)
        .filter_entry(|e| e.file_name() != ".git" && e.file_name() != "node_modules")
        .build();
    for entry in walker.flatten() {
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        if entry.metadata().map(|m| m.len() > MAX_FILE).unwrap_or(true) {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(entry.path()) else { continue };
        if text.contains('\0') {
            continue;
        }
        let rel = entry.path().strip_prefix(&root).unwrap_or(entry.path());
        let rel = rel.to_string_lossy().replace('\\', "/");
        for (i, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(&needle) {
                hits.push(Hit {
                    path: rel.clone(),
                    line: i as u32 + 1,
                    text: line.trim().chars().take(200).collect(),
                });
                if hits.len() >= MAX_HITS {
                    return Ok(hits);
                }
            }
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_detects_outside_changes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let h = write(root, "a/b.txt", "one", None).unwrap();
        assert!(write(root, "a/b.txt", "x", None).is_err(), "must not clobber");
        let h2 = write(root, "a/b.txt", "two", Some(&h)).unwrap();
        std::fs::write(root.join("a/b.txt"), "someone else").unwrap();
        assert!(write(root, "a/b.txt", "three", Some(&h2)).is_err());
        assert_eq!(read(root, "a/b.txt").unwrap().content, "someone else");
        assert_eq!(list(root, "a").unwrap().len(), 1, "no temp files left");
    }

    #[test]
    fn rename_keeps_the_folder_and_never_replaces() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "a/one.txt", "1", None).unwrap();
        write(root, "a/two.txt", "2", None).unwrap();
        assert!(rename(root, "a/one.txt", "two.txt").is_err());
        for bad in ["", ".", "..", "x/y.txt", "x\\y.txt", "nul", ".git"] {
            assert!(rename(root, "a/one.txt", bad).is_err(), "{bad:?}");
        }
        assert_eq!(rename(root, "a/one.txt", "One.txt").unwrap(), "a/One.txt");
        assert!(list(root, "a").unwrap().iter().any(|e| e.name == "One.txt"));
        assert_eq!(rename(root, "a", "b").unwrap(), "b");
        assert_eq!(read(root, "b/two.txt").unwrap().content, "2");
        assert!(rename(root, "missing", "c").is_err());
        assert!(rename(root, "", "c").is_err());
    }

    #[test]
    fn search_respects_gitignore() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
        std::fs::write(root.join("ignored.txt"), "needle").unwrap();
        std::fs::write(root.join("kept.txt"), "first\nNeedle here").unwrap();
        let hits = search(root, "needle").unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!((hits[0].path.as_str(), hits[0].line), ("kept.txt", 2));
    }
}

//! Workspace path jail: every file operation resolves through here.
use crate::{Error, Result};
use std::path::{Component, Path, PathBuf};

const RESERVED: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

fn check_name(name: &str, rel: &str) -> Result<()> {
    let stem = name.split('.').next().unwrap_or("").trim_end().to_ascii_lowercase();
    if name.contains(':')
        || name.ends_with('.')
        || name.ends_with(' ')
        || RESERVED.contains(&stem.as_str())
    {
        return Err(Error::Path(rel.into()));
    }
    Ok(())
}

/// Resolve a workspace-relative path. The result is guaranteed to be inside `root`,
/// following symlinks and junctions of every part that already exists.
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf> {
    let root = dunce::canonicalize(root)?;
    let mut out = root.clone();
    for component in Path::new(rel).components() {
        match component {
            Component::Normal(part) => {
                let name = part.to_str().ok_or_else(|| Error::Path(rel.into()))?;
                check_name(name, rel)?;
                out.push(part);
                if out.symlink_metadata().is_ok() {
                    // A dangling link fails here instead of being written through.
                    out = dunce::canonicalize(&out).map_err(|_| Error::Path(rel.into()))?;
                    if !out.starts_with(&root) {
                        return Err(Error::Path(rel.into()));
                    }
                }
            }
            Component::CurDir => {}
            _ => return Err(Error::Path(rel.into())),
        }
    }
    Ok(out)
}

/// Like `resolve`, but refuses the workspace root itself and anything inside `.git`.
pub fn resolve_for_change(root: &Path, rel: &str) -> Result<PathBuf> {
    let out = resolve(root, rel)?;
    let root = dunce::canonicalize(root)?;
    let inside = out.strip_prefix(&root).map_err(|_| Error::Path(rel.into()))?;
    if inside.as_os_str().is_empty()
        || inside
            .components()
            .any(|c| c.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err(Error::Path(rel.into()));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jail() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(resolve(root, "src/main.rs").is_ok());
        assert!(resolve(root, "").is_ok());
        for bad in [
            "..", "../x", "a/../../x", "/etc/passwd", "C:\\Windows", "\\\\server\\share",
            "a.txt:stream", "CON", "nul.txt", "trailing.", "trailing ",
        ] {
            assert!(resolve(root, bad).is_err(), "{bad:?} should be rejected");
        }
        assert!(resolve_for_change(root, "").is_err());
        assert!(resolve_for_change(root, ".git/hooks/pre-commit").is_err());
        assert!(resolve_for_change(root, ".GIT/config").is_err());
        assert!(resolve_for_change(root, ".gitignore").is_ok());
    }
}

//! Git hooks that make Gatekeeper, Claims and push approvals apply to commits made
//! outside the app, including by agents.
use crate::{Error, Result};
use std::path::{Path, PathBuf};

const MARKER: &str = "# startit-gatekeeper";
const HOOKS: [&str; 2] = ["pre-commit", "pre-push"];

fn hooks_dir(root: &Path) -> Result<PathBuf> {
    let dir = crate::git::hooks_dir(root)?;
    let root = dunce::canonicalize(root)?;
    std::fs::create_dir_all(&dir)?;
    // A repository can point core.hooksPath anywhere; never write outside the workspace.
    if !dunce::canonicalize(&dir)?.starts_with(&root) {
        return Err(Error::Git("this repository keeps its hooks outside the folder, so they were not changed".into()));
    }
    Ok(dir)
}

fn quoted(path: &Path) -> Result<String> {
    let text = path.to_string_lossy().replace('\\', "/");
    if text.contains(['\'', '\n']) {
        return Err(Error::Invalid("the app path contains a quote, so the hook cannot be written".into()));
    }
    Ok(format!("'{text}'"))
}

/// Both hooks installed by StartIt.
pub fn installed(root: &Path) -> bool {
    let Ok(dir) = crate::git::hooks_dir(root) else { return false };
    HOOKS.iter().all(|h| std::fs::read_to_string(dir.join(h)).is_ok_and(|s| s.contains(MARKER)))
}

/// Write the hooks. A hook someone else wrote is never overwritten.
pub fn install(root: &Path, cli: &Path, db: &Path) -> Result<()> {
    let dir = hooks_dir(root)?;
    for name in HOOKS {
        let existing = std::fs::read_to_string(dir.join(name));
        if existing.is_ok_and(|s| !s.contains(MARKER)) {
            return Err(Error::Git(format!("a {name} hook already exists; add StartIt to it by hand or remove it")));
        }
    }
    for name in HOOKS {
        let script = format!(
            "#!/bin/sh\n{MARKER}\nexec {} hook {name} \"$1\" --db {}\n",
            quoted(cli)?,
            quoted(db)?
        );
        let file = dir.join(name);
        std::fs::write(&file, script)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_overwrites_a_foreign_hook() {
        let dir = tempfile::tempdir().unwrap();
        crate::git::init(dir.path()).unwrap();
        let hook = dir.path().join(".git/hooks/pre-commit");
        std::fs::write(&hook, "#!/bin/sh\necho mine\n").unwrap();
        assert!(install(dir.path(), Path::new("C:/a/cli.exe"), Path::new("C:/a/x.db")).is_err());
        assert!(!installed(dir.path()));
        std::fs::remove_file(hook).unwrap();
        install(dir.path(), Path::new("C:/a/cli.exe"), Path::new("C:/a/x.db")).unwrap();
        assert!(installed(dir.path()));
    }
}

//! Single decision point for "may this actor do this?", including Claims.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Actor {
    User,
    Assistant,
    Agent(String),
}

impl Actor {
    pub fn label(&self) -> String {
        match self {
            Actor::User => "user".into(),
            Actor::Assistant => "assistant".into(),
            Actor::Agent(id) => format!("agent:{id}"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    WriteFile,
    DeleteFile,
    GitChange,
    RunCommand,
    ExternalSend,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Allow,
    NeedsApproval,
    Deny,
}

pub fn check(actor: &Actor, action: Action) -> Decision {
    match (actor, action) {
        (Actor::User, _) => Decision::Allow,
        (Actor::Assistant, Action::WriteFile) => Decision::NeedsApproval,
        (Actor::Assistant, _) => Decision::Deny,
        (Actor::Agent(_), _) => Decision::NeedsApproval,
    }
}

/// Enforce the gate. `approved` means the human explicitly confirmed this exact action.
pub fn enforce(actor: &Actor, action: Action, approved: bool) -> crate::Result<()> {
    match check(actor, action) {
        Decision::Allow => Ok(()),
        Decision::NeedsApproval if approved => Ok(()),
        Decision::NeedsApproval => Err(crate::Error::Denied(format!(
            "{} needs your approval for this",
            actor.label()
        ))),
        Decision::Deny => Err(crate::Error::Denied(format!(
            "{} cannot do this",
            actor.label()
        ))),
    }
}

/// Claims: nobody but the user may change files another agent has reserved.
pub fn check_claims(db: &crate::db::Db, workspace_id: &str, actor: &Actor, paths: &[String]) -> crate::Result<()> {
    let owner = match actor {
        Actor::User => return Ok(()),
        Actor::Assistant => "assistant",
        Actor::Agent(id) => id,
    };
    let held = crate::claims::blocking(db, workspace_id, owner, paths)?;
    if held.is_empty() {
        return Ok(());
    }
    let list: Vec<String> = held.iter().map(|c| format!("{} is claimed by {}", c.path, c.owner)).collect();
    Err(crate::Error::Denied(list.join("; ")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assistant_writes_need_approval() {
        assert!(enforce(&Actor::Assistant, Action::WriteFile, false).is_err());
        assert!(enforce(&Actor::Assistant, Action::WriteFile, true).is_ok());
        assert!(enforce(&Actor::Assistant, Action::RunCommand, true).is_err());
        assert!(enforce(&Actor::User, Action::DeleteFile, false).is_ok());
    }
}

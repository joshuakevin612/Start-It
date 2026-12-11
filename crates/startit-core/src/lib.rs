//! Platform services for StartIt. No Tauri types in this crate, so it is testable on its own.
pub mod approvals;
pub mod audit;
pub mod bays;
pub mod claims;
pub mod cli;
pub mod db;
pub mod error;
pub mod fsops;
pub mod gate;
pub mod gatekeeper;
pub mod gateway;
pub mod git;
pub mod hooks;
pub mod links;
pub mod paths;
pub mod pty;
pub mod relay;
pub mod schedule;
pub mod secrets;
pub mod squad;

pub use error::{Error, Result};

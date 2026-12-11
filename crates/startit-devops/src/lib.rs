//! Phase 3, developer operations. Uses startit-core for the database, audit, secrets and gateway.
pub mod dashboard;
pub mod kanban;
pub mod linkedin;
pub mod review;
pub mod shiplog;
pub mod testing;
pub mod vercel;

/// Milliseconds in a day, for the "last N days" windows.
pub(crate) const DAY_MS: i64 = 86_400_000;

#[cfg(test)]
pub(crate) mod testutil;

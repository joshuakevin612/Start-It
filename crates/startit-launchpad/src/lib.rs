//! Phase 4, Launchpad core. All logic lives here; `src-tauri/src/launchpad.rs` is a thin IPC layer.
//! Every model reply is parsed and validated; nothing is stored that the backend did not confirm.
pub mod blob;
pub mod cofounder;
pub mod crm;
pub mod growth;
pub mod landing;
pub mod leads;
pub mod llm;
pub mod mail;
pub mod moodboard;
pub mod prospector;
pub mod render;
pub mod spark;
pub mod testimonials;
pub mod venture;
pub mod war_room;

#[cfg(test)]
mod testutil;

mod agents;
mod commands;
mod devops;
mod keys;
mod launchpad;
mod tray;

use startit_core::{db::Db, pty::PtyManager};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::Manager;
use tokio_util::sync::CancellationToken;

pub struct App {
    db: Db,
    pty: PtyManager,
    chats: Mutex<HashMap<String, CancellationToken>>,
    agents: agents::Agents,
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // Used from Rust only (keys::open_help_link, which checks the address); the page is not given its permissions.
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db_path = dir.join("startit.db");
            app.manage(App {
                db: Db::open(&db_path)?,
                pty: PtyManager::default(),
                chats: Mutex::default(),
                agents: agents::Agents::new(agents::install_cli(&dir), db_path),
            });
            agents::start_engine(app.handle().clone());
            devops::setup(app.handle())?;
            launchpad::setup(app.handle())?;
            tray::setup(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            tray::close_to_tray_get,
            tray::close_to_tray_set,
            tray::window_hide,
            tray::app_quit,
            commands::workspace_pick,
            commands::workspace_last,
            commands::fs_list,
            commands::fs_read,
            commands::fs_write,
            commands::fs_create_dir,
            commands::fs_rename,
            commands::fs_delete,
            commands::fs_search,
            commands::git_status,
            commands::git_init,
            commands::git_stage,
            commands::git_unstage,
            commands::git_commit,
            commands::git_log,
            commands::git_diff,
            commands::pty_open,
            commands::pty_list,
            commands::pty_attach,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_close,
            commands::provider_list,
            commands::provider_save,
            commands::provider_delete,
            commands::chat_history,
            commands::chat_clear,
            commands::chat_send,
            commands::chat_cancel,
            commands::assistant_apply_edit,
            commands::audit_recent,
            commands::audit_verify,
            commands::model_calls,
            commands::emergency_stop,
            agents::agents_state,
            agents::bay_open,
            agents::squad_start,
            agents::task_add,
            agents::task_delete,
            agents::task_review,
            agents::verify_command_set,
            agents::relay_post,
            agents::claim_release,
            agents::approval_decide,
            agents::schedule_add,
            agents::schedule_delete,
            agents::schedule_enable,
            agents::hooks_install,
            agents::gatekeeper_scan,
            // Phase 3 commands (devops.rs) go below this line.
            devops::board_state,
            devops::board_create,
            devops::board_edit,
            devops::board_move,
            devops::dashboard_state,
            devops::tests_state,
            devops::tests_run,
            devops::tests_stop,
            devops::tests_set_command,
            devops::tests_set_auto,
            devops::review_run,
            devops::request_cancel,
            devops::review_list,
            devops::review_to_task,
            devops::vercel_state,
            devops::vercel_connect,
            devops::vercel_disconnect,
            devops::vercel_set_team,
            devops::vercel_overview,
            devops::vercel_link,
            devops::vercel_deployments,
            devops::vercel_deployment,
            devops::vercel_logs,
            devops::vercel_redeploy,
            devops::vercel_cache,
            devops::shiplog_state,
            devops::shiplog_generate,
            devops::shiplog_edit,
            devops::shiplog_approve,
            devops::shiplog_reject,
            devops::shiplog_schedule,
            devops::shiplog_delete,
            devops::shiplog_mark_posted,
            devops::shiplog_publish,
            devops::linkedin_connect,
            devops::linkedin_disconnect,
            // Phase 4 commands (launchpad.rs) go below this line.
            launchpad::launchpad_cancel,
            keys::open_help_link,
            keys::provider_models,
            keys::keys_status,
            keys::blob_key_status,
            keys::gmail_status,
            keys::gmail_save,
            keys::gmail_remove,
            launchpad::crm_send,
            keys::blob_token_save,
            keys::blob_token_delete,
            keys::key_backup_save,
            keys::key_backup_remove,
            launchpad::landing_deploy,
            launchpad::leads_sync,
            launchpad::venture_list,
            launchpad::venture_create,
            launchpad::venture_rename,
            launchpad::venture_link_workspace,
            launchpad::venture_delete,
            launchpad::brief_get,
            launchpad::brief_history,
            launchpad::brief_diff,
            launchpad::brief_save,
            launchpad::spark_start,
            launchpad::spark_turns,
            launchpad::spark_next,
            launchpad::spark_answer,
            launchpad::war_room_run,
            launchpad::war_room_reports,
            launchpad::cofounder_history,
            launchpad::cofounder_clear,
            launchpad::cofounder_send,
            launchpad::moodboard_analyze,
            launchpad::moodboard_profiles,
            launchpad::moodboard_rename,
            launchpad::moodboard_delete,
            launchpad::moodboard_refine,
            launchpad::landing_get,
            launchpad::landing_generate,
            launchpad::landing_edit_ai,
            launchpad::landing_save,
            launchpad::landing_set_design,
            launchpad::landing_revisions,
            launchpad::landing_restore,
            launchpad::landing_preview,
            launchpad::landing_files,
            launchpad::crm_add,
            launchpad::crm_set_stage,
            launchpad::crm_set_tags,
            launchpad::crm_set_follow_up,
            launchpad::crm_add_note,
            launchpad::crm_events,
            launchpad::crm_delete,
            launchpad::crm_draft,
            launchpad::growth_list,
            launchpad::growth_generate,
            launchpad::growth_discover,
            launchpad::growth_set_status,
            launchpad::growth_edit,
            launchpad::growth_delete,
            launchpad::growth_agenda,
            launchpad::growth_waiting,
            launchpad::growth_analytics,
            launchpad::prospector_icp,
            launchpad::prospector_save_icp,
            launchpad::prospector_draft_icp,
            launchpad::prospector_search,
            launchpad::prospector_list,
            launchpad::prospector_dismiss,
            launchpad::prospector_restore,
            launchpad::prospector_add_to_people,
            launchpad::testimonials_list,
            launchpad::testimonials_add,
            launchpad::testimonials_set_status,
            launchpad::testimonials_delete,
            launchpad::testimonials_sync,
            launchpad::leads_list,
            launchpad::leads_export_csv,
        ])
        .build(tauri::generate_context!())
        .expect("failed to start StartIt")
        .run(|app, event| {
            // Do not leave shells running after the window is gone.
            if let tauri::RunEvent::Exit = event {
                app.state::<App>().pty.close_all();
            }
        });
}

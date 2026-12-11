//! System tray: lets StartIt keep running (schedules, scheduled posts, auto-tests) with the window hidden.
use crate::App;
use startit_core::gate::Actor;
use startit_core::{audit, Result};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

const TRAY_ID: &str = "main";
const CLOSE_KEY: &str = "window.close_to_tray";
const NOTICE_KEY: &str = "window.tray_notice_shown";

pub fn close_to_tray(app: &App) -> bool {
    // On unless explicitly switched off.
    app.db.setting(CLOSE_KEY).ok().flatten().as_deref() != Some("0")
}

pub fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open StartIt", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit StartIt", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("StartIt")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_window(app),
            "quit" => {
                // The page asks about unsaved tabs, then calls app_quit.
                show_window(app);
                let _ = app.emit("app://quit-requested", ());
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

#[tauri::command]
pub fn close_to_tray_get(app: tauri::State<'_, App>) -> bool {
    close_to_tray(&app)
}

#[tauri::command(async)]
pub fn close_to_tray_set(app: tauri::State<'_, App>, on: bool) -> Result<()> {
    audit::logged(
        &app.db,
        &Actor::User,
        "settings.close_to_tray",
        if on { "on" } else { "off" },
        app.db.set_setting(CLOSE_KEY, if on { "1" } else { "0" }),
    )
}

/// Hide the window; background work keeps running. The first time, the tray tooltip says so.
#[tauri::command]
pub fn window_hide(handle: AppHandle, app: tauri::State<'_, App>) -> Result<()> {
    if let Some(w) = handle.get_webview_window("main") {
        let _ = w.hide();
    }
    if app.db.setting(NOTICE_KEY)?.is_none() {
        if let Some(t) = handle.tray_by_id(TRAY_ID) {
            let _ = t.set_tooltip(Some("StartIt is still running"));
        }
        app.db.set_setting(NOTICE_KEY, "1")?;
    }
    Ok(())
}

#[tauri::command]
pub fn app_quit(handle: AppHandle) {
    handle.exit(0);
}

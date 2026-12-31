mod desk;
mod gateway;
mod hermes;
mod import;
mod notify;
mod omp;
mod pty;
mod sessions;
mod transcript;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  #[cfg(target_os = "macos")]
  hermes::fix_path(); // first: it sets an env var, which is only safe while there is one thread
  tauri::Builder::default()
    .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| desk::open_window(app)))
    .plugin(tauri_plugin_dialog::init())
    .manage(desk::Desk::default())
    .manage(gateway::Chats::default())
    .manage(gateway::LegacyServe::default())
    .manage(sessions::Sessions::default())
    .manage(notify::Shown::default())
    .setup(|app| {
      hermes::auto_update();
      sessions::start(app.handle().clone());
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      desk::pane_create,
      desk::pane_attach,
      desk::pane_write,
      desk::open_url,
      desk::pane_resize,
      desk::pane_close,
      desk::desk_snapshot,
      desk::home_dir,
      desk::window_new,
      desk::window_focus,
      notify::notify_session,
      desk::pane_focus,
      desk::clipboard_files,
      desk::session_approve,
      desk::pane_set_session,
      gateway::chat_connect,
      gateway::chat_send,
      gateway::chat_close,
      sessions::sessions_snapshot,
      sessions::usage_history,
      import::import_list,
      import::import_sessions,
      sessions::session_force_idle,
      transcript::subagent_transcript,
      transcript::subagent_children,
      hermes::hermes_status,
      hermes::hermes_connect,
      hermes::hermes_disconnect,
      hermes::hermes_gateway_stop,
      hermes::read_image,
      hermes::read_dropped_image
    ])
    .on_window_event(|window, event| {
      if let tauri::WindowEvent::Destroyed = event {
        let app = window.app_handle();
        app.state::<desk::Desk>().close_window(app, window.label());
      }
    })
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, ev| {
      if let tauri::RunEvent::Exit = ev {
        app.state::<gateway::LegacyServe>().kill();
      }
    });
}

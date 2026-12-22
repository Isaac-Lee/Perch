//! OS desktop notifications. The frontend decides when; this shows one per `key` and raises Perch on click.
use std::collections::HashSet;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, UserAttentionType, WebviewWindow};

/// Keys already shown: every window reports a session with no pane, only the first one counts.
#[derive(Default)]
pub struct Shown(Mutex<HashSet<String>>);

impl Shown {
    fn first(&self, key: &str) -> bool {
        let mut g = self.0.lock().unwrap();
        // ponytail: wholesale reset; a repeat needs two windows to report the same key around it
        if g.len() >= 1000 {
            g.clear();
        }
        g.insert(key.to_string())
    }
}

fn clip(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

#[tauri::command]
pub async fn notify_session(window: WebviewWindow, shown: State<'_, Shown>, session_id: String, key: String, title: String, body: String, urgent: bool) -> Result<(), String> {
    if !shown.first(&key) {
        return Ok(());
    }
    if !window.is_focused().unwrap_or(false) {
        let _ = window.request_user_attention(Some(if urgent { UserAttentionType::Critical } else { UserAttentionType::Informational }));
    }
    let (app, label) = (window.app_handle().clone(), window.label().to_string());
    toast(app.clone(), clip(&title, 80), clip(&body, 200), move || clicked(&app, &label, &session_id))
}

fn clicked(app: &AppHandle, label: &str, session_id: &str) {
    let Some(w) = app.get_webview_window(label).or_else(|| app.webview_windows().into_values().next()) else { return };
    crate::desk::raise(&w);
    let _ = app.emit_to(w.label(), "desk://notice", session_id);
}

#[cfg(windows)]
fn toast(app: AppHandle, title: String, body: String, click: impl Fn() + Send + 'static) -> Result<(), String> {
    use tauri_winrt_notification::Toast;
    // the installer's shortcut registers the identifier as AppUserModelID; a debug build has no shortcut
    // ponytail: on_activated only fires while the banner is up; a click in the notification center just removes the entry.
    // Upgrade path: register a COM activator.
    let id = if cfg!(debug_assertions) { Toast::POWERSHELL_APP_ID } else { app.config().identifier.as_str() };
    Toast::new(id).title(&title).text1(&body).on_activated(move |_| { click(); Ok(()) }).show().map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
fn toast(app: AppHandle, title: String, body: String, click: impl Fn() + Send + 'static) -> Result<(), String> {
    use mac_notification_sys::{Notification, NotificationResponse, set_application};
    // errors after the first call ("already set") are expected; a debug build is not a registered bundle
    let _ = set_application(if cfg!(debug_assertions) { "com.apple.Terminal" } else { app.config().identifier.as_str() });
    // ponytail: send() blocks until the toast is clicked or removed, one parked thread per toast still listed
    std::thread::spawn(move || {
        match Notification::new().title(&title).message(&body).wait_for_click(true).send() {
            Ok(NotificationResponse::Click) => click(),
            Ok(_) => {}
            Err(e) => eprintln!("[Perch] notification failed: {e}"),
        }
    });
    Ok(())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn toast(_app: AppHandle, _title: String, _body: String, _click: impl Fn() + Send + 'static) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_key_once_and_text_clipped_by_chars() {
        let s = Shown::default();
        assert!(s.first("a"));
        assert!(!s.first("a"));
        assert!(s.first("b"));
        assert_eq!(clip("가나다라", 2), "가나");
    }
}

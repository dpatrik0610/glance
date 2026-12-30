mod model;
mod storage;

use model::{Action, Alert, Schedule};
use std::{
    path::PathBuf,
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{App, AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::{Notify, mpsc};

struct Store {
    path: PathBuf,
    schedule: Schedule,
    dirty: bool,
}

struct Timers {
    store: Mutex<Result<Store, String>>,
    wake: Notify,
    alerts: mpsc::UnboundedSender<AlertEvent>,
    current: Mutex<Vec<(u64, Alert)>>,
    open: Mutex<Option<&'static str>>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(crate) fn setup(app: &App) {
    let store = (|| -> Result<_, Box<dyn std::error::Error>> {
        let path = app.path().app_data_dir()?.join("timers.json");
        let legacy = app.path().data_dir()?.join("Glance/timers.json");
        let schedule = storage::load(&path, &legacy)?;
        Ok(Store {
            path,
            schedule,
            dirty: false,
        })
    })()
    .map_err(|e| format!("Could not load timers: {e}"));
    let (alerts, receiver) = mpsc::unbounded_channel();
    app.manage(Timers {
        store: Mutex::new(store),
        wake: Notify::new(),
        alerts,
        current: Mutex::default(),
        open: Mutex::default(),
    });
    tauri::async_runtime::spawn(run(app.handle().clone()));
    tauri::async_runtime::spawn(show_alerts(app.handle().clone(), receiver));
}

fn change(app: &AppHandle, action: Option<Action>) -> Result<Option<u64>, String> {
    let timers = app.state::<Timers>();
    let mut locked = timers
        .store
        .lock()
        .map_err(|_| "Timer storage unavailable")?;
    let store = locked.as_mut().map_err(|e| e.clone())?;
    let now = now();
    if action.is_none() && store.schedule.next().is_none_or(|end| end > now) && !store.dirty {
        return Ok(store.schedule.next());
    }
    let mut next = store.schedule.clone();
    if let Some(action) = action {
        let changed = match action {
            Action::Sync { enabled } => enabled == next.disabled,
            _ => true,
        };
        next.apply(action, now)?;
        store.dirty |= changed;
    }
    let alerts = next.expire(now);
    store.dirty |= !alerts.is_empty();
    // A disk error must not suppress or repeatedly fire a due alert.
    store.schedule = next;
    let save_error = if store.dirty {
        let result = storage::save(&store.path, &store.schedule);
        store.dirty = result.is_err();
        result.err()
    } else {
        None
    };
    for alert in alerts {
        let _ = timers.alerts.send(AlertEvent::Show(alert));
    }
    app.emit_to("main", "timer-state", &store.schedule)
        .map_err(|e| e.to_string())?;
    if let Some(error) = save_error {
        return Err(format!(
            "Timer changes are in memory only. Retrying save: {error}"
        ));
    }
    Ok(store.schedule.next())
}

#[tauri::command]
pub(crate) async fn timer_action(app: AppHandle, action: Action) -> Result<(), String> {
    let result = change(&app, Some(action));
    app.state::<Timers>().wake.notify_one();
    result.map(|_| ())
}

async fn run(app: AppHandle) {
    let timers = app.state::<Timers>();
    loop {
        let delay = match change(&app, None) {
            Ok(None) => {
                timers.wake.notified().await;
                continue;
            }
            // Recheck wall time after Windows sleep or a clock adjustment.
            Ok(Some(end)) => end.saturating_sub(now()).min(1000),
            Err(error) => {
                let _ = app.emit_to("main", "timer-error", &error);
                1000
            }
        };
        let _ = tokio::time::timeout(Duration::from_millis(delay), timers.wake.notified()).await;
    }
}

pub(crate) fn notify(
    app: &AppHandle,
    label: String,
    headline: String,
    side: String,
    target: &'static str,
) {
    let _ = app.state::<Timers>().alerts.send(AlertEvent::Show(Alert {
        target,
        label,
        headline,
        side,
        duration: None,
    }));
}

fn popup(app: &AppHandle, id: u64) -> tauri::Result<WebviewWindow> {
    let mut builder = WebviewWindowBuilder::new(
        app,
        format!("timer-alert-{id}"),
        WebviewUrl::App("index.html".into()),
    )
    .title("Glance reminder")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .resizable(false)
    .inner_size(360., 36.);
    if let Some(monitor) = app.primary_monitor()? {
        let area = monitor.work_area();
        let pos = area.position.to_logical::<f64>(monitor.scale_factor());
        let size = area.size.to_logical::<f64>(monitor.scale_factor());
        builder = builder.position(pos.x + (size.width - 360.) / 2., pos.y + 10.);
    }
    builder.build()
}

enum AlertEvent {
    Show(Alert),
    Dismiss(u64),
    Island(bool),
}

pub(crate) fn island_changed(app: &AppHandle, enabled: bool) {
    let _ = app
        .state::<Timers>()
        .alerts
        .send(AlertEvent::Island(enabled));
}

async fn show_alerts(app: AppHandle, mut receiver: mpsc::UnboundedReceiver<AlertEvent>) {
    let timers = app.state::<Timers>();
    let mut id = 0;
    let mut island = app.get_webview_window("island").is_some();
    let mut popup_window: Option<WebviewWindow> = None;
    while let Some(event) = receiver.recv().await {
        let count = {
            let mut list = timers.current.lock().unwrap_or_else(|e| e.into_inner());
            match event {
                AlertEvent::Show(alert) => {
                    id += 1;
                    list.push((id, alert));
                    // SAFETY: MB_OK selects the Windows default notification sound.
                    if crate::system::notifications::sound(&app) {
                        unsafe {
                            windows_sys::Win32::System::Diagnostics::Debug::MessageBeep(0);
                        }
                    }
                }
                AlertEvent::Island(enabled) => island = enabled,
                AlertEvent::Dismiss(key) => list.retain(|(n, _)| *n != key),
            }
            list.len()
        };
        if island && let Some(bar) = app.get_webview_window("island") {
            if let Some(window) = popup_window.take() {
                let _ = window.destroy();
            }
            let _ = bar.emit("timer-alerts", ());
        } else if count == 0 {
            if let Some(window) = popup_window.take() {
                let _ = window.destroy();
            }
        } else if let Some(window) = &popup_window {
            let _ = window.emit("timer-alerts", ());
        } else {
            match popup(&app, id) {
                Ok(window) => {
                    window.on_window_event(|event| {
                        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                            api.prevent_close();
                        }
                    });
                    popup_window = Some(window);
                }
                Err(error) => {
                    eprintln!("Could not open timer alert: {error}");
                    if let Some((_, alert)) = timer_alert(app.clone()).last() {
                        open_target(&app, alert.target);
                    }
                    timers
                        .current
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .clear();
                }
            }
        }
    }
}

#[tauri::command]
pub(crate) fn timer_alert(app: AppHandle) -> Vec<(u64, Alert)> {
    app.state::<Timers>()
        .current
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

fn open_target(app: &AppHandle, target: &'static str) {
    *app.state::<Timers>()
        .open
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(target);
    crate::desktop::activate(app, crate::desktop::Trigger::Open);
    let _ = app.emit_to("main", "timer-open", ());
}

#[tauri::command]
pub(crate) async fn timer_open(
    window: WebviewWindow,
    dismiss: Option<u64>,
    open: Option<bool>,
) -> Option<&'static str> {
    let app = window.app_handle();
    let timers = app.state::<Timers>();
    if window.label() == "island" || window.label().starts_with("timer-alert-") {
        let id = dismiss?;
        let target = timers
            .current
            .lock()
            .ok()?
            .iter()
            .find(|(key, _)| *key == id)?
            .1
            .target;
        let _ = timers.alerts.send(AlertEvent::Dismiss(id));
        if open == Some(true) {
            open_target(app, target);
        }
        return None;
    }
    if window.label() != "main" {
        return None;
    }
    timers.open.lock().ok()?.take()
}

#[cfg(test)]
mod tests;

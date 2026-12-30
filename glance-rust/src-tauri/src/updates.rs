use std::time::Duration;
use tauri::{App, AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

type Pending = Mutex<Option<Update>>;

pub(crate) fn development(app: &AppHandle) -> bool {
    cfg!(debug_assertions) || app.config().product_name.as_deref() == Some("Glance Dev")
}

pub(crate) fn setup(app: &App) {
    app.manage(Pending::default());
    if development(app.handle()) {
        return;
    }
    let app = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(8)).await;
        let mut announced = String::new();
        loop {
            if let Ok(Some(version)) = check_update(app.clone(), app.state()).await
                && version != announced
            {
                crate::timers::notify(
                    &app,
                    "Glance update".into(),
                    format!("Version {version} available"),
                    "Open Settings to install".into(),
                    "settings",
                );
                announced = version;
            }
            tokio::time::sleep(Duration::from_secs(24 * 3600)).await;
        }
    });
}

#[tauri::command]
pub(crate) async fn update_status(app: AppHandle) -> (bool, Option<String>) {
    let pending = app.state::<Pending>();
    let slot = pending.lock().await;
    (development(&app), slot.as_ref().map(|u| u.version.clone()))
}

#[tauri::command]
pub(crate) async fn check_update(
    app: AppHandle,
    pending: State<'_, Pending>,
) -> Result<Option<String>, String> {
    if development(&app) {
        return Err("Updates are disabled in development builds.".into());
    }
    let mut slot = pending.lock().await;
    let updater = app.updater().map_err(|error| error.to_string())?;
    let update = tokio::time::timeout(Duration::from_secs(20), updater.check())
        .await
        .map_err(|_| "Update check timed out.")?
        .map_err(|error| match error {
            tauri_plugin_updater::Error::ReleaseNotFound => {
                "Rust update feed unavailable.".to_owned()
            }
            _ => "Could not check for updates. Try again later.".to_owned(),
        })?;
    *slot = update;
    Ok(slot.as_ref().map(|update| update.version.clone()))
}

#[tauri::command]
pub(crate) async fn install_update(
    version: String,
    pending: State<'_, Pending>,
) -> Result<(), String> {
    let slot = pending
        .try_lock()
        .map_err(|_| "An update is in progress.")?;
    let update = slot
        .as_ref()
        .filter(|update| update.version == version)
        .ok_or("Update changed. Check again.")?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|error| format!("Could not install update: {error}"))
}

mod apps;
mod paths;
mod processes;
mod services;
mod tasks;

pub(crate) use apps::approved;

use std::{
    collections::HashMap,
    hash::{DefaultHasher, Hash, Hasher},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO, MessageBoxW,
};

type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy, Hash, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Registry,
    Folder,
    Task,
    Service,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartupItem {
    id: String,
    name: String,
    command: String,
    kind: Kind,
    #[serde(rename = "where")]
    location: String,
    source: String,
    where_text: String,
    kind_text: String,
    enabled: bool,
    windows: bool,
    running: bool,
    missing: bool,
    can_toggle: bool,
    can_stop: bool,
    file: Option<String>,
    #[serde(skip)]
    approval: Option<apps::Approval>,
}

impl StartupItem {
    fn new(
        kind: Kind,
        name: String,
        command: String,
        location: String,
        source: String,
        enabled: bool,
    ) -> Self {
        let file = paths::executable(&command);
        let missing = file
            .as_deref()
            .is_some_and(|path| !std::path::Path::new(path).is_file());
        let windows = file.as_deref().is_some_and(paths::is_windows)
            || (kind == Kind::Task && location.to_ascii_lowercase().starts_with(r"\microsoft\"));
        let kind_text = match kind {
            Kind::Registry => {
                let key = if source.ends_with("RunOnce") {
                    "Run once"
                } else if source.contains("Policies") {
                    "Policy"
                } else {
                    "Run key"
                };
                let bits = if location.contains("WOW6432Node") {
                    " · 32-bit"
                } else {
                    ""
                };
                let scope = if location.starts_with("HKLM") {
                    " · all users"
                } else {
                    ""
                };
                format!("{key}{bits}{scope}")
            }
            Kind::Folder => "Startup folder".to_owned(),
            Kind::Task => format!("Task · {}", source.to_lowercase()),
            Kind::Service => format!("Service · {}", source.to_lowercase()),
        };
        let where_text = match kind {
            Kind::Registry => location
                .replace(
                    r"\Software\WOW6432Node\Microsoft\Windows\CurrentVersion",
                    r"\WOW6432Node\…",
                )
                .replace(r"\Software\Microsoft\Windows\CurrentVersion", r"\…"),
            Kind::Folder => location.rsplit('\\').next().unwrap_or_default().into(),
            _ => location.clone(),
        };
        let mut hash = DefaultHasher::new();
        (kind, &name, &location, &command, &source, enabled).hash(&mut hash);
        Self {
            id: format!("{:016x}", hash.finish()),
            name,
            command,
            kind,
            location,
            source,
            where_text,
            kind_text,
            enabled,
            windows,
            missing,
            file,
            running: false,
            can_stop: false,
            can_toggle: matches!(kind, Kind::Task | Kind::Service) && !windows,
            approval: None,
        }
    }

    fn set_enabled(&self, enabled: bool) -> Result<()> {
        if !self.can_toggle || self.enabled == enabled {
            return Err("This startup entry cannot be switched to that state.".into());
        }
        let actual = match self.kind {
            Kind::Registry | Kind::Folder => self
                .approval
                .as_ref()
                .ok_or("Read-only entry")?
                .set(enabled)?,
            Kind::Task => tasks::set(self, enabled)?,
            Kind::Service => services::set(self, enabled)?,
        };
        if actual != enabled {
            return Err(
                "Windows did not keep the requested startup state. Refresh and check its source."
                    .into(),
            );
        }
        Ok(())
    }

    fn stop(&self, window: &tauri::WebviewWindow) -> Result<()> {
        if !self.can_stop {
            return Err("Only running, non-system startup entries can be stopped here.".into());
        }
        let service = self.kind == Kind::Service;
        let message = if service {
            format!(
                "Stop service {} ({})?\n\nApplications using this service might stop working.",
                self.name, self.location
            )
        } else {
            format!(
                "End every running instance of {}?\n\nUnsaved work will be lost.",
                self.file.as_deref().ok_or("No program path")?
            )
        };
        let owner = window.hwnd().map_err(|e| e.to_string())?;
        // SAFETY: The owner belongs to Glance, and both UTF-16 strings live through the modal call.
        let answer = unsafe {
            MessageBoxW(
                owner.0,
                paths::wide(&message).as_ptr(),
                windows_sys::w!("Glance · Startup"),
                MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2,
            )
        };
        if answer == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        if answer != IDYES {
            return Ok(());
        }
        if service {
            services::stop(&self.location)
        } else {
            processes::stop(self.file.as_deref().ok_or("No program path")?)
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Action {
    Enable,
    Disable,
    Stop,
    File,
    Source,
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: Created on this worker only after successfully initializing COM.
        unsafe { CoUninitialize() };
    }
}

fn inventory() -> Result<Vec<StartupItem>> {
    let mut list = Vec::new();
    apps::collect(&mut list);
    if let Err(error) = tasks::collect(&mut list) {
        eprintln!("Task Scheduler unavailable: {error}");
    }
    services::collect(&mut list)?;
    processes::mark_running(&mut list)?;
    // The Windows directory also contains vendor drivers. Use version metadata for display only.
    let mut microsoft = HashMap::new();
    list.retain_mut(|item| {
        if item.windows
            && !(item.kind == Kind::Task
                && item
                    .location
                    .to_ascii_lowercase()
                    .starts_with(r"\microsoft\"))
            && let Some(file) = &item.file
        {
            item.windows = *microsoft
                .entry(file.to_lowercase())
                .or_insert_with(|| paths::microsoft_company(file));
        }
        !(item.windows && item.kind == Kind::Service && item.source == "Manual")
    });
    Ok(list)
}

async fn with_inventory<T: Send + 'static>(
    work: impl FnOnce(Vec<StartupItem>) -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(move || {
        static LOCK: Mutex<()> = Mutex::new(());
        let _lock = LOCK.lock().map_err(|_| "Startup worker unavailable")?;
        // SAFETY: This synchronous worker releases its COM objects before dropping the apartment.
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok() }
            .map_err(|e| e.to_string())?;
        let _apartment = Apartment;
        work(inventory()?)
    })
    .await
    .map_err(|_| "Startup worker stopped".to_owned())?
}

#[tauri::command]
pub(crate) async fn startup_list() -> Result<Vec<StartupItem>> {
    with_inventory(|mut items| {
        items.sort_by_key(|item| !item.enabled);
        Ok(items)
    })
    .await
}

#[tauri::command]
pub(crate) async fn startup_action(
    window: tauri::WebviewWindow,
    id: String,
    action: Action,
) -> Result<()> {
    if id.len() != 16 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid startup entry.".into());
    }
    with_inventory(move |items| {
        let item = items
            .into_iter()
            .find(|item| item.id == id)
            .ok_or("The startup entry changed. Refresh and try again.")?;
        match action {
            Action::Enable => item.set_enabled(true),
            Action::Disable => item.set_enabled(false),
            Action::Stop => item.stop(&window),
            Action::File => paths::reveal(item.file.as_deref().ok_or("No program path")?),
            Action::Source => paths::source(&item),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_actions_do_not_follow_changed_entries() {
        let task = |command: &str, enabled| {
            StartupItem::new(
                Kind::Task,
                "Example".into(),
                command.into(),
                r"\Example".into(),
                "At boot".into(),
                enabled,
            )
        };
        let original = task("example.exe", true);
        assert_ne!(original.id, task("other.exe", true).id);
        assert_ne!(original.id, task("example.exe", false).id);
    }

    #[test]
    #[ignore = "read-only smoke test on a Windows desktop with Task Scheduler"]
    fn lists_scheduled_tasks_and_running_services() {
        let items = tauri::async_runtime::block_on(startup_list()).unwrap();
        assert!(items.iter().any(|entry| entry.kind == Kind::Task));
        assert!(
            items
                .iter()
                .any(|entry| entry.kind == Kind::Service && entry.running)
        );
        assert!(
            items
                .iter()
                .all(|entry| !entry.can_stop || entry.running && !entry.windows)
        );
    }
}
